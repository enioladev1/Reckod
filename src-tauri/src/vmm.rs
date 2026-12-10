//! Runs the Linux guest with Apple's Virtualization.framework (macOS 12+).
//!
//! Every framework object lives on one private serial dispatch queue and is
//! only touched there; callers see plain Rust types.

use std::io;
use std::os::fd::{FromRawFd, IntoRawFd, OwnedFd};
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Receiver, Sender};
use std::time::Duration;

use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchQueueAttr, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass, Message};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSFileHandle, NSObject, NSObjectProtocol, NSString, NSURL};
use objc2_virtualization::*;

pub struct Share {
    pub tag: String,
    /// (name, host dir). One entry with an empty name shares that dir alone.
    pub dirs: Vec<(String, PathBuf)>,
    pub read_only: bool,
}

pub struct Config {
    pub cpus: usize,
    pub memory_mib: u64,
    pub kernel: PathBuf,
    pub initrd: PathBuf,
    pub cmdline: String,
    pub console: Option<OwnedFd>,
    pub disk: PathBuf,
    pub shares: Vec<Share>,
    pub mac: String,
}

pub enum Event {
    /// The VM stopped, with the reason if it was an error.
    Stopped(Option<String>),
}

struct Inner {
    vm: Retained<VZVirtualMachine>,
    _delegate: Retained<VmDelegate>,
}

/// A value that may only be used on the VM's queue.
struct OnQueue<T>(T);
// SAFETY: values are only touched inside closures that run on the queue.
unsafe impl<T> Send for OnQueue<T> {}

pub struct Vm {
    queue: DispatchRetained<DispatchQueue>,
    inner: Option<OnQueue<Inner>>,
}
// SAFETY: `inner` is only reached on the serial queue (exec_sync), which
// serialises access from any number of threads.
unsafe impl Sync for Vm {}

/// A host-initiated vsock stream. The framework closes the socket when the
/// connection object is released, so it lives as long as this.
pub struct VsockStream {
    pub fd: OwnedFd,
    conn: Option<OnQueue<Retained<VZVirtioSocketConnection>>>,
    queue: DispatchRetained<DispatchQueue>,
}

impl Drop for VsockStream {
    fn drop(&mut self) {
        if let Some(conn) = self.conn.take() {
            self.queue.exec_async(move || {
                // SAFETY: on the VM's queue.
                unsafe { conn.0.close() };
                drop(conn);
            });
        }
    }
}

impl Vm {
    pub fn is_supported() -> bool {
        // SAFETY: class property with no preconditions.
        unsafe { VZVirtualMachine::isSupported() }
    }

    /// Builds, validates and starts the VM. Returns once it is running.
    pub fn start(cfg: Config) -> io::Result<(Vm, Receiver<Event>)> {
        let queue = DispatchQueue::new("dev.reckod.vm", DispatchQueueAttr::SERIAL);
        let (tx, events) = mpsc::channel();
        let (started_tx, started_rx) = mpsc::sync_channel::<Result<(), String>>(1);

        let mut built: Option<io::Result<OnQueue<Inner>>> = None;
        let slot = OnQueue(&mut built);
        let q = queue.clone();
        queue.exec_sync(move || {
            let slot = slot;
            *slot.0 = Some(build(cfg, &q, tx).map(OnQueue));
            if let Some(Ok(inner)) = slot.0.as_ref() {
                let done = RcBlock::new(move |err: *mut NSError| {
                    // SAFETY: the framework passes null or a valid NSError.
                    let res = unsafe { err.as_ref() }.map_or(Ok(()), |e| Err(describe(e)));
                    let _ = started_tx.try_send(res);
                });
                // SAFETY: on the VM's queue.
                unsafe { inner.0.vm.startWithCompletionHandler(&done) };
            }
        });
        let inner = built.expect("build ran synchronously")?;
        let vm = Vm { queue, inner: Some(inner) };
        match started_rx.recv_timeout(Duration::from_secs(30)) {
            Ok(Ok(())) => Ok((vm, events)),
            Ok(Err(e)) => Err(io::Error::other(format!("VM failed to start: {e}"))),
            Err(_) => Err(io::Error::new(io::ErrorKind::TimedOut, "VM did not start within 30 s")),
        }
    }

    /// Stops the VM immediately. Prefer asking the guest to power off.
    pub fn force_stop(&self) {
        let Some(inner) = self.inner.as_ref() else { return };
        let inner = OnQueue(&inner.0);
        let (tx, rx) = mpsc::sync_channel::<()>(1);
        self.queue.exec_sync(move || {
            let inner = inner;
            // SAFETY: on the VM's queue.
            unsafe {
                if inner.0.vm.canStop() {
                    let done = RcBlock::new(move |_err: *mut NSError| {
                        let _ = tx.try_send(());
                    });
                    inner.0.vm.stopWithCompletionHandler(&done);
                } else {
                    let _ = tx.try_send(());
                }
            }
        });
        let _ = rx.recv_timeout(Duration::from_secs(10));
    }

    pub fn is_running(&self) -> bool {
        let Some(inner) = self.inner.as_ref() else { return false };
        let inner = OnQueue(&inner.0);
        let mut running = false;
        let out = OnQueue(&mut running);
        self.queue.exec_sync(move || {
            let (inner, out) = (inner, out);
            // SAFETY: on the VM's queue.
            *out.0 = unsafe { inner.0.vm.state() } == VZVirtualMachineState::Running;
        });
        running
    }

    /// Asks the guest, through the memory balloon, to run in `bytes` of
    /// memory; it hands the rest back to macOS.
    pub fn set_memory_target(&self, bytes: u64) {
        let Some(inner) = self.inner.as_ref() else { return };
        let inner = OnQueue(&inner.0);
        self.queue.exec_sync(move || {
            let inner = inner;
            // SAFETY: on the VM's queue.
            unsafe {
                let Some(dev) = inner.0.vm.memoryBalloonDevices().firstObject() else { return };
                let Ok(dev) = Retained::downcast::<VZVirtioTraditionalMemoryBalloonDevice>(dev) else { return };
                dev.setTargetVirtualMachineMemorySize(bytes);
            }
        });
    }

    /// Opens a stream to a vsock port the guest listens on.
    pub fn connect(&self, port: u32) -> io::Result<VsockStream> {
        let Some(inner) = self.inner.as_ref() else { return Err(io::Error::other("VM is gone")) };
        let inner = OnQueue(&inner.0);
        let (tx, rx) = mpsc::sync_channel::<Result<OnQueue<Retained<VZVirtioSocketConnection>>, String>>(1);
        self.queue.exec_sync(move || {
            let inner = inner;
            // SAFETY: on the VM's queue.
            unsafe {
                let device = inner.0.vm.socketDevices().firstObject();
                let Some(device) = device.and_then(|d| Retained::downcast::<VZVirtioSocketDevice>(d).ok()) else {
                    let _ = tx.try_send(Err("VM has no vsock device".into()));
                    return;
                };
                let done = RcBlock::new(move |conn: *mut VZVirtioSocketConnection, err: *mut NSError| {
                    let result = match (conn.as_ref(), err.as_ref()) {
                        (Some(c), _) => Ok(OnQueue(c.retain())),
                        (None, Some(e)) => Err(describe(e)),
                        (None, None) => Err("vsock connect failed".into()),
                    };
                    let _ = tx.try_send(result);
                });
                device.connectToPort_completionHandler(port, &done);
            }
        });
        let conn = match rx.recv_timeout(Duration::from_secs(5)) {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => return Err(io::Error::new(io::ErrorKind::ConnectionRefused, e)),
            Err(_) => return Err(io::Error::new(io::ErrorKind::TimedOut, "vsock connect timed out")),
        };
        // SAFETY: the connection owns a valid descriptor while alive; the
        // duplicate is ours and close-on-exec.
        let fd = unsafe { libc::fcntl(conn.0.fileDescriptor(), libc::F_DUPFD_CLOEXEC, 0) };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: fresh descriptor nothing else owns.
        let fd = unsafe { OwnedFd::from_raw_fd(fd) };
        Ok(VsockStream { fd, conn: Some(conn), queue: self.queue.clone() })
    }
}

impl Drop for Vm {
    fn drop(&mut self) {
        if self.is_running() {
            self.force_stop();
        }
        if let Some(inner) = self.inner.take() {
            self.queue.exec_sync(move || drop(inner));
        }
    }
}

fn describe(e: &NSError) -> String {
    e.localizedDescription().to_string()
}

fn url(path: &Path) -> io::Result<Retained<NSURL>> {
    if !path.exists() {
        return Err(io::Error::new(io::ErrorKind::NotFound, format!("{} not found", path.display())));
    }
    Ok(NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy())))
}

/// Runs on the VM's queue.
fn build(cfg: Config, queue: &DispatchQueue, events: Sender<Event>) -> io::Result<Inner> {
    // SAFETY: plain configuration calls on objects created here, on the queue
    // that will own the VM.
    unsafe {
        let boot = VZLinuxBootLoader::initWithKernelURL(VZLinuxBootLoader::alloc(), &*url(&cfg.kernel)?);
        boot.setInitialRamdiskURL(Some(&*url(&cfg.initrd)?));
        boot.setCommandLine(&NSString::from_str(&cfg.cmdline));

        let conf = VZVirtualMachineConfiguration::new();
        conf.setBootLoader(Some(&boot));
        conf.setPlatform(&VZGenericPlatformConfiguration::new());
        conf.setCPUCount(cfg.cpus);
        conf.setMemorySize(cfg.memory_mib * 1024 * 1024);

        let console = VZVirtioConsoleDeviceSerialPortConfiguration::new();
        let sink = cfg.console.map(|fd| {
            NSFileHandle::initWithFileDescriptor_closeOnDealloc(NSFileHandle::alloc(), fd.into_raw_fd(), true)
        });
        let attachment = VZFileHandleSerialPortAttachment::initWithFileHandleForReading_fileHandleForWriting(
            VZFileHandleSerialPortAttachment::alloc(),
            None,
            sink.as_deref(),
        );
        console.setAttachment(Some(&attachment));
        conf.setSerialPorts(&NSArray::from_retained_slice(&[Retained::into_super(console)]));

        conf.setSocketDevices(&NSArray::from_retained_slice(&[Retained::into_super(
            VZVirtioSocketDeviceConfiguration::new(),
        )]));
        conf.setEntropyDevices(&NSArray::from_retained_slice(&[Retained::into_super(
            VZVirtioEntropyDeviceConfiguration::new(),
        )]));
        // Lets macOS reclaim memory the guest frees.
        conf.setMemoryBalloonDevices(&NSArray::from_retained_slice(&[Retained::into_super(
            VZVirtioTraditionalMemoryBalloonDeviceConfiguration::new(),
        )]));

        let attachment = VZDiskImageStorageDeviceAttachment::initWithURL_readOnly_cachingMode_synchronizationMode_error(
            VZDiskImageStorageDeviceAttachment::alloc(),
            &*url(&cfg.disk)?,
            false,
            VZDiskImageCachingMode::Cached,
            VZDiskImageSynchronizationMode::Fsync,
        )
        .map_err(|e| io::Error::other(format!("data disk: {}", describe(&e))))?;
        let block = VZVirtioBlockDeviceConfiguration::initWithAttachment(VZVirtioBlockDeviceConfiguration::alloc(), &attachment);
        conf.setStorageDevices(&NSArray::from_retained_slice(&[Retained::into_super(block)]));

        let mut devices = Vec::new();
        for s in &cfg.shares {
            let fs = VZVirtioFileSystemDeviceConfiguration::initWithTag(
                VZVirtioFileSystemDeviceConfiguration::alloc(),
                &NSString::from_str(&s.tag),
            );
            if s.dirs.len() == 1 && s.dirs[0].0.is_empty() {
                let dir = VZSharedDirectory::initWithURL_readOnly(VZSharedDirectory::alloc(), &*url(&s.dirs[0].1)?, s.read_only);
                let share = VZSingleDirectoryShare::initWithDirectory(VZSingleDirectoryShare::alloc(), &dir);
                fs.setShare(Some(&share));
            } else {
                let mut names = Vec::new();
                let mut dirs = Vec::new();
                for (name, dir) in &s.dirs {
                    if !dir.exists() {
                        continue;
                    }
                    names.push(NSString::from_str(name));
                    dirs.push(VZSharedDirectory::initWithURL_readOnly(VZSharedDirectory::alloc(), &*url(dir)?, s.read_only));
                }
                let keys: Vec<&NSString> = names.iter().map(|n| &**n).collect();
                let values: Vec<&VZSharedDirectory> = dirs.iter().map(|d| &**d).collect();
                let share = VZMultipleDirectoryShare::initWithDirectories(
                    VZMultipleDirectoryShare::alloc(),
                    &NSDictionary::from_slices(&keys, &values),
                );
                fs.setShare(Some(&share));
            }
            devices.push(Retained::into_super(fs));
        }
        if !devices.is_empty() {
            conf.setDirectorySharingDevices(&NSArray::from_retained_slice(&devices));
        }

        let net = VZVirtioNetworkDeviceConfiguration::new();
        net.setAttachment(Some(&VZNATNetworkDeviceAttachment::new()));
        let mac = VZMACAddress::initWithString(VZMACAddress::alloc(), &NSString::from_str(&cfg.mac))
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("bad MAC address {}", cfg.mac)))?;
        net.setMACAddress(&mac);
        conf.setNetworkDevices(&NSArray::from_retained_slice(&[Retained::into_super(net)]));

        conf.validateWithError().map_err(|e| io::Error::other(format!("invalid VM config: {}", describe(&e))))?;

        let vm = VZVirtualMachine::initWithConfiguration_queue(VZVirtualMachine::alloc(), &conf, queue);
        let delegate = VmDelegate::new(events);
        vm.setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        Ok(Inner { vm, _delegate: delegate })
    }
}

struct VmDelegateIvars {
    events: Sender<Event>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements and this type has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "ReckodVmDelegate"]
    #[ivars = VmDelegateIvars]
    struct VmDelegate;

    unsafe impl NSObjectProtocol for VmDelegate {}

    unsafe impl VZVirtualMachineDelegate for VmDelegate {
        #[unsafe(method(guestDidStopVirtualMachine:))]
        fn guest_did_stop(&self, _vm: &VZVirtualMachine) {
            let _ = self.ivars().events.send(Event::Stopped(None));
        }

        #[unsafe(method(virtualMachine:didStopWithError:))]
        fn did_stop_with_error(&self, _vm: &VZVirtualMachine, error: &NSError) {
            let _ = self.ivars().events.send(Event::Stopped(Some(describe(error))));
        }
    }
);

impl VmDelegate {
    fn new(events: Sender<Event>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(VmDelegateIvars { events });
        // SAFETY: NSObject's init on a freshly allocated object.
        unsafe { msg_send![super(this), init] }
    }
}
