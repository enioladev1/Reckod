//! Takes Reckod off this Mac, step by step, reporting each one: hands the
//! Docker CLI back, stops the engine, removes local domains, the CLI links
//! and the PATH line Reckod suggested, and (only if asked) Reckod's data.
//! The app itself is left for the user to move to the Trash.

use crate::{context, domains, paths, process, vm};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};

fn line(app: &AppHandle, task: &str, s: impl Into<String>) {
    let _ = app.emit("task-line", process::TaskLine { task: task.into(), line: s.into() });
}

/// A link Reckod made: it points at the CLI tools inside a Reckod app.
fn ours(link: &Path) -> bool {
    let Ok(target) = std::fs::read_link(link) else { return false };
    target.starts_with(paths::bundled_bin_dir()) || target.to_string_lossy().contains("/Reckod.app/Contents/Resources/bin/")
}

/// The exact line Setup suggests adding when it links into ~/.reckod/bin.
const PATH_LINE: &str = r#"export PATH="$HOME/.reckod/bin:$PATH""#;

pub async fn run(app: AppHandle, task: String, delete_data: bool) -> Result<(), String> {
    let say = |s: String| line(&app, &task, s);

    say("Handing the Docker CLI back…".into());
    match context::hand_back().await {
        Ok(ctx) => say(format!("  ✓ Docker CLI uses the \"{ctx}\" context; the reckod context is removed")),
        Err(e) => say(format!("  ✗ {e}")),
    }

    say("Stopping the engine…".into());
    vm::stop(app.clone()).await?;
    say("  ✓ Stopped".into());

    let d = domains::status(false);
    if d.resolver || domains::trusted() {
        say("Removing local domains (macOS asks for your password)…".into());
        match tokio::task::spawn_blocking(domains::disable).await.map_err(|e| e.to_string())? {
            Ok(()) => say("  ✓ Removed *.reckod.local and the certificate trust".into()),
            Err(e) => say(format!("  ✗ {e}")),
        }
    }

    say("Removing CLI links…".into());
    let links: Vec<PathBuf> = vec![
        PathBuf::from("/usr/local/bin/docker"),
        paths::bin_dir().join("docker"),
        paths::cli_plugins_dir().join("docker-compose"),
        paths::cli_plugins_dir().join("docker-buildx"),
    ];
    let mut any = false;
    for l in links.iter().filter(|l| ours(l)) {
        any = true;
        match std::fs::remove_file(l) {
            Ok(()) => say(format!("  ✓ {}", l.display())),
            Err(e) => say(format!("  ✗ {} ({e}); remove it with: sudo rm {}", l.display(), l.display())),
        }
    }
    if !any {
        say("  • None: your own Docker CLI tools were used".into());
    }

    for name in [".zshrc", ".zprofile", ".bash_profile", ".bashrc", ".profile"] {
        let f = paths::home().join(name);
        let Ok(text) = std::fs::read_to_string(&f) else { continue };
        if !text.lines().any(|l| l.trim() == PATH_LINE) {
            continue;
        }
        let kept: Vec<&str> = text.lines().filter(|l| l.trim() != PATH_LINE && l.trim() != crate::provision::PATH_COMMENT).collect();
        let mut out = kept.join("\n");
        if text.ends_with('\n') {
            out.push('\n');
        }
        match std::fs::write(&f, out) {
            Ok(()) => say(format!("  ✓ Removed Reckod's PATH line from ~/{name}")),
            Err(e) => say(format!("  ✗ ~/{name}: {e}")),
        }
    }

    let root = paths::root();
    if delete_data {
        say(format!("Deleting {} (all Docker data in Reckod)…", root.display()));
        match std::fs::remove_dir_all(&root) {
            Ok(()) => say("  ✓ Deleted".into()),
            Err(e) => say(format!("  ✗ {e}")),
        }
    } else {
        // Everything but the data, settings and certificate authority.
        for sub in ["run", "bin", "dev", "buildx-previous.json", "context-previous"] {
            let p = root.join(sub);
            let _ = if p.is_dir() { std::fs::remove_dir_all(&p) } else { std::fs::remove_file(&p) };
        }
        say(format!("Kept {} (your images, containers and volumes); delete it to free the space.", root.display()));
    }
    say("Done. Quit Reckod and move it to the Trash.".into());
    Ok(())
}
