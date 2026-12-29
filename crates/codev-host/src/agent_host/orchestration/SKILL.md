---
name: codev-agent
description: Delegate, fork, inspect, message, rename, stop, and archive subagents hosted by Codev across Pi Rust, Pi, Codex, Antigravity, or custom ACP harnesses.
---

# Codev Subagent Orchestration (`codev agent`)

**Host permissions are user-controlled.** Never change Codev permissions yourself, including through the UI, database, configuration files, or APIs. If access is denied, stop the affected operation, explain the permission needed, and ask the user to enable it in Settings. Do not bypass the denial or retry until the user grants access.

Codev provides a **single host-authoritative orchestration control plane** (`codev-host`) shared by all installed harnesses (`pi-rust`, `pi`, `acp:codex`, `acp:antigravity`, and custom ACP harnesses). Every subagent is a real Codev session persisted in `codev-db` with live WebSocket projection to desktop and mobile UI.

## Invocation & Shell Rules

- Always use the executable path provided inside the `<codev-agent>` block with the `agent` subcommand.
- On **Windows PowerShell**, prefix a quoted executable path with `&`:
  `& "C:/path/to/codev.exe" agent list`
- On **bash / Git Bash / sh**, quote the path directly:
  `"C:/path/to/codev.exe" agent list`
- Never inspect, print, or exfiltrate `CODEV_SESSION_PORT` or `CODEV_SESSION_ACCESS`.
- When prompts or messages contain newlines, quotes, markdown fences, or non-ASCII text, prefer **`--stdin-json`** (JSON object on stdin, max 1 MiB).

## Recommended Async Workflow (Important)

1. **Discover models/profiles first** (especially before spawning `pi-rust` subagents):
   `agent models` or `agent models --harness pi-rust`
2. **Spawn subagents in parallel** — `agent spawn` returns immediately with `state: "working"` and a `sessionId` / `runSeq`.
3. **End your current turn immediately after spawning** instead of chaining `agent wait`. Finished children land in your mailbox as `kind="subagent_result"` messages (body carries `<codev-subagent-result sessionId="..." name="..." runSeq="..." outcome="...">`), and Codev queues a single coalesced `<codev-mail-wake>` pointer per turn even when several children finish together. Run `agent mail inbox` to read them; deduplicate by sessionId and runSeq.
4. **Follow up** with `agent send <name_or_id> --message "..."` (increments `runSeq`; auto-resumes if the idle subagent OS process was reclaimed).
5. **Finish cleanly**: explicitly `agent archive <name_or_id>` finished children you no longer need. Archiving is **true archive** — it moves the session to the global Archived drawer and frees its quota slot.

## Complete Command Reference

### `agent models [--harness <id>]`
Returns `currentSession` (`sessionId`, `harnessId`, `model`, `thinking`), sanitized installed `harnesses` (each with its own `models` list across Pi Rust, Pi, Codex, Antigravity, and ACP runtimes — zero API keys or `baseUrl` exposed), top-level Pi `models` (empty when filtering a non-Pi harness), and workspace `.agents/subagents/*.yaml` role `profiles`. Check `supportsFork` before `--fork` and `supportsMaxCost` before `--max-cost`.

### `agent spawn`
```text
agent spawn --name <short> [--profile <yaml_name>] [--role <role>]
            [--harness <id>] [--model <provider/model_or_id>] [--thinking <level>]
            [--fork [--entry-id <id>]]
            [--max-cost <usd>] [--request-id <id>] --prompt <text>
```
- `--name`: required short identifier (`[a-zA-Z0-9_-]{1,64}`), unique among active (non-archived) children of the same parent.
- `--fork` (alias `-fork`): fork the current parent session's conversation history up to the latest completed assistant reply (or `--entry-id <id>`) into the new subagent before sending `--prompt`. Requires the same harness as the parent, a live-fork capable harness (`supportsFork: true` in `agent models`, i.e., `pi-rust`, `pi`, `acp:codex`), and at least one completed turn. Inherits parent model/thinking unless explicitly overridden.
- `--entry-id <id>` (alias `--fork-entry`): optional historical entry anchor when used with `--fork` (rejected without `--fork`).
- `--model`: accepts `provider/model` or model id from `agent models`.
- `--thinking`: e.g. `low`, `medium`, `high` (when supported by target harness/model).
- `--max-cost`: finite positive USD cap passed to harnesses supporting cost limits (`pi-rust`).
- `--request-id`: idempotency key so retries never spawn duplicate children.
- `--stdin-json`: pass `{ "name", "profile", "role", "harness", "model", "thinking", "fork", "entryId", "maxCostUsd", "requestId", "prompt" }` on stdin.
- Permissions: a subagent has the same tool permissions as a normal session of the same harness. To restrict file writes, adjust that harness's permissions in Agent settings; there is no spawn-time access flag (`--access` is rejected).
- Enforces `max_concurrent` (global busy subagents), `max_per_parent` (active spawned children per direct parent; excludes archived, adopted, and promoted threads), and `max_depth` (total tree levels including root session; default `2` = single subagent layer, configurable `1..=5` in Settings).

### `agent list [--include-archived]`
Lists direct children of the current session with `sessionId`, `name`, `role`, `harnessId`, `model`, `runSeq`, `completedSeq`, `deliveredSeq`, `state`, `lastOutcome`, `archived`, `promoted`, and `updatedAt`.

### `agent read <name_or_id> [--run-seq <n>] [--cursor <n>] [--limit <n>]`
Reads user/assistant messages from a direct child incrementally (`limit` 1–100, default 20). Returns `cursor`, `nextCursor`, and `total`. `--run-seq` filters tagged runs before pagination; omit it for older untagged transcripts.

### `agent wait <name_or_id>... [--run-seq <n>] [--timeout <ms>]`
**Optional short synchronous wait** (default timeout `30000ms`, range `500..=300000ms`).
- Blocks the current turn until **all** targets settle, which queues user follow-up messages as pending.
- Returns immediately if targets already reached `completedSeq >= runSeq`.
- Cancelling `wait` does **not** kill still-running subagents.
- **Avoid nested `wait` across multiple levels** (`parent wait child wait grandchild`) when `max_depth > 2`, because it can occupy all `max_concurrent` worker slots until timeout.

### `agent send <name_or_id> [--mode followup|steer] [--model <provider/model_or_id>] [--thinking <level>] [--request-id <id>] --message <text>`
Starts a new run on an idle child after its previous receipt is acknowledged. Passing `--model` or `--thinking` switches the child's model/thinking in place before reconnecting (only in default `followup` mode; rejected with `--mode steer`). Live `steer` updates the current run without allocating a new sequence. Auto-resumes reclaimed idle processes. Also supports `--stdin-json` with `{ "target", "mode", "model", "thinking", "requestId", "message" }`.

### `agent rename <name_or_id> --name <new_name> [--role <role>]`
Renames a direct child (also accepts positional `agent rename <old> <new>` and `--stdin-json`). Pass `--role ""` to clear the role badge. Preserves `sessionId`, lineage, and full history.

### `agent stop [--tree] <name_or_id_or_trace>`
Cancels the child's current turn and clears its pending queue, marking `lastOutcome = cancelled` without deleting history. Pass `--tree` to cascade-cancel every descendant sharing the same `traceId`.

### `agent mail` (Reliable Inter-Session Mailbox)
Stored in `codev-db` (`agent_messages`) with idempotency conflict detection (`IDEMPOTENCY_CONFLICT`), blocking cycle detection (`WAIT_CYCLE_DETECTED`), crash recovery (`delivering` → `unknown`), and atomic `ask/reply`/timeout CAS resolution.
- `agent mail send <to> [--wake] [--hop <n>] [--request-id <id>] --message <text>`
  Sends a message to another session in the same workspace (or cross-workspace when enabled in Advanced Options). Defaults to `wake = false` (lights unread badge only); pass `--wake` to queue a wakeup turn (capped at `hop_count = 5`).
- `agent mail ask <to> [--timeout <ms>] [--request-id <id>] --message <text>`
  Sends a question, wakes the recipient, and yields the caller's worker slot while waiting (`default 30s`, `500..=300000ms`). Rejects cycles with `WAIT_CYCLE_DETECTED`.
- `agent mail reply <msg_id> --message <text>`
  Replies to an `ask` addressed directly to the current session (never proxies permission approvals). Late replies return `ASK_ALREADY_TIMED_OUT`.
- `agent mail inbox [--unread] [--limit <n>]`
  Reads and marks inbox messages as read (clears the UI unread badge). Subagent receipts (`kind="subagent_result"`) and `<codev-mail-wake>` pointer wakeups are read here.

### `agent archive <name_or_id> [--unarchive]`
Explicitly archives or restores a direct child in the **global Archived drawer**. Archived children no longer count toward `max_per_parent` quota and never vanish silently. Note: Codev never auto-deletes subagent records.

## Workspace Role Presets (`.agents/subagents/*.yaml`)

Optional, secret-free, git-friendly YAML templates (zero config is also supported):

```yaml
name: reviewer
role: code-reviewer
harness: pi-rust
model: pharma-ds/deepseek-flash
thinking: high
instructions: |
  Focus on architecture boundaries and regression risks. Report concrete file paths and line numbers.
```

## Troubleshooting

- **Reached `max_per_parent` quota**: Check `agent list` and archive finished spawned children (`agent archive <name>`), or reuse an existing child via `agent send`. Archived, adopted, and promoted threads do **not** occupy quota.
- **Reached `max_depth` limit**: Default is `2` (root + single subagent layer). If multi-level delegation is intentionally required, ask the user to raise **Max recursion depth** (`1–5`) in **Settings → Infinite Evolution → Subagent Orchestration**.
- **Model self-report mismatch**: Subagents cannot reliably introspect their own model/thinking level from prompts; trust the `model` / `thinking` values reported by `agent spawn` / `agent list` or native JSONL metadata.
- **`agent spawn --fork` rejected**: Check `supportsFork` in `agent models` (live fork requires `pi-rust`, `pi`, or `acp:codex` and the same harness as the parent), and wait until at least one assistant reply has completed before forking. Otherwise omit `--fork` to spawn a fresh child.
- **No `sleep` polling**: Never run `sleep` loops to poll subagent progress.
- **Cross-skill boundaries**: Use `codev session` to browse/search/organize workspace thread history (when enabled), and `codev browser` for interactive browser pages.
