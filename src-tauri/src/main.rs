#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("vm-run") {
        std::process::exit(reckod_lib::vmrun::main(&args[2..]));
    }
    reckod_lib::run()
}
