#!/usr/bin/env node
/**
 * Architecture boundary checker for Codev frontend (`src/`).
 * Enforces:
 * 1. `lib/` and `shared/*` cannot depend on `modules/*`, `app/`, `bot/`, `settings/`, or `mobile/`.
 * 2. Cross-module imports into `modules/<name>` or `shared/<name>` must target the barrel (`index.ts`), never deep internal files.
 * 3. Zero circular dependencies across `lib`, `shared/*`, `modules/*`, and `bot`.
 * 4. Raw Tauri `invoke` from `@tauri-apps/api/core` and `invokeIpc(...)` are restricted to `src/shared/ipc/`.
 * 5. Raw `@tauri-apps/api/event` imports are restricted to `src/shared/ipc/`.
 * 6. Raw string/template RPC calls (`.command("...")`, `.request("...")`, `command("...")`) are restricted to `src/shared/host-rpc/`.
 * 7. Non-test `.ts/.tsx` business files must not exceed 800 lines (permanent static-data exemption + temporary Phase 7 allowlist).
 */

import fs from "node:fs";
import path from "node:path";

const srcRoot = path.resolve("src");

const MAX_BUSINESS_FILE_LINES = 800;

// Permanent exemptions (pure static lookup/data tables).
const STATIC_DATA_EXEMPT = new Set([
  "shared/file-icons/fileIcons.ts",
]);

// Temporary ratchet allowlist: files scheduled for decomposition in Phase 7.
const TEMPORARY_OVER_800_ALLOWLIST = new Set([
  "modules/agent/AgentTranscript.tsx",
  "modules/agent/AgentSidebar.tsx",
  "modules/agent/AgentComposer.tsx",
  "modules/tabs/lib/useTabs.ts",
  "modules/forge/ForgeInboxPanel.tsx",
  "modules/terminal/lib/rendererPool.ts",
  "modules/vcs/VcsPanel.tsx",
  "modules/agent/AgentPane.tsx",
  "modules/tabs/TabBar.tsx",
  "modules/terminal/lib/useTerminalSession.ts",
  "modules/reader/parquet/ParquetPreview.tsx",
  "modules/explorer/RootTree.tsx",
  "modules/editor/FilePreviewPane.tsx",
  "modules/agent/toolFormat.ts",
]);

function walk(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function domainOf(filePath) {
  const rel = path.relative(srcRoot, filePath).replace(/\\/g, "/");
  const parts = rel.split("/");
  if ((parts[0] === "modules" || parts[0] === "shared") && parts[1]) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0];
}

function resolveImportTarget(fromFile, spec) {
  if (spec.startsWith("@/")) return path.join(srcRoot, spec.slice(2));
  if (spec.startsWith(".")) return path.resolve(path.dirname(fromFile), spec);
  return null;
}

function isCheckedCycleDomain(d) {
  return d === "lib" || d === "bot" || d.startsWith("shared/") || d.startsWith("modules/");
}

const importRe =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
const dynRe = /import\s*\(\s*["']([^"']+)["']\s*\)/g;

const rawInvokeImportRe =
  /import\s*\{[^}]*\binvoke\b[^}]*\}\s*from\s*["']@tauri-apps\/api\/core["']/m;
const dynCoreImportRe = /import\s*\(\s*["']@tauri-apps\/api\/core["']\s*\)/m;
const rawInvokeIpcRe = /\binvokeIpc\s*(?:<[^>]*>)?\s*\(/m;

const rawEventImportRe = /from\s*["']@tauri-apps\/api\/event["']|import\s*\(\s*["']@tauri-apps\/api\/event["']\s*\)/m;
const rawRpcStringRe = /(?:\.|\b)(?:command|request)\s*(?:<[^>]*>)?\s*\(\s*["'`]/m;

const layeringErrors = [];
const deepImportErrors = [];
const rawInvokeErrors = [];
const rawEventErrors = [];
const rawRpcErrors = [];
const fileSizeErrors = [];
const graph = new Map();

for (const file of walk(srcRoot)) {
  const fromDomain = domainOf(file);
  const relFile = path.relative(srcRoot, file).replace(/\\/g, "/");
  const content = fs.readFileSync(file, "utf8");

  // Rule 4: Raw invoke
  if (
    fromDomain !== "shared/ipc" &&
    (rawInvokeImportRe.test(content) ||
      dynCoreImportRe.test(content) ||
      rawInvokeIpcRe.test(content))
  ) {
    rawInvokeErrors.push(
      `${relFile} (use typed facade in @/shared/ipc instead of raw invoke / invokeIpc)`,
    );
  }

  // Rule 5: Raw @tauri-apps/api/event
  if (fromDomain !== "shared/ipc" && rawEventImportRe.test(content)) {
    rawEventErrors.push(
      `${relFile} (use TAURI_EVENTS / listenTauriEvent / emitTauriEvent from @/shared/ipc)`,
    );
  }

  // Rule 6: Raw RPC string literals
  if (fromDomain !== "shared/host-rpc" && rawRpcStringRe.test(content)) {
    rawRpcErrors.push(
      `${relFile} (use HOST_OPS.* from @/shared/host-rpc instead of raw command/request string)`,
    );
  }

  // Rule 7: 800-line business file-size ratchet
  if (!STATIC_DATA_EXEMPT.has(relFile) && !TEMPORARY_OVER_800_ALLOWLIST.has(relFile)) {
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > MAX_BUSINESS_FILE_LINES) {
      fileSizeErrors.push(`${relFile} (${lineCount} lines > ${MAX_BUSINESS_FILE_LINES})`);
    }
  }

  const specs = [];
  for (const m of content.matchAll(importRe)) specs.push(m[1]);
  for (const m of content.matchAll(dynRe)) specs.push(m[1]);

  for (const spec of specs) {
    const resolved = resolveImportTarget(file, spec);
    if (!resolved) continue;
    const toDomain = domainOf(resolved);
    if (toDomain === fromDomain) continue;

    if (!graph.has(fromDomain)) graph.set(fromDomain, new Set());
    graph.get(fromDomain).add(toDomain);

    // Rule 1: Layering
    if (
      (fromDomain === "lib" || fromDomain.startsWith("shared/")) &&
      (toDomain.startsWith("modules/") ||
        toDomain === "app" ||
        toDomain === "bot" ||
        toDomain === "settings" ||
        toDomain === "mobile")
    ) {
      layeringErrors.push(`${relFile} -> ${spec} (${fromDomain} must not depend on ${toDomain})`);
    }

    // Rule 2: Barrel-only cross-domain imports for modules/* and shared/*
    if (toDomain.startsWith("modules/") || toDomain.startsWith("shared/")) {
      const targetRel = path
        .relative(srcRoot, resolved)
        .replace(/\\/g, "/")
        .replace(/\.(ts|tsx)$/, "");
      const segs = targetRel.split("/");
      const isBarrel =
        segs.length === 2 || (segs.length === 3 && segs[2] === "index");
      if (!isBarrel) {
        deepImportErrors.push(
          `${relFile} -> ${spec} (must import via @/${toDomain} barrel)`,
        );
      }
    }
  }
}

// Rule 3: Cycle detection across lib, bot, shared/*, modules/*
const checkedNodes = [...graph.keys()].filter(isCheckedCycleDomain);
const cycles = [];
const visited = new Set();
const onStack = new Set();
const stack = [];
const seenCycleKeys = new Set();

function dfs(node) {
  visited.add(node);
  onStack.add(node);
  stack.push(node);

  for (const next of graph.get(node) ?? []) {
    if (!isCheckedCycleDomain(next)) continue;
    if (!visited.has(next)) {
      dfs(next);
    } else if (onStack.has(next)) {
      const idx = stack.indexOf(next);
      const cycle = [...stack.slice(idx), next];
      const canonical = [...cycle.slice(0, -1)].sort().join("|");
      if (!seenCycleKeys.has(canonical)) {
        seenCycleKeys.add(canonical);
        cycles.push(cycle.join(" -> "));
      }
    }
  }

  stack.pop();
  onStack.delete(node);
}

for (const node of checkedNodes) {
  if (!visited.has(node)) dfs(node);
}

const groups = [
  ["Layering Violations", layeringErrors],
  ["Deep Import Violations", deepImportErrors],
  ["Circular Dependencies", cycles],
  ["Raw Tauri Invoke Violations", rawInvokeErrors],
  ["Raw Tauri Event Violations", rawEventErrors],
  ["Raw Host RPC String Violations", rawRpcErrors],
  ["Business File Size (>800L) Violations", fileSizeErrors],
];

if (groups.some(([, list]) => list.length > 0)) {
  for (const [label, list] of groups) {
    if (!list.length) continue;
    console.error(`\n[${label}: ${list.length}]`);
    for (const err of list) console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-boundaries passed: 0 layering, 0 deep imports, 0 cycles, 0 raw invoke, 0 raw event, 0 raw RPC strings, 0 >800L leaks (${checkedNodes.length} domains checked, ${TEMPORARY_OVER_800_ALLOWLIST.size} allowlisted for Phase 7).`,
);
