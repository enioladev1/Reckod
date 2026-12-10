#!/bin/sh
# Brings the guest up: filesystems, modules, network, host folders.
export PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
mount -t proc proc /proc
mount -t sysfs sysfs /sys
mount -t devtmpfs devtmpfs /dev
mkdir -p /dev/pts /dev/shm /run /tmp /mnt/data /mnt/mac
mount -t devpts -o gid=5,mode=620,ptmxmode=666 devpts /dev/pts
mount -t tmpfs -o mode=1777 tmpfs /dev/shm
mount -t tmpfs -o mode=755 tmpfs /run
mount -t tmpfs -o mode=1777 tmpfs /tmp
mount -t cgroup2 cgroup2 /sys/fs/cgroup

# Persistent Docker data on the data disk.
mount -t ext4 /dev/vda /mnt/data
# Grow the filesystem if the disk was made bigger (online, no-op otherwise).
resize2fs /dev/vda >/dev/null 2>&1
mkdir -p /mnt/data/docker /mnt/data/containerd /var/lib/docker /var/lib/containerd
mount --bind /mnt/data/docker /var/lib/docker
mount --bind /mnt/data/containerd /var/lib/containerd

hostname reckod
KVER=$(uname -r)
[ -e "/lib/modules/$KVER/modules.dep" ] || depmod -a
for m in virtio_net virtio_console virtio_balloon virtio_rng vsock vmw_vsock_virtio_transport nf_tables nft_compat nft_chain_nat \
         overlay br_netfilter bridge veth vxlan ip_vs ip_vs_rr nf_nat xt_conntrack xt_MASQUERADE \
         xt_addrtype iptable_nat iptable_filter ip6table_nat ip6table_filter; do
  modprobe -q "$m" 2>/dev/null
done
sysctl -qw net.ipv4.ip_forward=1 net.bridge.bridge-nf-call-iptables=1 net.bridge.bridge-nf-call-ip6tables=1 2>/dev/null

ip link set lo up
ip link set eth0 up
udhcpc -i eth0 -b -q -t 10 -T 1 -p /run/udhcpc.pid -s /usr/share/udhcpc/default.script >/dev/null 2>&1
# The Mac is the NAT gateway; expose it like Docker Desktop does.
GW=$(ip route | awk '/default/ {print $3; exit}')
[ -n "$GW" ] && echo "$GW host.docker.internal" >> /etc/hosts

# macOS folders (/Users, /Volumes, /private) so bind mounts use host paths.
if mount -t virtiofs mac /mnt/mac 2>/dev/null; then
  for d in Users Volumes private; do
    if [ -d "/mnt/mac/$d" ]; then mkdir -p "/$d" && mount --bind "/mnt/mac/$d" "/$d"; fi
  done
  [ -e /var/folders ] || ln -s /private/var/folders /var/folders
fi

(ntpd -n -q -p pool.ntp.org >/dev/null 2>&1 &)
echo "reckod: guest ready" > /dev/console
