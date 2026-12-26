//! Single-source TypeScript contract definitions and sync check for `codev-host`.

use super::{
    error::{HostErrorCode, HostErrorPayload},
    protocol::{
        Capabilities, HarnessDescriptor, Message, OrchestrationSettings, PendingRequest,
        RunOutcome, SessionPreferences, SubagentMeta, Workspace,
    },
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use ts_rs::{Config, TS};

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HarnessRuntimeComponent {
    pub id: String,
    pub label: String,
    pub installed: bool,
    pub current_version: Option<String>,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub updatable: bool,
    pub source: Option<String>,
    pub source_label: Option<String>,
    pub path: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct HarnessRuntimeStatus {
    pub harness_id: String,
    pub checked_remote: bool,
    pub updating: bool,
    pub update_available: bool,
    pub can_update: bool,
    pub summary: String,
    pub components: Vec<HarnessRuntimeComponent>,
    pub check_error: Option<String>,
}

pub const HOST_OPS: &[(&str, &str)] = &[
    // Host & snapshot
    ("clientHello", "client.hello"),
    ("hostSnapshot", "host.snapshot"),
    ("hostResync", "host.resync"),
    ("hostPolicyGet", "host.policy.get"),
    ("hostPolicySet", "host.policy.set"),
    ("hostProjectHarnessesGet", "host.project_harnesses.get"),
    ("hostProjectHarnessesSet", "host.project_harnesses.set"),
    ("hostQuickHarnessesGet", "host.quick_harnesses.get"),
    ("hostQuickHarnessesSet", "host.quick_harnesses.set"),
    ("hostRemoteStatus", "host.remote.status"),
    ("hostRemoteEnable", "host.remote.enable"),
    ("hostRemoteDisable", "host.remote.disable"),
    ("hostRemoteReset", "host.remote.reset"),
    ("hostRemoteConfigSet", "host.remote.config.set"),
    ("hostRemoteDisconnectAll", "host.remote.disconnect_all"),
    ("hostNotepadLoad", "host.notepad.load"),
    ("hostNotepadSave", "host.notepad.save"),
    ("hostOrgGet", "host.org.get"),
    ("hostOrgSet", "host.org.set"),
    ("hostPairStart", "host.pair.start"),
    ("hostDevices", "host.devices"),
    ("hostDeviceTokenCreate", "host.device.token.create"),
    ("hostDeviceWrite", "host.device.write"),
    ("hostDeviceApprove", "host.device.approve"),
    ("hostDeviceDeny", "host.device.deny"),
    ("hostDeviceRevoke", "host.device.revoke"),
    ("runtimeSubscribe", "runtime.subscribe"),
    ("runtimeUnsubscribe", "runtime.unsubscribe"),
    // Workspaces
    ("workspaceList", "workspace.list"),
    ("workspaceAdd", "workspace.add"),
    ("workspaceRemove", "workspace.remove"),
    ("workspaceSkills", "workspace.skills"),
    ("workspaceSessionsRefresh", "workspace.sessions.refresh"),
    // Harnesses & Pi settings
    ("harnessList", "harness.list"),
    ("harnessDiagnose", "harness.diagnose"),
    ("harnessRuntimeStatus", "harness.runtime.status"),
    ("harnessRuntimeUpdate", "harness.runtime.update"),
    ("harnessSave", "harness.save"),
    ("harnessDelete", "harness.delete"),
    ("harnessReset", "harness.reset"),
    ("harnessDocsRead", "harness.docs.read"),
    ("harnessDocsSave", "harness.docs.save"),
    ("harnessAssetsList", "harness.assets.list"),
    ("harnessProvidersList", "harness.providers.list"),
    ("harnessProvidersSave", "harness.providers.save"),
    (
        "harnessProvidersNativeSave",
        "harness.providers.native.save",
    ),
    ("harnessProvidersImport", "harness.providers.import"),
    ("harnessProvidersDuplicate", "harness.providers.duplicate"),
    ("harnessProvidersDiscover", "harness.providers.discover"),
    ("harnessProvidersRemove", "harness.providers.remove"),
    ("harnessProvidersActivate", "harness.providers.activate"),
    ("harnessProvidersReconnect", "harness.providers.reconnect"),
    ("piRustStatus", "harness.pi_rust.status"),
    ("piRustInstall", "harness.pi_rust.install"),
    ("piRustUninstall", "harness.pi_rust.uninstall"),
    ("piVersion", "pi.version"),
    ("piModelsRead", "pi.models.read"),
    ("piModelsSave", "pi.models.save"),
    ("piModelsTest", "pi.models.test"),
    ("piAssetsList", "pi.assets.list"),
    ("piPluginsInstall", "pi.plugins.install"),
    // Usage
    ("usageSync", "usage.sync"),
    ("usageQuery", "usage.query"),
    // Sessions
    ("sessionList", "session.list"),
    ("sessionCreate", "session.create"),
    ("sessionOpen", "session.open"),
    ("sessionHistory", "session.history"),
    ("sessionConnect", "session.connect"),
    ("sessionPrompt", "session.prompt"),
    ("sessionCancel", "session.cancel"),
    ("sessionClose", "session.close"),
    ("sessionDelete", "session.delete"),
    ("sessionRename", "session.rename"),
    ("sessionArchive", "session.archive"),
    ("sessionPin", "session.pin"),
    ("sessionDiscardEmpty", "session.discard_empty"),
    ("sessionErrorClear", "session.error.clear"),
    ("sessionFileRead", "session.file.read"),
    ("sessionImageRead", "session.image.read"),
    ("sessionModel", "session.model"),
    ("sessionModelsRefresh", "session.models.refresh"),
    ("sessionThinking", "session.thinking"),
    ("sessionConfig", "session.config"),
    ("sessionCompact", "session.compact"),
    ("sessionCommands", "session.commands"),
    ("sessionFork", "session.fork"),
    ("sessionExportHtml", "session.export_html"),
    ("sessionQueueTake", "session.queue.take"),
    ("sessionQueueFlush", "session.queue.flush"),
    ("sessionQueueClear", "session.queue.clear"),
    ("sessionQueueRemove", "session.queue.remove"),
    ("sessionQueueUpdate", "session.queue.update"),
    ("sessionQueueMove", "session.queue.move"),
    ("sessionQueueSteer", "session.queue.steer"),
    ("permissionRespond", "permission.respond"),
    ("extensionRespond", "extension.respond"),
    // VCS
    ("vcsSnapshot", "vcs.snapshot"),
    ("vcsBranches", "vcs.branches"),
    ("vcsLog", "vcs.log"),
    ("vcsCommitDetail", "vcs.commit.detail"),
    ("vcsCommitDiff", "vcs.commit.diff"),
    ("vcsStashList", "vcs.stash.list"),
    ("vcsWorktreeList", "vcs.worktree.list"),
    ("vcsDiff", "vcs.diff"),
    ("vcsTurnDiff", "vcs.turn.diff"),
    ("vcsConflictVersions", "vcs.conflict.versions"),
    ("vcsInit", "vcs.init"),
    ("vcsStage", "vcs.stage"),
    ("vcsStageAll", "vcs.stage_all"),
    ("vcsHunk", "vcs.hunk"),
    ("vcsDiscard", "vcs.discard"),
    ("vcsCommit", "vcs.commit"),
    ("vcsAiCommit", "vcs.ai_commit"),
    ("vcsRuleCommit", "vcs.rule_commit"),
    ("vcsCheckout", "vcs.checkout"),
    ("vcsBranchCreate", "vcs.branch.create"),
    ("vcsBranchDelete", "vcs.branch.delete"),
    ("vcsMerge", "vcs.merge"),
    ("vcsRebase", "vcs.rebase"),
    ("vcsCherryPick", "vcs.cherry_pick"),
    ("vcsRevert", "vcs.revert"),
    ("vcsOpContinue", "vcs.op.continue"),
    ("vcsOpAbort", "vcs.op.abort"),
    ("vcsConflictResolve", "vcs.conflict.resolve"),
    ("vcsStashPush", "vcs.stash.push"),
    ("vcsStashApply", "vcs.stash.apply"),
    ("vcsStashDrop", "vcs.stash.drop"),
    ("vcsWorktreeAdd", "vcs.worktree.add"),
    ("vcsWorktreeRemove", "vcs.worktree.remove"),
    ("vcsWorktreeSession", "vcs.worktree.session"),
    ("vcsFetch", "vcs.fetch"),
    ("vcsPull", "vcs.pull"),
    ("vcsPush", "vcs.push"),
    ("vcsDoctorCheck", "vcs.doctor.check"),
    ("vcsDoctorFix", "vcs.doctor.fix"),
    // Forge
    ("forgeAuthStatus", "forge.auth.status"),
    ("forgeRepos", "forge.repos"),
    ("forgeInbox", "forge.inbox"),
    ("forgeSync", "forge.sync"),
    ("forgeComments", "forge.comments"),
    ("forgeImage", "forge.image"),
    ("forgePrChecks", "forge.pr.checks"),
    ("forgePrFiles", "forge.pr.files"),
    ("forgeCommentCreate", "forge.comment.create"),
    ("forgeCommentUpdate", "forge.comment.update"),
    ("forgeIssueGet", "forge.issue.get"),
    ("forgeIssueCreate", "forge.issue.create"),
    ("forgeIssueUpdate", "forge.issue.update"),
    ("forgeIssueState", "forge.issue.state"),
    ("forgePrMerge", "forge.pr.merge"),
    ("forgeNotificationRead", "forge.notification.read"),
    ("forgePatSet", "forge.pat.set"),
    ("forgeImageRepoSet", "forge.image_repo.set"),
    ("forgeImageUpload", "forge.image.upload"),
    // Filesystem (Control Plane)
    ("fsRoots", "fs.roots"),
    ("fsBrowseDir", "fs.browseDir"),
    ("fsReadDir", "fs.readDir"),
    ("fsStat", "fs.stat"),
    ("fsReadText", "fs.readText"),
    ("fsWriteText", "fs.writeText"),
    ("fsCreateFile", "fs.createFile"),
    ("fsCreateDir", "fs.createDir"),
    ("fsRename", "fs.rename"),
    ("fsDelete", "fs.delete"),
    ("fsSearch", "fs.search"),
    ("fsSearchCancel", "fs.search.cancel"),
    ("fsGrep", "fs.grep"),
    ("fsWatchAdd", "fs.watch.add"),
    ("fsWatchRemove", "fs.watch.remove"),
    // PTY (Control Plane)
    ("ptyList", "pty.list"),
    ("ptyOpen", "pty.open"),
    ("ptyClose", "pty.close"),
    // Orchestration (Control Plane)
    ("hostOrchestrationGet", "host.orchestration.get"),
    ("hostOrchestrationSet", "host.orchestration.set"),
    ("hostBuiltinSkillsList", "host.builtin_skills.list"),
    ("sessionPromote", "session.promote"),
    // Bot Steward Control Plane
    ("botSnapshot", "bot.snapshot"),
    ("botConfigSet", "bot.config.set"),
    ("botActorConfigSet", "bot.actor.config.set"),
    ("botBind", "bot.bind"),
    ("botUnbind", "bot.unbind"),
    ("botRename", "bot.rename"),
    ("botAvatarSet", "bot.avatar.set"),
    ("botRotate", "bot.rotate"),
    ("botHandoff", "bot.handoff"),
    ("botFilesEnsure", "bot.files.ensure"),
    ("botFanout", "bot.fanout"),
    ("botBoardPost", "bot.board.post"),
    ("botBoardFlag", "bot.board.flag"),
    ("botBoardGovern", "bot.board.govern"),
    ("botInboxPost", "bot.inbox.post"),
    ("botInboxAnswer", "bot.inbox.answer"),
    ("botInboxDismiss", "bot.inbox.dismiss"),
    ("botDigest", "bot.digest"),
    ("botDocSnapshotList", "bot.doc_snapshot.list"),
    ("botDocSnapshotCapture", "bot.doc_snapshot.capture"),
    ("botDocSnapshotRestore", "bot.doc_snapshot.restore"),
    ("botMemorySearch", "bot.memory.search"),
    ("botPacketList", "bot.packet.list"),
    // Built-in Cron Control Plane
    ("cronSnapshot", "cron.snapshot"),
    ("cronSettingsSet", "cron.settings.set"),
    ("cronPause", "cron.pause"),
    ("cronResume", "cron.resume"),
    ("cronRun", "cron.run"),
    ("cronUpdate", "cron.update"),
    ("cronDelete", "cron.delete"),
    // Cross-Device Attention & Unread Control Plane
    ("sessionMarkRead", "session.mark_read"),
    ("hostAttentionPrefsGet", "host.attention_prefs.get"),
    ("hostAttentionPrefsSet", "host.attention_prefs.set"),
];

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize, TS)]
#[serde(rename_all = "camelCase", default)]
#[ts(rename_all = "camelCase")]
pub struct AttentionPrefs {
    /// `"all"` | `"needs"` | `"off"`
    pub level: String,
    pub digest_minutes: u32,
}

impl Default for AttentionPrefs {
    fn default() -> Self {
        Self {
            level: "all".into(),
            digest_minutes: 0,
        }
    }
}

fn export_decl<T: TS>(cfg: &Config) -> String {
    let raw = T::decl(cfg).replace("\r\n", "\n");
    let trimmed = raw.trim();
    if trimmed.starts_with("export ") {
        trimmed.to_string()
    } else {
        format!("export {trimmed}")
    }
}

pub fn render_ts_contracts() -> String {
    let cfg = Config::default();
    let mut out = String::new();
    out.push_str(
        "// @generated by `cargo run -p codev-host --bin export-contracts` via `ts-rs`.\n",
    );
    out.push_str(
        "// Do not edit manually; run `pnpm contracts:gen` after changing Rust contracts.\n\n",
    );
    for decl in [
        export_decl::<codev_db::notepad::NoteItemRecord>(&cfg),
        export_decl::<codev_db::notepad::NoteProjectRecord>(&cfg),
        export_decl::<codev_db::notepad::NotepadSnapshot>(&cfg),
        export_decl::<codev_db::notepad::NotepadChanged>(&cfg),
        export_decl::<crate::fs::SearchHit>(&cfg),
        export_decl::<crate::fs::GrepMatch>(&cfg),
        export_decl::<crate::fs::text_rows::TextLinePreview>(&cfg),
        export_decl::<crate::fs::text_rows::TextLinePreviewWindow>(&cfg),
        export_decl::<crate::pty::PtyOrigin>(&cfg),
        export_decl::<crate::pty::PtySessionInfo>(&cfg),
        export_decl::<HostErrorCode>(&cfg),
        export_decl::<HostErrorPayload>(&cfg),
        export_decl::<AttentionPrefs>(&cfg),
        export_decl::<Capabilities>(&cfg),
        export_decl::<Workspace>(&cfg),
        export_decl::<SessionPreferences>(&cfg),
        export_decl::<RunOutcome>(&cfg),
        export_decl::<SubagentMeta>(&cfg),
        export_decl::<OrchestrationSettings>(&cfg),
        export_decl::<super::builtin_skill::BuiltinSkillInfo>(&cfg),
        export_decl::<codev_db::schedules::SchedulePolicy>(&cfg),
        export_decl::<codev_db::schedules::ScheduleRunEntry>(&cfg),
        export_decl::<codev_db::schedules::ScheduleRow>(&cfg),
        export_decl::<super::cron::CronSettings>(&cfg),
        export_decl::<super::browser::TabOwner>(&cfg),
        export_decl::<super::browser::BrowserTab>(&cfg),
        export_decl::<super::browser::BrowserSource>(&cfg),
        export_decl::<super::browser::BrowserStep>(&cfg),
        export_decl::<super::browser::BrowserTask>(&cfg),
        export_decl::<super::browser::BrowserGrant>(&cfg),
        export_decl::<super::browser::BrowserOpen>(&cfg),
        export_decl::<super::browser::BrowserControl>(&cfg),
        export_decl::<super::session_refs::SessionReference>(&cfg),
        export_decl::<HarnessRuntimeComponent>(&cfg),
        export_decl::<HarnessRuntimeStatus>(&cfg),
        export_decl::<HarnessDescriptor>(&cfg),
        export_decl::<Message>(&cfg),
        export_decl::<PendingRequest>(&cfg),
        export_decl::<codev_db::bot::BotActorConfig>(&cfg),
        export_decl::<codev_db::bot::BotActorRow>(&cfg),
        export_decl::<codev_db::bot::BlackboardRow>(&cfg),
        export_decl::<codev_db::inbox::FreedomInboxRow>(&cfg),
        export_decl::<codev_db::bot_knowledge::BotDocSnapshotRow>(&cfg),
        export_decl::<codev_db::bot_knowledge::BotDocSearchHit>(&cfg),
        export_decl::<codev_db::bot_knowledge::BotHarvestPacketRow>(&cfg),
        export_decl::<super::bot::snapshots::SnapshotCaptureResult>(&cfg),
        export_decl::<crate::vcs::VcsCounts>(&cfg),
        export_decl::<crate::vcs::VcsEntry>(&cfg),
        export_decl::<crate::vcs::VcsRemoteInfo>(&cfg),
        export_decl::<crate::vcs::VcsSnapshot>(&cfg),
        export_decl::<crate::vcs::VcsBranch>(&cfg),
        export_decl::<crate::vcs::VcsWorktree>(&cfg),
        export_decl::<crate::vcs::VcsRefBadge>(&cfg),
        export_decl::<crate::vcs::VcsCommit>(&cfg),
        export_decl::<crate::vcs::VcsCommitFile>(&cfg),
        export_decl::<crate::vcs::VcsCommitDetail>(&cfg),
        export_decl::<crate::vcs::VcsStashEntry>(&cfg),
        export_decl::<crate::vcs::VcsDiffPayload>(&cfg),
        export_decl::<crate::vcs::VcsConflictVersions>(&cfg),
        export_decl::<crate::vcs::VcsDoctorIssue>(&cfg),
        export_decl::<crate::vcs::VcsDoctorReport>(&cfg),
        export_decl::<crate::vcs::VcsTurnFileSummary>(&cfg),
        export_decl::<crate::vcs::VcsTurnDiffSummary>(&cfg),
        export_decl::<crate::forge::ForgeRepoRef>(&cfg),
        export_decl::<crate::forge::ForgeRepoOption>(&cfg),
        export_decl::<crate::forge::ForgeAuthStatus>(&cfg),
        export_decl::<crate::forge::ForgeUploadedImage>(&cfg),
        export_decl::<crate::forge::ForgeLabel>(&cfg),
        export_decl::<crate::forge::ForgeNotification>(&cfg),
        export_decl::<crate::forge::ForgeIssue>(&cfg),
        export_decl::<crate::forge::ForgeComment>(&cfg),
        export_decl::<crate::forge::ForgeCheckRun>(&cfg),
        export_decl::<crate::forge::ForgePullRequest>(&cfg),
        export_decl::<crate::forge::ForgePrFile>(&cfg),
        export_decl::<crate::forge::ForgeInboxSnapshot>(&cfg),
    ] {
        out.push_str(&decl);
        out.push_str("\n\n");
    }
    out.push_str("export const HOST_OPS = {\n");
    for (key, value) in HOST_OPS {
        out.push_str(&format!("  {key}: \"{value}\",\n"));
    }
    out.push_str("} as const;\n\n");
    out.push_str("export type HostOperation = (typeof HOST_OPS)[keyof typeof HOST_OPS];\n");
    out
}

pub fn ts_contracts_output_path() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../src/shared/host-rpc/generated/contracts.ts")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn host_ops_keys_and_values_are_unique() {
        let mut keys = HashSet::new();
        let mut ops = HashSet::new();
        for (key, op) in HOST_OPS {
            assert!(keys.insert(*key), "duplicate HOST_OPS key: {key}");
            assert!(ops.insert(*op), "duplicate HOST_OPS operation: {op}");
        }
    }

    #[test]
    fn ts_contracts_file_is_in_sync() {
        let path = ts_contracts_output_path();
        let actual = std::fs::read_to_string(&path)
            .unwrap_or_else(|err| panic!("missing generated contracts {}: {err}", path.display()))
            .replace("\r\n", "\n");
        let expected = render_ts_contracts();
        assert_eq!(
            actual, expected,
            "generated TS contracts are out of date; run `pnpm contracts:gen`"
        );
    }
}
