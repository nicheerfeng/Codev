//! Standalone agent host. Shares all lifecycle, protocol and storage code with desktop.
#![cfg_attr(not(debug_assertions), windows_subsystem = "console")]
fn main() {
    codev_host::agent_host::maybe_run_cli(false);
    serve()
}

#[tokio::main]
async fn serve() {
    if let Err(error) = codev_host::agent_host::server::run_standalone().await {
        eprintln!("Codev Agent Host: {error}");
        std::process::exit(1);
    }
}
