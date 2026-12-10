#!/bin/sh
# Stops Docker cleanly so containers and the data disk shut down safely.
killall -TERM dockerd 2>/dev/null
i=0; while pidof dockerd >/dev/null && [ $i -lt 150 ]; do sleep 0.1; i=$((i+1)); done
killall -TERM containerd 2>/dev/null
sync
umount /var/lib/docker /var/lib/containerd /mnt/data 2>/dev/null
