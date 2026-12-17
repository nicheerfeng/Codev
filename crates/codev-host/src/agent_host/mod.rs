//! Shared Rust agent host: desktop and remote clients use the same service.
mod acp;
mod adapter;
mod admin_commands;
mod antigravity_history;
mod asset_inventory;
mod auth;
mod bridge;
mod codex_discovery;
mod commands;
pub mod contracts;
mod coordinator;
mod driver;
pub mod error;
mod fs_pty_commands;
mod history;
mod metadata;
mod native_history;
mod native_pi;
mod pi_compaction;
mod pi_models;
mod pi_rust;
mod pi_rust_install;
mod pi_settings;
mod prompt_delivery;
pub mod protocol;
mod providers;
mod registry;
mod runtime_updates;
mod semver;
mod tailscale;
#[cfg(test)]
mod tests;
mod usage;
mod vcs_commands;
pub mod server;

pub use coordinator::Host;
