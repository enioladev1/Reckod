<p align="center">
  <img src="assets/logo.svg" width="96" height="96" alt="Reckod logo">
</p>

<h1 align="center">Reckod</h1>

<p align="center">
  A lightweight, open-source Docker Desktop alternative for macOS.<br>
  The real Docker Engine in a small Linux VM, with a native app to manage it.
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/macOS-12%2B-black.svg" alt="macOS 12+">
  <img src="https://img.shields.io/badge/status-early%20preview-orange.svg" alt="Status: early preview">
</p>

---

Reckod runs the official Docker Engine (`dockerd`, containerd, runc, BuildKit, Swarm) inside a Linux VM started with Apple's Virtualization.framework, and gives you a fast desktop app on top. The `docker` CLI, `docker compose`, `docker buildx` and every tool that talks to the Docker socket work unchanged.

Everything Reckod needs ships inside the app: the Linux guest, the Docker CLI, Compose and Buildx. Setup downloads nothing and takes seconds.

> **Status:** early preview (0.1). It is used daily on an Intel Mac with macOS 12.7. Expect rough edges, and please report them.

## Contents

- [Features](#features)
- [Requirements](#requirements)
- [Install](#install)
- [Getting started](#getting-started)
- [Using the Docker CLI](#using-the-docker-cli)
- [Local HTTPS domains](#local-https-domains)
- [Resource usage](#resource-usage)
- [How it works](#how-it-works)
- [Security](#security)
- [Files Reckod creates](#files-reckod-creates)
- [Uninstall](#uninstall)
- [Building from source](#building-from-source)
- [Project layout](#project-layout)
- [Known limitations](#known-limitations)
- [Contributing](#contributing)
- [License](#license)

## Features

- **Real Docker, nothing reimplemented.** Docker Engine 29, containerd, runc, BuildKit and Swarm mode run in the VM, so behaviour matches Linux servers.
- **Containers:** start, stop, restart, pause, remove; logs, live CPU and memory stats, an interactive terminal (`docker exec`), environment, mounts and port links.
- **Images, volumes and networks:** pull with progress, tag, push, inspect and remove.
- **Compose:** add `docker-compose.yml` files and run up, down, stop, restart and rebuild, per project or per service.
- **Builds:** build an image from a folder, and see every BuildKit build (from the app, the CLI or Compose) with a step-by-step log. Cached steps are marked; failed steps open automatically.
- **Swarm:** initialise or leave a single-node swarm, and manage services and stacks.
- **Storage:** see what images, containers, volumes and build cache use, and reclaim space. Freed space goes back to macOS. A build cache limit (20 GiB by default) keeps BuildKit's cache in check automatically.
- **Import from Docker Desktop:** bring containers, images and volumes (with their data) over in a few clicks. Docker Desktop is left as it is.
- **Local HTTPS domains:** `https://<container>.reckod.local` for every running container, with a certificate your Mac trusts.
- **Port forwarding:** published ports appear on `127.0.0.1` on your Mac, as with Docker Desktop.
- **Folder sharing:** bind mounts from `/Users`, `/Volumes` and `/private` work through virtiofs.
- **Overview:** live CPU, memory and disk use of the VM and of the app itself, as Activity Monitor counts them.
- **Lightweight by design:** the UI updates from Docker's event stream instead of polling, and the VM gives unused memory back to macOS.

## Requirements

- macOS 12 Monterey or later.
- An Intel or Apple Silicon Mac.
- About 250 MB for the app. Docker data lives in a sparse disk image that grows as you use it, up to the limit you set (60 GiB by default).

## Install

Download the build for your Mac from the [Releases](../../releases) page:

| Your Mac | Download |
| --- | --- |
| Apple Silicon (M1 and later) | `Reckod_<version>_Apple-Silicon.dmg` |
| Intel | `Reckod_<version>_Intel.dmg` |

Not sure which one? Choose **Apple menu → About This Mac**: it shows **Chip** on Apple Silicon and **Processor** on Intel.

Open the `.dmg` and drag `Reckod.app` to `/Applications`. Each release also has the app as a `.app.zip`. You can also build it yourself (see [Building from source](#building-from-source)).

Reckod is signed ad hoc, not with an Apple Developer ID, so macOS refuses to open a downloaded copy the first time. Right-click the app, choose **Open**, then confirm. If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/Reckod.app` and open it again. Apps you build yourself open normally.

## Getting started

1. Open Reckod. The setup screen checks the bundled components and:
   - links the bundled `docker` CLI into `/usr/local/bin` (or `~/.reckod/bin` if that folder is not writable), and the Compose and Buildx plugins into `~/.docker/cli-plugins`. **Existing tools are never replaced:** if you already have them, Reckod uses yours.
   - asks for the VM's CPU and memory limits (default 2 CPUs and 2 GiB). These are limits, not reservations. Idle CPUs cost nothing, and the VM only takes the memory it uses.
2. Start the runtime. The first boot prepares the disk and takes about 10 seconds; later boots take about 3.
3. Click **Use Reckod** (Settings → Docker CLI) to point the `docker` CLI at Reckod.

You can switch back to another engine at any time from the same place. Reckod only changes the active Docker context, so switching is reversible and other engines' data is never touched.

## Using the Docker CLI

Reckod registers a Docker context named `reckod`:

```bash
docker context use reckod       # make Reckod the default engine
docker run -d -p 8080:80 nginx  # then open http://localhost:8080
docker compose up -d --build
docker context use default      # switch back
```

To use Reckod for a single command without switching:

```bash
docker --context reckod ps
DOCKER_HOST=unix://$HOME/.reckod/run/docker.sock docker ps
```

When you click **Use Reckod**, builds also move to Reckod's BuildKit. If another builder was set as your default, Reckod remembers it and restores it when you switch away.

The engine keeps running after you close the window, so `docker` keeps working. Stop it from the app.

## Local HTTPS domains

Every running container can get a real HTTPS address:

| Address | Goes to |
| --- | --- |
| `https://<container>.reckod.local` | the container's main port (lowest published, else lowest exposed, else 80) |
| `https://<service>.<project>.reckod.local` | a Compose service |
| `https://<port>.<name>.reckod.local` | a specific port of that container |

Plain `http://` works on the same names. Containers do not need published ports.

Turn it on in **Settings → Local domains → Set up**. macOS asks for your password twice:

1. **Names:** Reckod writes `/etc/resolver/reckod.local`, so macOS asks Reckod's small DNS server (127.0.0.1:53537) about `*.reckod.local`. It answers `127.0.0.1` for those names and nothing else.
2. **Certificate:** Reckod creates its own certificate authority in `~/.reckod/tls` and adds it to your login keychain as trusted for websites. Its name constraints let it vouch only for `reckod.local` and `reckod.localhost` names, so it cannot be used for any other site, even if its key leaked.

The router listens on ports 443 and 80 and serves only connections from your own Mac. If another app already uses those ports, Reckod uses 9443 and 9080 until they free up (for example `https://web.reckod.local:9443`), then switches over by itself. Settings shows which app holds the port and can stop it for you, after you confirm.

**Turn off** removes the resolver file and the certificate trust. Firefox keeps its own certificate list; import `~/.reckod/tls/ca.pem` there if you use it.

## Resource usage

- **Memory.** The VM's memory setting is a ceiling. The guest reports its memory use every second, and Reckod sizes a memory balloon to match: what containers use plus headroom (at least 384 MiB, never below 512 MiB). It grows at once when containers need more, and shrinks back after about 10 calm seconds. Measured on an Intel Mac with macOS 12.7: about 340 MB idle, about 530 MB with nginx running.
- **CPU.** Idle virtual CPUs cost nothing. Overview shows the VM's CPU use as cores (for example "0.4 of 4 cores").
- **Disk.** Docker data lives in `~/.reckod/vm/data.img`, a sparse file that only takes the space actually used. The guest supports TRIM, so space you free in Docker returns to macOS: right after a cleanup on the Storage page, and every 15 minutes otherwise.

## How it works

```
┌──────────────────── Reckod.app (Tauri) ─────────────────────┐
│ React UI ── invoke / events ── Rust core                    │
│   docker.rs     Docker Engine API over the Unix socket      │
│   streams.rs    logs, stats, pulls, the /events watcher     │
│   context.rs    docker context + buildx builder switching   │
│   cli.rs        compose / build / push / stack tasks        │
│   terminal.rs   PTY sessions (docker exec, shells)          │
│   vm.rs         starts and stops the VM helper              │
└──────────────┬──────────────────────────────────────────────┘
               │ spawns, detached (same binary: `reckod vm-run`)
┌──────────────▼──────────── VM helper ────────────────────────┐
│ vmm.rs     Virtualization.framework: boot, disk, virtiofs,   │
│            NAT, vsock, memory balloon                        │
│ vmrun.rs   ~/.reckod/run/docker.sock ↔ vsock 2375            │
│            127.0.0.1:<published port> ↔ vsock 2376          │
│            memory balloon, clock sync, TRIM                  │
│ domains.rs *.reckod.local DNS, HTTPS router, CA              │
└──────────────┬──────────────────────────────────────────────┘
               │ virtio-vsock · virtio-blk · virtiofs · NAT
┌──────────────▼──────── Linux VM (Alpine guest) ──────────────┐
│ dockerd · containerd · runc · BuildKit · Swarm               │
│ reckod-relay: framed vsock ↔ Unix/TCP sockets                │
└──────────────────────────────────────────────────────────────┘
```

- **Hypervisor.** Reckod calls Apple's Virtualization.framework directly (Linux boot loader, virtio block, network, vsock, virtiofs, entropy and memory balloon). No QEMU and no Lima.
- **Guest.** An Alpine `linux-virt` kernel, a 2 MB initramfs and a root filesystem with Alpine's official `docker-engine`, `containerd` and `runc` packages, about 100 MB in total. `guest/build.py` builds it on macOS and verifies every download: the package index signatures against pinned Alpine keys, and every package's hashes.
- **Boot.** On first boot the guest formats the data disk and unpacks its OS onto it. App updates that ship a new guest replace the OS files and keep your Docker data.
- **VM helper.** The app re-runs its own binary as `reckod vm-run`, detached, so the engine outlives the window. It holds a lock in `~/.reckod/run/vm.pid` and powers the guest off cleanly on Stop.
- **vsock framing.** Virtualization.framework turns a vsock half-close into a full close, which would cut off `docker run` output and piped stdin. So the host never half-closes. Data to the guest is framed (`u32` length + bytes; an empty frame means end of input), and a small static Rust relay in the guest (`guest/relay`) turns that into a real half-close.

## Security

- **No network-exposed engine.** The Docker API is reachable only through `~/.reckod/run/docker.sock`, a Unix socket owned by you (mode 0600). Nothing exposes it over TCP.
- **Published ports stay local.** They are forwarded on `127.0.0.1` only.
- **Local domains are local.** The HTTPS router drops any connection that does not come from your Mac. macOS 12 only lets apps bind ports 80 and 443 on all addresses, hence the check. The certificate authority is name-constrained to `reckod.local` names.
- **Your other tools are left alone.** Reckod never replaces an existing `docker` binary or plugin, never edits another engine's data, and switches engines only through `docker context`, which is reversible. Dangerous actions (removing data, pruning volumes, stopping another app) always ask first.
- **No shell injection.** Child processes are started with argument lists, never through a shell, and user-supplied names, paths and references are validated.
- **Verified downloads at build time.** The guest packages and the Docker CLI tools are checked against signatures or pinned checksums.

Found a security issue? Please report it privately to the maintainers rather than in a public issue.

## Files Reckod creates

| Path | What |
| --- | --- |
| `~/.reckod/config.json` | settings (CPU, memory, disk, build cache limit, Compose files) |
| `~/.reckod/vm/data.img` | the VM disk: all images, containers, volumes and build cache |
| `~/.reckod/vm/console.log`, `vmrun.log` | guest console and VM helper logs |
| `~/.reckod/run/` | `docker.sock`, the helper's pid file, router state |
| `~/.reckod/tls/` | the local-domains certificate authority (key readable only by you) |
| `~/.reckod/bin/docker` | the CLI link, only if `/usr/local/bin` was not writable |
| `~/.docker/contexts/` | the `reckod` Docker context |
| `~/.docker/cli-plugins/docker-compose`, `docker-buildx` | links to the bundled plugins, only if you had none |
| `/usr/local/bin/docker` | link to the bundled CLI, only if you had none |
| `/etc/resolver/reckod.local` | only if you set up local domains |

## Uninstall

**Settings → Danger zone → Uninstall Reckod** does all of this for you, except deleting the app: it switches the Docker CLI back to the context you used before, stops the engine, removes local domains, the CLI links and PATH line Reckod created, and, only if you tick the box, `~/.reckod`. Then move Reckod.app to the Trash.

To do it by hand:

1. In Reckod: **Settings → Local domains → Turn off** (if you set it up), then **Stop** the runtime and quit.
2. Switch the Docker CLI back to another engine and remove the context:
   ```bash
   docker context use default
   docker context rm reckod
   ```
3. Remove the links Reckod created. Check first that they point into `Reckod.app`:
   ```bash
   ls -l /usr/local/bin/docker ~/.docker/cli-plugins/docker-compose ~/.docker/cli-plugins/docker-buildx
   ```
4. Delete Reckod's data, which includes all Docker data stored in Reckod, and the app:
   ```bash
   rm -rf ~/.reckod
   rm -rf /Applications/Reckod.app
   ```

## Building from source

### Prerequisites

- Xcode Command Line Tools: `xcode-select --install`
- Rust via [rustup](https://rustup.rs), plus the musl target for the guest relay:
  ```bash
  rustup target add x86_64-unknown-linux-musl   # Apple Silicon: aarch64-unknown-linux-musl
  ```
- Node.js 20.19+ or 22.12+, and [pnpm](https://pnpm.io)
- Python 3 (for `guest/build.py`)

### Build

```bash
pnpm install
python3 guest/build.py           # the Linux guest → src-tauri/resources/guest
scripts/fetch-host-tools.sh      # docker, compose, buildx → src-tauri/resources/bin
pnpm tauri build --bundles app   # → src-tauri/target/release/bundle/macos/Reckod.app
```

`guest/build.py` and `fetch-host-tools.sh` build for the Mac you run them on. Pass `--arch aarch64` and `aarch64` to build for Apple Silicon from an Intel Mac, and the reverse with `x86_64`. Both cache their downloads; run them again only when bumping versions.

### Release

`.github/workflows/release.yml` builds `Reckod.app` and a `.dmg` for Intel and Apple Silicon on GitHub's macOS runners, each for macOS 12 or later. Push a version tag to run it:

```bash
git tag v0.1.0
git push origin v0.1.0
```

It creates a draft release with both builds attached; check it and publish it on GitHub. To build without releasing, run the workflow from the Actions tab and download the builds from the run. Keep the tag in step with `version` in `src-tauri/tauri.conf.json`, which names the files.

### Develop

```bash
pnpm tauri dev
```

UI changes appear instantly. Rust changes rebuild and restart the app by themselves. Changes to the VM helper (`vmrun.rs`, `vmm.rs`, `domains.rs`) take effect after restarting the runtime, and guest changes after rerunning `guest/build.py` and restarting the runtime. Quit an installed Reckod.app before running the dev build.

The app's web view uses the WebKit that shipped with macOS 12, which matches Safari 15. `vite.config.ts` therefore compiles code for Safari 15 in both dev and release builds; keep it that way.

### Test

```bash
cd src-tauri && cargo test
# Read-only API tests against any running engine:
RECKOD_DOCKER_SOCK=/path/to/docker.sock cargo test -- --ignored
```

`RECKOD_DOCKER_SOCK` also works with `pnpm tauri dev`: it points the UI at an existing Docker engine instead of the VM.

## Project layout

```
src/                     React UI (Vite, Tailwind CSS, Zustand, Hugeicons)
  pages/                 Overview, Containers, Images, Volumes, Networks,
                         Compose, Swarm, Builds, Storage, Logs, Settings, Setup
  components/            UI primitives, icons, build log, terminal
  lib/                   API bridge to Rust, hooks, helpers
  store/                 app state
src-tauri/               Rust core and the VM helper (see "How it works")
  entitlements.plist     com.apple.security.virtualization
  resources/             generated: guest image and CLI tools (not in git)
guest/                   Linux guest builder
  build.py               builds the guest from verified Alpine packages
  init, files/           boot stage and guest configuration
  relay/                 reckod-relay (Rust, static musl binary)
  keys/                  pinned Alpine signing keys
scripts/                 fetch-host-tools.sh
.github/workflows/        release.yml: Intel and Apple Silicon builds
assets/                  logo
```

## Known limitations

- **macOS 12 keeps the VM's peak memory.** On Monterey, memory the guest has used is not returned to macOS until the VM restarts, even after the balloon shrinks. Reckod keeps the balloon tight to limit this; restart the runtime to reclaim memory after a very large build.
- **The disk can grow but not shrink.** CPU, memory, disk size and folder-sharing changes apply on the next start.
- **TCP only.** Published UDP ports are not forwarded yet.
- **`host.docker.internal` is not automatic.** Add `--add-host=host.docker.internal:host-gateway` (Compose: `extra_hosts`) to reach your Mac from a container.
- **Import from Docker Desktop** recreates containers from their settings: files changed inside a container outside its volumes are not copied, and only `local` volumes and `bridge` networks are imported.

## Contributing

Issues and pull requests are welcome. For larger changes, please open an issue first so we can agree on the approach.

When contributing:

- Keep Reckod light. Prefer the Docker event stream to polling, and measure memory and CPU before and after a change.
- Run `cargo test` in `src-tauri` and `pnpm build` before opening a pull request.
- Don't commit generated files (`src-tauri/resources/`, build output).
- Code you contribute is licensed under Apache-2.0, like the rest of the project.

## License

Reckod is licensed under the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) for attributions and for the licences of the components bundled in the app: the Linux kernel (GPL-2.0), Alpine packages, and the Docker CLI, Compose and Buildx (Apache-2.0).

Docker and the Docker logo are trademarks of Docker, Inc. Reckod is an independent project, not affiliated with or endorsed by Docker, Inc.
