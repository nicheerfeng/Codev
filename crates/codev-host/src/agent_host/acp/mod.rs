//! ACP lifecycle and message normalization. No model-provider injection into Pi.

mod antigravity;
mod codex;
mod config;
mod fork;
mod frames;
mod fs_tools;
pub(super) mod mcp;
mod protocol;
mod session;
#[cfg(test)]
mod tests;

pub(super) use antigravity::refresh_view_provider_scope;
#[cfg(test)]
pub(super) use antigravity::{build_antigravity_fork_meta, parse_antigravity_step_message_id};
pub(super) use codex::find_codex_rollout_path;
#[cfg(test)]
pub(super) use codex::{build_codex_fork_meta, latest_completed_codex_assistant_entry};
#[cfg(test)]
pub(super) use protocol::apply_session_for_test;
pub(super) use protocol::{format_acp_error, merge_acp_prompt_usage};
