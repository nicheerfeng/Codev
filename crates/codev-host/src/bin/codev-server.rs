//! Standalone agent host. Shares all lifecycle, protocol and storage code with desktop.
#![cfg_attr(not(debug_assertions), windows_subsystem = "console")]
fn main() {
    codev_host::agent_host::run_session_cli();
    codev_host::agent_host::run_agent_cli();
    codev_host::agent_host::run_bot_cli();
    codev_host::agent_host::run_cron_cli();
    serve()
}

#[tokio::main]
async fn serve() {
    if let Err(error) = codev_host::agent_host::server::run_standalone().await {
        eprintln!("Codev Agent Host: {error}");
        std::process::exit(1);
    }
}
