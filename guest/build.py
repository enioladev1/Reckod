#!/usr/bin/env python3
"""Builds Reckod's Linux guest from Alpine packages, on macOS, without Linux.

Outputs (default: src-tauri/resources/guest/):
  vmlinuz            Alpine linux-virt kernel (uncompressed Image on arm64)
  initramfs.cpio.gz  tiny boot stage: busybox, mkfs.ext4, the disk/virtiofs modules
  rootfs.tar.gz      the guest OS: real Docker Engine, containerd, runc, socat, ...
  manifest.json      versions and the rootfs id the boot stage checks

Every download is verified: the APKINDEX signature against the pinned keys in
guest/keys/, each package's control segment against the signed index (C:),
and each data segment against the control segment's datahash.

Usage: python3 guest/build.py [--arch x86_64|aarch64] [--out DIR]
"""
from __future__ import annotations

import argparse
import base64
import gzip
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tarfile
import tempfile
import urllib.request
import zlib
from pathlib import Path

ALPINE = "v3.25"
MIRROR = "https://dl-cdn.alpinelinux.org/alpine"
REPOS = ["main", "community"]
HERE = Path(__file__).resolve().parent
KEYS = HERE / "keys"
CACHE = HERE / ".cache"
FILES = HERE / "files"

# What the guest runs. Dependencies are resolved from the index.
ROOT_PACKAGES = [
    "alpine-baselayout", "alpine-baselayout-data", "busybox", "busybox-binsh", "musl",
    "ca-certificates-bundle", "docker-engine", "containerd", "runc", "iptables", "ip6tables",
    "socat", "e2fsprogs", "e2fsprogs-extra", "kmod", "linux-virt",
]
# Never pulled in (linux-virt wants an initramfs generator; we build our own).
EXCLUDE = {"initramfs-generator", "mkinitfs"}
# Kept out of the rootfs to save space.
SKIP_PREFIXES = ("usr/share/man/", "usr/share/doc/", "usr/share/info/", "boot/")
# Needed before the rootfs is reachable (if they are modules, not built in).
INITRAMFS_MODULES = ["virtio_pci", "virtio_blk", "ext4", "virtiofs"]


def log(msg: str) -> None:
    print(msg, flush=True)


def fetch(url: str, dest: Path) -> bytes:
    if dest.exists():
        return dest.read_bytes()
    dest.parent.mkdir(parents=True, exist_ok=True)
    log(f"  fetch {url}")
    with urllib.request.urlopen(url, timeout=120) as r:
        data = r.read()
    tmp = dest.with_suffix(dest.suffix + ".part")
    tmp.write_bytes(data)
    tmp.rename(dest)
    return data


def gzip_members(data: bytes) -> list[tuple[bytes, bytes]]:
    """Splits concatenated gzip streams: [(compressed, decompressed), ...]."""
    out, pos = [], 0
    while pos < len(data):
        d = zlib.decompressobj(16 + zlib.MAX_WBITS)
        raw = d.decompress(data[pos:]) + d.flush()
        used = len(data) - pos - len(d.unused_data)
        out.append((data[pos : pos + used], raw))
        pos += used
    return out


def tar_entries(raw: bytes) -> list[tuple[tarfile.TarInfo, bytes | None]]:
    """Reads a tar segment (apk segments have no end-of-archive blocks)."""
    out = []
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:", ignore_zeros=True) as t:
        for m in t:
            data = t.extractfile(m).read() if m.isfile() else None
            out.append((m, data))
    return out


def verify_signature(sig_member: bytes, signed: bytes, what: str) -> None:
    entries = tar_entries(sig_member)
    sig = next(((m, d) for m, d in entries if m.name.startswith(".SIGN.")), None)
    if not sig:
        sys.exit(f"{what}: no signature")
    name = sig[0].name
    algo = "sha256" if name.startswith(".SIGN.RSA256.") else "sha1"
    key = KEYS / re.sub(r"^\.SIGN\.RSA(256)?\.", "", name)
    if not key.exists():
        sys.exit(f"{what}: signed with unknown key {key.name}")
    with tempfile.TemporaryDirectory() as td:
        s, d = Path(td, "sig"), Path(td, "data")
        s.write_bytes(sig[1])
        d.write_bytes(signed)
        r = subprocess.run(
            ["/usr/bin/openssl", "dgst", f"-{algo}", "-verify", str(key), "-signature", str(s), str(d)],
            capture_output=True, text=True,
        )
    if r.returncode != 0 or "Verified OK" not in r.stdout:
        sys.exit(f"{what}: SIGNATURE VERIFICATION FAILED ({r.stdout}{r.stderr})")


class Index:
    def __init__(self, arch: str):
        self.arch = arch
        self.pkgs: dict[str, dict] = {}
        self.provides: dict[str, str] = {}
        for repo in REPOS:
            url = f"{MIRROR}/{ALPINE}/{repo}/{arch}/APKINDEX.tar.gz"
            data = fetch(url, CACHE / ALPINE / arch / repo / "APKINDEX.tar.gz")
            members = gzip_members(data)
            verify_signature(members[0][1], b"".join(c for c, _ in members[1:]), f"{repo} index")
            text = next(d for m, d in tar_entries(b"".join(r for _, r in members[1:])) if m.name == "APKINDEX")
            for block in text.decode().split("\n\n"):
                rec: dict = {"repo": repo}
                for line in block.splitlines():
                    if len(line) > 2 and line[1] == ":":
                        rec[line[0]] = line[2:]
                if "P" not in rec:
                    continue
                self.pkgs.setdefault(rec["P"], rec)
                for p in rec.get("p", "").split():
                    self.provides.setdefault(re.split(r"[<>=~]", p)[0], rec["P"])
        log(f"  {arch}: {len(self.pkgs)} packages, indexes verified")

    def provider(self, dep: str) -> str | None:
        name = re.split(r"[<>=~]", dep)[0]
        if name == "/bin/sh":
            return "busybox-binsh"
        if name in self.pkgs:
            return name
        return self.provides.get(name)

    def resolve(self, roots: list[str]) -> list[str]:
        order, seen = [], set()

        def visit(name: str) -> None:
            if name in seen or name in EXCLUDE:
                return
            seen.add(name)
            rec = self.pkgs.get(name)
            if not rec:
                sys.exit(f"package not found: {name}")
            for dep in rec.get("D", "").split():
                if dep.startswith("!"):
                    continue
                p = self.provider(dep)
                if p is None:
                    if re.split(r"[<>=~]", dep)[0] in EXCLUDE:
                        continue
                    sys.exit(f"{name}: unresolved dependency {dep}")
                visit(p)
            order.append(name)

        for r in roots:
            p = self.provider(r)
            if p is None:
                sys.exit(f"package not found: {r}")
            visit(p)
        return order

    def download(self, name: str) -> list[tuple[tarfile.TarInfo, bytes | None]]:
        rec = self.pkgs[name]
        fn = f"{name}-{rec['V']}.apk"
        data = fetch(f"{MIRROR}/{ALPINE}/{rec['repo']}/{self.arch}/{fn}", CACHE / ALPINE / self.arch / "apk" / fn)
        members = gzip_members(data)
        # members: [signature, control, data]
        control_c, control_raw = members[1]
        q1 = "Q1" + base64.b64encode(hashlib.sha1(control_c).digest()).decode()
        if q1 != rec["C"]:
            sys.exit(f"{fn}: control checksum does not match the signed index")
        pkginfo = next(d for m, d in tar_entries(control_raw) if m.name == ".PKGINFO").decode()
        datahash = re.search(r"^datahash = ([0-9a-f]+)$", pkginfo, re.M)
        if len(members) < 3:
            return []
        data_c, data_raw = members[2]
        if not datahash or hashlib.sha256(data_c).hexdigest() != datahash.group(1):
            sys.exit(f"{fn}: data checksum does not match")
        return tar_entries(data_raw)


# ---- cpio (newc) -----------------------------------------------------------------

class Cpio:
    def __init__(self) -> None:
        self.buf = io.BytesIO()
        self.ino = 1
        self.names: set[str] = set()

    def _entry(self, name: str, mode: int, data: bytes = b"", rdev: tuple[int, int] = (0, 0)) -> None:
        name = name.lstrip("/")
        if name in self.names:
            return
        self.names.add(name)
        nb = name.encode() + b"\0"
        hdr = "070701" + "".join(
            f"{v:08x}" for v in (self.ino, mode, 0, 0, 1, 0, len(data), 0, 0, rdev[0], rdev[1], len(nb), 0)
        )
        self.ino += 1
        self.buf.write(hdr.encode() + nb)
        self.buf.write(b"\0" * (-(110 + len(nb)) % 4))
        self.buf.write(data)
        self.buf.write(b"\0" * (-len(data) % 4))

    def dir(self, name: str) -> None:
        parts = name.strip("/").split("/")
        for i in range(1, len(parts) + 1):
            self._entry("/".join(parts[:i]), 0o040755)

    def file(self, name: str, data: bytes, mode: int = 0o644) -> None:
        if "/" in name.strip("/"):
            self.dir(os.path.dirname(name.strip("/")))
        self._entry(name, 0o100000 | mode, data)

    def symlink(self, name: str, target: str) -> None:
        self._entry(name, 0o120777, target.encode())

    def chardev(self, name: str, major: int, minor: int) -> None:
        self._entry(name, 0o020600, rdev=(major, minor))

    def finish(self) -> bytes:
        self._entry("TRAILER!!!", 0)
        return self.buf.getvalue()


# ---- kernel modules ------------------------------------------------------------

def decompress_module(path: str, data: bytes) -> bytes:
    if path.endswith(".gz"):
        return gzip.decompress(data)
    if path.endswith(".xz"):
        import lzma
        return lzma.decompress(data)
    if path.endswith(".zst"):
        from compression import zstd  # Python 3.14+
        return zstd.decompress(data)
    return data


def module_name(path: str) -> str:
    return re.sub(r"\.ko(\.(gz|xz|zst))?$", "", os.path.basename(path)).replace("-", "_")



def elf_needed(data: bytes) -> list[str]:
    """DT_NEEDED entries of a 64-bit little-endian ELF file."""
    import struct
    if data[:4] != b"\x7fELF" or data[4] != 2:
        return []
    shoff, = struct.unpack_from("<Q", data, 0x28)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x3A)
    secs = [struct.unpack_from("<IIQQQQIIQQ", data, shoff + i * shentsize) for i in range(shnum)]
    dyn = next((s for s in secs if s[1] == 6), None)  # SHT_DYNAMIC
    if dyn is None:
        return []
    strtab = secs[dyn[6]]  # sh_link → .dynstr
    out = []
    for off in range(dyn[4], dyn[4] + dyn[5], 16):
        tag, val = struct.unpack_from("<qQ", data, off)
        if tag == 0:
            break
        if tag == 1:  # DT_NEEDED
            start = strtab[4] + val
            out.append(data[start:data.index(b"\0", start)].decode())
    return out

def module_closure(files: dict, kdir: str, wanted: list[str]) -> list[tuple[str, bytes]]:
    """Returns [(name, uncompressed .ko)] in load order, skipping built-ins."""
    mods = {module_name(p): p for p in files if p.startswith(kdir) and re.search(r"\.ko(\.\w+)?$", p)}
    order: list[tuple[str, bytes]] = []
    seen: set[str] = set()

    def visit(n: str) -> None:
        n = n.replace("-", "_")
        if n in seen:
            return
        seen.add(n)
        if n not in mods:
            return  # built into the kernel
        raw = decompress_module(mods[n], files[mods[n]][1])
        m = re.search(rb"\0depends=([^\0]*)\0", raw)
        for dep in (m.group(1).decode().split(",") if m and m.group(1) else []):
            visit(dep)
        order.append((n, raw))

    for w in wanted:
        visit(w)
    return order



def build_relay(arch: str) -> bytes:
    """Cross-builds the static guest relay (guest/relay) with cargo + rust-lld."""
    target = f"{arch}-unknown-linux-musl"
    relay = HERE / "relay"
    subprocess.run(["cargo", "build", "--release", "--quiet", "--target", target], cwd=relay, check=True)
    return (relay / "target" / target / "release" / "reckod-relay").read_bytes()

def unpack_kernel(data: bytes, arch: str) -> bytes:
    """VZLinuxBootLoader needs an uncompressed Image on arm64."""
    if arch != "aarch64":
        return data
    if data[:2] == b"MZ" and data[4:8] == b"zimg":  # EFI zboot
        off, size = int.from_bytes(data[8:12], "little"), int.from_bytes(data[12:16], "little")
        return gzip.decompress(data[off : off + size])
    if data[:2] == b"\x1f\x8b":
        return gzip.decompress(data)
    return data


# ---- main ----------------------------------------------------------------------

def main() -> None:
    ap = argparse.ArgumentParser()
    host = "aarch64" if os.uname().machine == "arm64" else "x86_64"
    ap.add_argument("--arch", default=host, choices=["x86_64", "aarch64"])
    ap.add_argument("--out", default=str(HERE.parent / "src-tauri" / "resources" / "guest"))
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    log(f"Alpine {ALPINE} ({args.arch})")
    idx = Index(args.arch)
    pkgs = idx.resolve(ROOT_PACKAGES + ["busybox-static"])
    log(f"  {len(pkgs)} packages: {' '.join(pkgs)}")

    # Merge package contents (later packages win, like apk).
    files: dict[str, tuple[tarfile.TarInfo, bytes | None]] = {}
    for name in pkgs:
        for m, d in idx.download(name):
            files[m.name.rstrip("/")] = (m, d)
    log("  all packages verified")

    kver = next(p.split("/")[2] for p in files if p.startswith("lib/modules/") and p.count("/") >= 3)
    kdir = f"lib/modules/{kver}/"
    kernel = unpack_kernel(files["boot/vmlinuz-virt"][1], args.arch)
    docker_v = idx.pkgs["docker-engine"]["V"]

    # ---- rootfs.tar.gz
    overlay = {}
    for f in sorted(FILES.rglob("*")):
        if f.is_file():
            rel = f.relative_to(FILES).as_posix()
            overlay[rel] = (f.read_bytes(), 0o755 if os.access(f, os.X_OK) else 0o644)
    overlay["usr/local/bin/reckod-relay"] = (build_relay(args.arch), 0o755)
    busybox_paths = (files.get("etc/busybox-paths.d/busybox") or (None, b""))[1] or b""
    applets = [l.strip().lstrip("/") for l in busybox_paths.decode().splitlines() if l.strip()]

    rootfs_buf = io.BytesIO()
    with gzip.GzipFile(fileobj=rootfs_buf, mode="wb", compresslevel=9, mtime=0) as gz, \
            tarfile.open(fileobj=gz, mode="w", format=tarfile.GNU_FORMAT) as tar:
        written = set()
        for path, (m, d) in files.items():
            if path.startswith(SKIP_PREFIXES) or path.endswith("busybox.static") or path in overlay:
                continue
            ti = tarfile.TarInfo(path)
            for a in ("mode", "uid", "gid", "mtime", "type", "linkname", "size", "uname", "gname"):
                setattr(ti, a, getattr(m, a))
            tar.addfile(ti, io.BytesIO(d) if d is not None else None)
            written.add(path)
        for a in applets:
            if a not in written:
                ti = tarfile.TarInfo(a)
                ti.type, ti.linkname, ti.mode = tarfile.SYMTYPE, "/bin/busybox", 0o777
                tar.addfile(ti)
                written.add(a)
        for path, (data, mode) in overlay.items():
            ti = tarfile.TarInfo(path)
            ti.size, ti.mode = len(data), mode
            tar.addfile(ti, io.BytesIO(data))
    rootfs = rootfs_buf.getvalue()
    rootfs_id = hashlib.sha256(rootfs).hexdigest()[:16]

    # ---- initramfs.cpio.gz
    c = Cpio()
    for d in ["bin", "sbin", "dev", "proc", "sys", "data", "guest", "newroot", "lib/modules", "usr/lib", "tmp"]:
        c.dir(d)
    c.chardev("dev/console", 5, 1)
    c.chardev("dev/null", 1, 3)
    c.file("bin/busybox", files["bin/busybox.static"][1], 0o755)
    c.file("init", (HERE / "init").read_bytes(), 0o755)

    # mke2fs and the libraries it links (resolving symlinks inside the package set).
    def add_with_links(path: str) -> None:
        m, d = files[path]
        if m.issym():
            target = m.linkname if m.linkname.startswith("/") else os.path.normpath(os.path.join(os.path.dirname(path), m.linkname))
            c.dir(os.path.dirname(path))
            c.symlink(path, m.linkname)
            add_with_links(target.lstrip("/"))
        else:
            c.dir(os.path.dirname(path))
            c.file(path, d, m.mode & 0o777)

    add_with_links("sbin/mke2fs")
    c.symlink("sbin/mkfs.ext4", "mke2fs")
    # Every shared library mke2fs needs, found by walking DT_NEEDED.
    def real(path: str) -> bytes:
        m, d = files[path]
        while m.issym():
            path = (m.linkname if m.linkname.startswith("/") else os.path.normpath(os.path.join(os.path.dirname(path), m.linkname))).lstrip("/")
            m, d = files[path]
        return d

    seen: set[str] = set()
    todo = ["sbin/mke2fs"]
    while todo:
        for lib in elf_needed(real(todo.pop())):
            if lib in seen:
                continue
            seen.add(lib)
            path = next((f"{d}/{lib}" for d in ("lib", "usr/lib") if f"{d}/{lib}" in files), None)
            if path is None:
                raise SystemExit(f"initramfs: library {lib} not found in the package set")
            add_with_links(path)
            todo.append(path)
    for p in list(files):
        if re.match(r"^lib/ld-musl-[^/]+\.so\.1$", p):
            add_with_links(p)
    modules = module_closure(files, kdir, INITRAMFS_MODULES)
    order = []
    for i, (n, raw) in enumerate(modules):
        fn = f"{i:02d}-{n}.ko"
        c.file(f"lib/modules/{fn}", raw)
        order.append(fn)
    c.file("lib/modules/load-order", ("\n".join(order) + "\n").encode())
    initramfs = gzip.compress(c.finish(), compresslevel=9, mtime=0)

    (out / "vmlinuz").write_bytes(kernel)
    (out / "initramfs.cpio.gz").write_bytes(initramfs)
    (out / "rootfs.tar.gz").write_bytes(rootfs)
    manifest = {
        "rootfs_id": rootfs_id,
        "arch": args.arch,
        "alpine": ALPINE,
        "kernel": kver,
        "docker": docker_v,
        "containerd": idx.pkgs["containerd"]["V"],
        "runc": idx.pkgs["runc"]["V"],
        "initramfs_modules": [n for n, _ in modules],
    }
    (out / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    mb = lambda b: f"{len(b) / 1048576:.1f} MB"
    log(f"Done: kernel {kver} {mb(kernel)}, initramfs {mb(initramfs)}, rootfs {mb(rootfs)} (id {rootfs_id})")
    log(f"  Docker Engine {docker_v}; initramfs modules: {', '.join(n for n, _ in modules) or 'none (built in)'}")


if __name__ == "__main__":
    main()
