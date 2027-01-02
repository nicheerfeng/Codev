//! Single-source TypeScript contract definitions and sync check for `codev-host`.

use super::{
    error::{HostErrorCode, HostErrorPayload},
    protocol::{
        Capabilities, HarnessDescriptor, Message, OrchestrationSettings, PendingRequest,
        RunOutcome, SessionPreferences, SubagentMeta, TmpForkMeta, Workspace,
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

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct HostOpSpec {
    pub key: &'static str,
    pub op: &'static str,
    pub read_only: bool,
}

const fn ro(key: &'static str, op: &'static str) -> HostOpSpec {
    HostOpSpec {
        key,
        op,
        read_only: true,
    }
}

const fn rw(key: &'static str, op: &'static str) -> HostOpSpec {
    HostOpSpec {
        key,
        op,
        read_only: false,
    }
}

pub const HOST_OPS: &[HostOpSpec] = &[
    // Host & snapshot
    ro("clientHello", "client.hello"),
    ro("hostSnapshot", "host.snapshot"),
    ro("hostResync", "host.resync"),
    ro("hostPolicyGet", "host.policy.get"),
    rw("hostPolicySet", "host.policy.set"),
    ro("hostProjectHarnessesGet", "host.project_harnesses.get"),
    rw("hostProjectHarnessesSet", "host.project_harnesses.set"),
    ro("hostQuickHarnessesGet", "host.quick_harnesses.get"),
    rw("hostQuickHarnessesSet", "host.quick_harnesses.set"),
    ro("hostRemoteStatus", "host.remote.status"),
    rw("hostRemoteEnable", "host.remote.enable"),
    rw("hostRemoteDisable", "host.remote.disable"),
    rw("hostRemoteReset", "host.remote.reset"),
    rw("hostRemoteConfigSet", "host.remote.config.set"),
    rw("hostRemoteDisconnectAll", "host.remote.disconnect_all"),
    ro("hostNotepadLoad", "host.notepad.load"),
    rw("hostNotepadSave", "host.notepad.save"),
    ro("hostOrgGet", "host.org.get"),
    rw("hostOrgSet", "host.org.set"),
    rw("hostPairStart", "host.pair.start"),
    ro("hostDevices", "host.devices"),
    rw("hostDeviceTokenCreate", "host.device.token.create"),
    rw("hostDeviceWrite", "host.device.write"),
    rw("hostDeviceApprove", "host.device.approve"),
    rw("hostDeviceDeny", "host.device.deny"),
    rw("hostDeviceRevoke", "host.device.revoke"),
    ro("runtimeSubscribe", "runtime.subscribe"),
    ro("runtimeUnsubscribe", "runtime.unsubscribe"),
    // Workspaces
    ro("workspaceList", "workspace.list"),
    rw("workspaceAdd", "workspace.add"),
    rw("workspaceRemove", "workspace.remove"),
    ro("workspaceSkills", "workspace.skills"),
    rw("workspaceSessionsRefresh", "workspace.sessions.refresh"),
    // Harnesses & Pi settings
    ro("harnessList", "harness.list"),
    ro("harnessDiagnose", "harness.diagnose"),
    ro("harnessRuntimeStatus", "harness.runtime.status"),
    rw("harnessRuntimeUpdate", "harness.runtime.update"),
    rw("harnessSave", "harness.save"),
    rw("harnessDelete", "harness.delete"),
    rw("harnessReset", "harness.reset"),
    ro("harnessDocsRead", "harness.docs.read"),
    rw("harnessDocsSave", "harness.docs.save"),
    ro("harnessAssetsList", "harness.assets.list"),
    ro("harnessProvidersList", "harness.providers.list"),
    rw("harnessProvidersSave", "harness.providers.save"),
    rw(
        "harnessProvidersNativeSave",
        "harness.providers.native.save",
    ),
    rw("harnessProvidersImport", "harness.providers.import"),
    rw("harnessProvidersDuplicate", "harness.providers.duplicate"),
    rw("harnessProvidersDiscover", "harness.providers.discover"),
    rw("harnessProvidersRemove", "harness.providers.remove"),
    rw("harnessProvidersActivate", "harness.providers.activate"),
    rw("harnessProvidersReconnect", "harness.providers.reconnect"),
    ro("harnessProvidersAgyMigrationStatus", "harness.providers.agy.migration.status"),
    rw("harnessProvidersAgyMigrationRun", "harness.providers.agy.migration.run"),
    ro("piRustStatus", "harness.pi_rust.status"),
    rw("piRustInstall", "harness.pi_rust.install"),
    rw("piRustUninstall", "harness.pi_rust.uninstall"),
    ro("piVersion", "pi.version"),
    ro("piModelsRead", "pi.models.read"),
    rw("piModelsSave", "pi.models.save"),
    rw("piModelsTest", "pi.models.test"),
    ro("piAssetsList", "pi.assets.list"),
    rw("piPluginsInstall", "pi.plugins.install"),
    // Usage
    rw("usageSync", "usage.sync"),
    ro("usageQuery", "usage.query"),
    // Sessions
    ro("sessionList", "session.list"),
    rw("sessionCreate", "session.create"),
    ro("sessionOpen", "session.open"),
    ro("sessionHistory", "session.history"),
    rw("sessionConnect", "session.connect"),
    rw("sessionPrompt", "session.prompt"),
    rw("sessionCancel", "session.cancel"),
    rw("sessionClose", "session.close"),
    rw("sessionDelete", "session.delete"),
    rw("sessionRename", "session.rename"),
    rw("sessionArchive", "session.archive"),
    rw("sessionPin", "session.pin"),
    rw("sessionDiscardEmpty", "session.discard_empty"),
    rw("sessionErrorClear", "session.error.clear"),
    ro("sessionFileRead", "session.file.read"),
    ro("sessionImageRead", "session.image.read"),
    rw("sessionModel", "session.model"),
    ro("sessionModelsRefresh", "session.models.refresh"),
    rw("sessionThinking", "session.thinking"),
    rw("sessionConfig", "session.config"),
    rw("sessionCompact", "session.compact"),
    ro("sessionCommands", "session.commands"),
    rw("sessionFork", "session.fork"),
    rw("sessionExportHtml", "session.export_html"),
    rw("sessionQueueTake", "session.queue.take"),
    rw("sessionQueueFlush", "session.queue.flush"),
    rw("sessionQueueClear", "session.queue.clear"),
    rw("sessionQueueRemove", "session.queue.remove"),
    rw("sessionQueueUpdate", "session.queue.update"),
    rw("sessionQueueMove", "session.queue.move"),
    rw("sessionQueueSteer", "session.queue.steer"),
    ro("sessionMailList", "session.mail.list"),
    rw("sessionMailRead", "session.mail.read"),
    rw("permissionRespond", "permission.respond"),
    rw("extensionRespond", "extension.respond"),
    // VCS
    ro("vcsSnapshot", "vcs.snapshot"),
    ro("vcsBranches", "vcs.branches"),
    ro("vcsLog", "vcs.log"),
    ro("vcsCommitDetail", "vcs.commit.detail"),
    ro("vcsCommitDiff", "vcs.commit.diff"),
    ro("vcsStashList", "vcs.stash.list"),
    ro("vcsWorktreeList", "vcs.worktree.list"),
    ro("vcsDiff", "vcs.diff"),
    ro("vcsTurnDiff", "vcs.turn.diff"),
    ro("vcsConflictVersions", "vcs.conflict.versions"),
    rw("vcsInit", "vcs.init"),
    rw("vcsStage", "vcs.stage"),
    rw("vcsStageAll", "vcs.stage_all"),
    rw("vcsHunk", "vcs.hunk"),
    rw("vcsDiscard", "vcs.discard"),
    rw("vcsCommit", "vcs.commit"),
    rw("vcsAiCommit", "vcs.ai_commit"),
    rw("vcsRuleCommit", "vcs.rule_commit"),
    rw("vcsCheckout", "vcs.checkout"),
    rw("vcsBranchCreate", "vcs.branch.create"),
    rw("vcsBranchDelete", "vcs.branch.delete"),
    rw("vcsMerge", "vcs.merge"),
    rw("vcsRebase", "vcs.rebase"),
    rw("vcsCherryPick", "vcs.cherry_pick"),
    rw("vcsRevert", "vcs.revert"),
    rw("vcsOpContinue", "vcs.op.continue"),
    rw("vcsOpAbort", "vcs.op.abort"),
    rw("vcsConflictResolve", "vcs.conflict.resolve"),
    rw("vcsStashPush", "vcs.stash.push"),
    rw("vcsStashApply", "vcs.stash.apply"),
    rw("vcsStashDrop", "vcs.stash.drop"),
    rw("vcsWorktreeAdd", "vcs.worktree.add"),
    rw("vcsWorktreeRemove", "vcs.worktree.remove"),
    rw("vcsWorktreeSession", "vcs.worktree.session"),
    rw("vcsFetch", "vcs.fetch"),
    rw("vcsPull", "vcs.pull"),
    rw("vcsPush", "vcs.push"),
    ro("vcsDoctorCheck", "vcs.doctor.check"),
    rw("vcsDoctorFix", "vcs.doctor.fix"),
    // Forge
    ro("forgeAuthStatus", "forge.auth.status"),
    ro("forgeRepos", "forge.repos"),
    ro("forgeInbox", "forge.inbox"),
    rw("forgeSync", "forge.sync"),
    ro("forgeComments", "forge.comments"),
    ro("forgeImage", "forge.image"),
    ro("forgePrChecks", "forge.pr.checks"),
    ro("forgePrFiles", "forge.pr.files"),
    rw("forgeCommentCreate", "forge.comment.create"),
    rw("forgeCommentUpdate", "forge.comment.update"),
    ro("forgeIssueGet", "forge.issue.get"),
    rw("forgeIssueCreate", "forge.issue.create"),
    rw("forgeIssueUpdate", "forge.issue.update"),
    rw("forgeIssueState", "forge.issue.state"),
    rw("forgePrMerge", "forge.pr.merge"),
    rw("forgeNotificationRead", "forge.notification.read"),
    rw("forgePatSet", "forge.pat.set"),
    rw("forgeImageRepoSet", "forge.image_repo.set"),
    rw("forgeImageUpload", "forge.image.upload"),
    // Filesystem (Control Plane)
    ro("fsRoots", "fs.roots"),
    ro("fsBrowseDir", "fs.browseDir"),
    ro("fsReadDir", "fs.readDir"),
    ro("fsStat", "fs.stat"),
    ro("fsReadText", "fs.readText"),
    rw("fsWriteText", "fs.writeText"),
    rw("fsCreateFile", "fs.createFile"),
    rw("fsCreateDir", "fs.createDir"),
    rw("fsRename", "fs.rename"),
    rw("fsDelete", "fs.delete"),
    ro("fsSearch", "fs.search"),
    ro("fsSearchCancel", "fs.search.cancel"),
    ro("fsGrep", "fs.grep"),
    rw("fsWatchAdd", "fs.watch.add"),
    rw("fsWatchRemove", "fs.watch.remove"),
    // PTY (Control Plane)
    ro("ptyList", "pty.list"),
    rw("ptyOpen", "pty.open"),
    rw("ptyClose", "pty.close"),
    // Orchestration (Control Plane)
    ro("hostOrchestrationGet", "host.orchestration.get"),
    rw("hostOrchestrationSet", "host.orchestration.set"),
    ro("hostBuiltinSkillsList", "host.builtin_skills.list"),
    rw("sessionPromote", "session.promote"),
    // Bot Steward Control Plane
    ro("botSnapshot", "bot.snapshot"),
    rw("botConfigSet", "bot.config.set"),
    rw("botActorConfigSet", "bot.actor.config.set"),
    rw("botBind", "bot.bind"),
    rw("botUnbind", "bot.unbind"),
    rw("botRename", "bot.rename"),
    rw("botAvatarSet", "bot.avatar.set"),
    rw("botRotate", "bot.rotate"),
    rw("botHandoff", "bot.handoff"),
    rw("botFilesEnsure", "bot.files.ensure"),
    rw("botFanout", "bot.fanout"),
    rw("botBoardPost", "bot.board.post"),
    rw("botBoardFlag", "bot.board.flag"),
    rw("botBoardGovern", "bot.board.govern"),
    rw("botInboxPost", "bot.inbox.post"),
    rw("botInboxAnswer", "bot.inbox.answer"),
    rw("botInboxDismiss", "bot.inbox.dismiss"),
    rw("botDigest", "bot.digest"),
    ro("botDocSnapshotList", "bot.doc_snapshot.list"),
    rw("botDocSnapshotCapture", "bot.doc_snapshot.capture"),
    rw("botDocSnapshotRestore", "bot.doc_snapshot.restore"),
    ro("botMemorySearch", "bot.memory.search"),
    ro("botPacketList", "bot.packet.list"),
    // Built-in Cron Control Plane
    ro("cronSnapshot", "cron.snapshot"),
    rw("cronSettingsSet", "cron.settings.set"),
    rw("cronPause", "cron.pause"),
    rw("cronResume", "cron.resume"),
    rw("cronRun", "cron.run"),
    rw("cronUpdate", "cron.update"),
    rw("cronDelete", "cron.delete"),
    // Cross-Device Attention & Unread Control Plane
    rw("sessionMarkRead", "session.mark_read"),
    ro("hostAttentionPrefsGet", "host.attention_prefs.get"),
    rw("hostAttentionPrefsSet", "host.attention_prefs.set"),
];

pub fn is_read_only_operation(operation: &str) -> bool {
    HOST_OPS
        .iter()
        .any(|spec| spec.op == operation && spec.read_only)
}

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
        export_decl::<TmpForkMeta>(&cfg),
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
    for spec in HOST_OPS {
        out.push_str(&format!("  {}: \"{}\",\n", spec.key, spec.op));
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
        for spec in HOST_OPS {
            assert!(keys.insert(spec.key), "duplicate HOST_OPS key: {}", spec.key);
            assert!(ops.insert(spec.op), "duplicate HOST_OPS operation: {}", spec.op);
        }
    }

    #[test]
    fn read_only_classification_matches_single_table() {
        for ro_op in [
            "host.quick_harnesses.get",
            "host.notepad.load",
            "host.org.get",
            "host.orchestration.get",
            "host.builtin_skills.list",
            "host.attention_prefs.get",
            "pi.version",
            "usage.query",
            "session.commands",
            "fs.search",
            "pty.list",
            "bot.snapshot",
            "bot.memory.search",
        ] {
            assert!(is_read_only_operation(ro_op), "expected read-only: {ro_op}");
        }
        for rw_op in [
            "bot.files.ensure",
            "bot.digest",
            "host.notepad.save",
            "host.org.set",
            "session.prompt",
            "session.connect",
            "fs.writeText",
        ] {
            assert!(!is_read_only_operation(rw_op), "expected write op: {rw_op}");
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
