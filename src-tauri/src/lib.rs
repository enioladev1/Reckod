//! Reckod desktop shell: wires Tauri commands to the runtime modules.

mod applog;
mod cli;
mod config;
mod context;
mod docker;
mod domains;
mod logos;
mod migrate;
mod uninstall;
mod paths;
mod process;
mod provision;
mod streams;
mod terminal;
mod vm;
mod vmm;
pub mod vmrun;

use config::Settings;
use serde_json::Value;
use tauri::AppHandle;

type R<T> = Result<T, String>;

// ---- runtime -------------------------------------------------------------

#[tauri::command]
async fn runtime_status() -> vm::RuntimeStatus {
    vm::status().await
}

#[tauri::command]
async fn runtime_start(app: AppHandle) -> R<()> {
    vm::start(app).await
}

#[tauri::command]
async fn runtime_stop(app: AppHandle) -> R<()> {
    vm::stop(app).await
}

#[tauri::command]
async fn runtime_restart(app: AppHandle) -> R<()> {
    vm::stop(app.clone()).await?;
    vm::start(app).await
}

#[tauri::command]
async fn runtime_reset(app: AppHandle) -> R<()> {
    vm::reset(app).await
}

#[tauri::command]
fn runtime_trim() -> R<()> {
    vm::trim()
}

#[tauri::command]
async fn image_logo(reference: String) -> Option<String> {
    logos::logo(reference).await
}

#[tauri::command]
async fn domains_status(full: bool) -> domains::Status {
    tokio::task::spawn_blocking(move || domains::status(full)).await.unwrap_or_default()
}

#[tauri::command]
async fn domains_enable() -> R<()> {
    tokio::task::spawn_blocking(domains::enable).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn domains_free_port() -> R<String> {
    tokio::task::spawn_blocking(domains::free_https_port).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn domains_disable() -> R<()> {
    tokio::task::spawn_blocking(domains::disable).await.map_err(|e| e.to_string())?
}

#[tauri::command]
async fn import_inventory() -> R<migrate::Inventory> {
    migrate::inventory().await
}

#[tauri::command]
async fn import_run(app: AppHandle, task: String, selection: migrate::Selection) -> R<()> {
    migrate::run(app, task, selection).await
}

#[tauri::command]
fn import_open_desktop() -> R<()> {
    migrate::open_desktop()
}

#[tauri::command]
async fn uninstall_run(app: AppHandle, task: String, delete_data: bool) -> R<()> {
    uninstall::run(app, task, delete_data).await
}

#[tauri::command]
fn app_quit(app: AppHandle) {
    app.exit(0);
}

#[tauri::command]
fn runtime_disk() -> Option<vm::DiskInfo> {
    vm::disk_info()
}

#[tauri::command]
fn runtime_metrics() -> vm::Metrics {
    vm::metrics()
}

// ---- setup ---------------------------------------------------------------

#[tauri::command]
fn setup_check() -> Vec<provision::Dependency> {
    provision::check()
}

#[tauri::command]
async fn setup_install(app: AppHandle, id: String) -> R<()> {
    provision::install(app, id).await
}

// ---- settings ------------------------------------------------------------

#[tauri::command]
fn settings_get() -> Settings {
    Settings::load()
}

#[tauri::command]
async fn settings_save(app: AppHandle, settings: Settings) -> R<()> {
    settings.validate()?;
    if let Some(d) = vm::disk_info() {
        if (settings.disk_gib as u64) << 30 < d.size {
            return Err(format!("The disk can grow but not shrink (it is {} GiB now).", d.size >> 30));
        }
    }
    // CPU and memory apply the next time the VM starts.
    let _ = app;
    settings.save()
}

// ---- docker api ----------------------------------------------------------

#[tauri::command]
async fn docker_request(method: String, path: String, body: Option<Value>) -> R<Value> {
    docker::request(&method, &path, body.as_ref()).await
}

#[tauri::command]
fn stream_start(app: AppHandle, id: String, method: String, path: String, body: Option<Value>, kind: String) {
    streams::start(app, id, method, path, body, kind)
}

#[tauri::command]
fn stream_stop(id: String) {
    streams::stop(&id)
}

// ---- docker cli / contexts -----------------------------------------------

#[tauri::command]
async fn cli_info() -> context::CliInfo {
    context::info().await
}

#[tauri::command]
async fn build_history() -> Vec<Value> {
    context::build_history().await
}

#[tauri::command]
fn build_logs_follow(app: AppHandle, id: String) -> R<()> {
    context::follow_build_log(app, id)
}

#[tauri::command]
fn build_logs_stop() {
    context::stop_build_log()
}

#[tauri::command]
async fn build_inspect(id: String) -> R<context::BuildState> {
    context::build_inspect(&id).await
}

#[tauri::command]
async fn build_meta(ids: Vec<String>) -> std::collections::HashMap<String, context::BuildMeta> {
    context::build_meta(ids).await
}

#[tauri::command]
async fn build_remove(ids: Vec<String>, all: bool) -> R<()> {
    context::build_remove(ids, all).await
}

#[tauri::command]
async fn context_use(name: String) -> R<()> {
    context::use_context(&name).await
}

#[tauri::command]
async fn compose_run(app: AppHandle, task: String, files: Vec<String>, project: String, action: String, service: Option<String>) -> R<()> {
    cli::compose(app, task, files, project, action, service).await
}

#[tauri::command]
fn compose_add(file: String) -> R<Settings> {
    let mut s = Settings::load();
    if !std::path::Path::new(&file).is_file() {
        return Err("File not found".into());
    }
    if !s.compose_files.contains(&file) {
        s.compose_files.push(file);
        s.save()?;
    }
    Ok(s)
}

#[tauri::command]
fn compose_forget(file: String) -> R<Settings> {
    let mut s = Settings::load();
    s.compose_files.retain(|f| f != &file);
    s.save()?;
    Ok(s)
}

#[tauri::command]
fn compose_env_read(file: String) -> R<String> {
    cli::read_env(&file)
}

#[tauri::command]
fn compose_env_write(file: String, content: String) -> R<()> {
    cli::write_env(&file, &content)
}

#[tauri::command]
async fn image_build(app: AppHandle, task: String, context: String, dockerfile: Option<String>, tag: String, no_cache: bool) -> R<()> {
    cli::build(app, task, context, dockerfile, tag, no_cache).await
}

#[tauri::command]
async fn image_push(app: AppHandle, task: String, reference: String) -> R<()> {
    cli::push(app, task, reference).await
}

#[tauri::command]
async fn stack_deploy(app: AppHandle, task: String, file: String, name: String) -> R<()> {
    cli::stack_deploy(app, task, file, name).await
}

#[tauri::command]
async fn stack_rm(app: AppHandle, task: String, name: String) -> R<()> {
    cli::stack_rm(app, task, name).await
}

// ---- terminal ------------------------------------------------------------

#[tauri::command]
fn pty_open(app: AppHandle, id: String, container: Option<String>, cols: u16, rows: u16) -> R<()> {
    terminal::open(app, id, container, cols, rows)
}

#[tauri::command]
fn pty_write(id: String, data: String) -> R<()> {
    terminal::write(&id, &data)
}

#[tauri::command]
fn pty_resize(id: String, cols: u16, rows: u16) -> R<()> {
    terminal::resize(&id, cols, rows)
}

#[tauri::command]
fn pty_close(id: String) {
    terminal::close(&id)
}

#[tauri::command]
fn open_terminal_app(container: Option<String>) -> R<()> {
    cli::open_terminal_app(container)
}

#[tauri::command]
fn app_logs() -> Vec<applog::Entry> {
    applog::all()
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let handle = app.handle().clone();
            applog::info(&handle, format!(
                "Reckod started (macOS {}, {}, VM driver: {})",
                paths::macos_major(),
                paths::arch(),
                paths::vm_type()
            ));
            streams::watch_events(handle.clone());
            // A build started (the VM helper marks it): a file stat every
            // 300 ms, so the Builds page shows it at once.
            {
                let handle = handle.clone();
                std::thread::spawn(move || {
                    use tauri::Emitter;
                    let file = vmrun::build_activity_file();
                    let stamp = || std::fs::metadata(&file).and_then(|m| m.modified()).ok();
                    let mut last = stamp();
                    loop {
                        std::thread::sleep(std::time::Duration::from_millis(300));
                        let now = stamp();
                        if now != last {
                            last = now;
                            let _ = handle.emit("build-activity", ());
                        }
                    }
                });
            }
            if Settings::load().start_on_launch && vm::is_created() {
                tauri::async_runtime::spawn(async move {
                    let _ = vm::start(handle).await;
                });
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_status, runtime_start, runtime_stop, runtime_restart, runtime_reset, runtime_metrics, runtime_disk, runtime_trim, image_logo, domains_status, domains_enable, domains_disable, domains_free_port, import_inventory, import_run, import_open_desktop, uninstall_run, app_quit,
            setup_check, setup_install, settings_get, settings_save,
            docker_request, stream_start, stream_stop,
            cli_info, context_use, build_history, build_logs_follow, build_logs_stop, build_inspect, build_remove, build_meta,
            compose_run, compose_add, compose_forget, compose_env_read, compose_env_write,
            image_build, image_push, stack_deploy, stack_rm,
            pty_open, pty_write, pty_resize, pty_close, open_terminal_app, app_logs,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Reckod");
}
