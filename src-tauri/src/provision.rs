//! First-run setup. Everything Reckod needs ships inside the app: the Linux
//! guest (kernel + Docker Engine) and the official Docker CLI, Compose and
//! Buildx. Nothing is downloaded. Setup only makes the bundled CLI tools
//! reachable from the user's terminal, with symlinks created where nothing
//! exists yet; an existing `docker` or plugin is never replaced.

use crate::{applog, paths, process};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dependency {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub found: bool,
    pub path: Option<String>,
    /// false when the user cannot fix it from setup (e.g. unsupported Mac).
    pub installable: bool,
}

/// Directories a login shell usually has on PATH.
const TERMINAL_DIRS: [&str; 4] = ["/usr/local/bin", "/opt/homebrew/bin", "/usr/bin", "/Applications/Docker.app/Contents/Resources/bin"];

/// The line that puts `~/.reckod/bin` on PATH; uninstall removes exactly it.
pub const PATH_LINE: &str = r#"export PATH="$HOME/.reckod/bin:$PATH""#;
/// The comment written above it.
pub const PATH_COMMENT: &str = "# Added by Reckod: its docker command. Reckod's Uninstall removes this line.";
const PROFILES: [&str; 5] = [".zshrc", ".zprofile", ".bash_profile", ".bashrc", ".profile"];

/// Whether a shell profile puts `~/.reckod/bin` on PATH.
fn path_line_present() -> bool {
    PROFILES.iter().any(|n| std::fs::read_to_string(paths::home().join(n)).is_ok_and(|t| t.lines().any(|l| l.trim() == PATH_LINE)))
}

/// The profile the user's login shell reads.
fn shell_profile() -> PathBuf {
    let shell = std::env::var("SHELL").unwrap_or_default();
    paths::home().join(if shell.ends_with("bash") { ".bash_profile" } else if shell.ends_with("zsh") || shell.is_empty() { ".zshrc" } else { ".profile" })
}

/// A `docker` a new terminal will find. `~/.reckod/bin` only counts when a
/// profile puts it on PATH; a link to a deleted app does not count at all.
fn terminal_docker() -> Option<PathBuf> {
    let own = paths::bin_dir().join("docker");
    TERMINAL_DIRS
        .iter()
        .map(|d| Path::new(d).join("docker"))
        .find(|p| p.exists())
        .or_else(|| (own.exists() && path_line_present()).then_some(own))
}

fn plugin_path(name: &str) -> Option<PathBuf> {
    [
        paths::cli_plugins_dir(),
        "/usr/local/lib/docker/cli-plugins".into(),
        "/opt/homebrew/lib/docker/cli-plugins".into(),
        "/Applications/Docker.app/Contents/Resources/cli-plugins".into(),
    ]
    .into_iter()
    .map(|d| d.join(name))
    .find(|p| p.exists())
}

fn guest_version() -> Option<String> {
    let raw = std::fs::read(paths::resource_dir().join("guest/manifest.json")).ok()?;
    let v: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    Some(format!("Docker Engine {}, Linux {}", v["docker"].as_str()?, v["kernel"].as_str()?))
}

pub fn check() -> Vec<Dependency> {
    let guest = guest_version();
    let vz = crate::vmm::Vm::is_supported();
    let docker = terminal_docker();
    let compose = plugin_path("docker-compose");
    let buildx = plugin_path("docker-buildx");
    let show = |p: &Option<PathBuf>| p.as_ref().map(|p| p.display().to_string());
    vec![
        Dependency {
            id: "vz",
            name: "Virtualization",
            description: "Apple Virtualization.framework is not available on this Mac",
            found: vz,
            path: vz.then(|| "Apple Virtualization.framework".into()),
            installable: false,
        },
        Dependency {
            id: "guest",
            name: "Linux runtime (bundled)",
            description: "The bundled guest image is missing from the app",
            found: guest.is_some(),
            path: guest,
            installable: false,
        },
        Dependency {
            id: "docker",
            name: "docker command",
            description: "Link the bundled Docker CLI into your terminal",
            found: docker.is_some(),
            path: show(&docker),
            installable: true,
        },
        Dependency {
            id: "compose",
            name: "docker compose",
            description: "Link the bundled Compose plugin",
            found: compose.is_some(),
            path: show(&compose),
            installable: true,
        },
        Dependency {
            id: "buildx",
            name: "docker buildx",
            description: "Link the bundled Buildx plugin",
            found: buildx.is_some(),
            path: show(&buildx),
            installable: true,
        },
    ]
}

fn line(app: &AppHandle, msg: impl Into<String>) {
    let _ = app.emit("task-line", process::TaskLine { task: "setup".into(), line: msg.into() });
}

fn bundled(name: &str) -> Result<PathBuf, String> {
    let p = paths::bundled_bin_dir().join(name);
    if p.is_file() {
        Ok(p)
    } else {
        Err(format!("{name} is missing from the app bundle"))
    }
}

/// A symlink whose target is gone, e.g. left behind by an uninstalled app.
fn dangling(p: &Path) -> bool {
    p.symlink_metadata().is_ok_and(|m| m.file_type().is_symlink()) && !p.exists()
}

/// Creates `link` → `target` only if nothing usable is at `link`. A broken
/// symlink is replaced (and said so); anything else is left untouched.
fn link(app: &AppHandle, target: &Path, link: &Path) -> Result<(), String> {
    if dangling(link) {
        let old = std::fs::read_link(link).map(|t| t.display().to_string()).unwrap_or_default();
        std::fs::remove_file(link).map_err(|e| format!("{}: {e}", link.display()))?;
        line(app, format!("Replaced a broken link at {} (it pointed to {old}, which no longer exists)", link.display()));
    } else if link.symlink_metadata().is_ok() {
        if std::fs::read_link(link).is_ok_and(|t| t == target) {
            return Ok(());
        }
        return Err(format!("{} already exists; leaving it untouched", link.display()));
    }
    if let Some(dir) = link.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    std::os::unix::fs::symlink(target, link).map_err(|e| format!("{}: {e}", link.display()))
}

fn link_docker(app: &AppHandle) -> Result<(), String> {
    let target = bundled("docker")?;
    let system = Path::new("/usr/local/bin/docker");
    match link(app, &target, system) {
        Ok(()) => {
            line(app, format!("Linked {} → {}", system.display(), target.display()));
            Ok(())
        }
        Err(e) => {
            // /usr/local/bin needs admin rights on some Macs: use ~/.reckod/bin.
            line(app, format!("Could not link into /usr/local/bin ({e})"));
            let own = paths::bin_dir().join("docker");
            link(app, &target, &own)?;
            line(app, format!("Linked {} → {}", own.display(), target.display()));
            add_path_line(app)
        }
    }
}

/// Puts `~/.reckod/bin` on PATH for new terminals (once).
fn add_path_line(app: &AppHandle) -> Result<(), String> {
    if path_line_present() {
        line(app, "~/.reckod/bin is already on your PATH");
        return Ok(());
    }
    let profile = shell_profile();
    let mut text = std::fs::read_to_string(&profile).unwrap_or_default();
    if !text.is_empty() && !text.ends_with('\n') {
        text.push('\n');
    }
    text.push_str(&format!("\n{PATH_COMMENT}\n{PATH_LINE}\n"));
    std::fs::write(&profile, text).map_err(|e| format!("{}: {e}", profile.display()))?;
    line(app, format!("Added ~/.reckod/bin to PATH in {}. Open a new terminal window to use docker.", profile.display()));
    Ok(())
}

fn link_plugin(app: &AppHandle, name: &str) -> Result<(), String> {
    let target = bundled(name)?;
    let dest = paths::cli_plugins_dir().join(name);
    link(app, &target, &dest)?;
    line(app, format!("Linked {} → {}", dest.display(), target.display()));
    Ok(())
}

pub async fn install(app: AppHandle, id: String) -> Result<(), String> {
    let result = match id.as_str() {
        "docker" => link_docker(&app),
        "compose" => link_plugin(&app, "docker-compose"),
        "buildx" => link_plugin(&app, "docker-buildx"),
        "vz" => Err("This Mac does not support Apple Virtualization.framework.".into()),
        "guest" => Err("The app bundle is incomplete; reinstall Reckod.".into()),
        _ => Err("unknown component".into()),
    };
    match &result {
        Ok(_) => applog::info(&app, format!("Set up {id}")),
        Err(e) => {
            applog::error(&app, format!("Setting up {id} failed: {e}"));
            line(&app, format!("Error: {e}"));
        }
    }
    result
}
