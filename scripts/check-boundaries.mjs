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
 * 7. Non-test `.ts/.tsx` business files must not exceed 1500 lines (permanent static-data exemption for `fileIcons.ts`).
 * 8. Settings-style guard: enforce shared primitives, restrained status dots, and single-source CSS surface.
 */

import fs from "node:fs";
import path from "node:path";

const srcRoot = path.resolve("src");

const MAX_BUSINESS_FILE_LINES = 1500;

// Permanent exemptions (pure static lookup/data tables).
const STATIC_DATA_EXEMPT = new Set([
  "shared/file-icons/fileIcons.ts",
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
const rawRpcStringRe =
  /(?:\.|\b)(?:command|request)\s*(?:<[^>]*>)?\s*\(\s*["'`]|\baction\s*(?:<[^>]*>)?\s*\(\s*["'`](?:session|host|vcs|forge|fs|pty|bot|cron|harness|pi|workspace|usage|runtime|permission|extension)\./m;

const agentSettingsFileRe =
  /(Settings|ModelsPanel|AssetsPanel|CronSettings|BuiltinSkills|OrchestrationGuide|ProviderCard|PiProvider|PiModelCard|ModelDiscovery|assetListShared|BotManual)/;
const settingsRawControlRe = /<Select\b|<Slider\b|type="number"/;
const settingsHardcodedBadgeRe =
  /bg-\[#8eacc9\]|\bborder-(?:emerald|sky|green|blue)-\d+/;
const settingsDeprecatedRe =
  /\bSettingBadge\b|\bSettingInlineDisclosure\b|variant="surface"/;

const layeringErrors = [];
const deepImportErrors = [];
const rawInvokeErrors = [];
const rawEventErrors = [];
const rawRpcErrors = [];
const fileSizeErrors = [];
const settingsStyleErrors = [];
const graph = new Map();

function isSettingsStyleTarget(relFile) {
  if (relFile.startsWith("settings/")) return true;
  if (relFile === "modules/voice/VoiceSettingsPanel.tsx") return true;
  if (
    relFile.startsWith("modules/agent/") &&
    agentSettingsFileRe.test(path.basename(relFile))
  ) {
    return true;
  }
  return false;
}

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

  // Rule 7: 1500-line business file-size ratchet
  if (!STATIC_DATA_EXEMPT.has(relFile)) {
    const lineCount = content.split(/\r?\n/).length;
    if (lineCount > MAX_BUSINESS_FILE_LINES) {
      fileSizeErrors.push(`${relFile} (${lineCount} lines > ${MAX_BUSINESS_FILE_LINES})`);
    }
  }

  // Rule 8: Settings-style guard (shared controls, status dots, deprecated APIs)
  if (isSettingsStyleTarget(relFile)) {
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (settingsRawControlRe.test(line)) {
        settingsStyleErrors.push(
          `${relFile}:${idx + 1} (use SettingSelect / SettingSlider / SettingNumberInput from @/shared/ui-primitives)`,
        );
      }
      if (settingsHardcodedBadgeRe.test(line)) {
        settingsStyleErrors.push(
          `${relFile}:${idx + 1} (use SettingStatusDot / SettingStatusText instead of hardcoded hex or colored pill borders)`,
        );
      }
      if (settingsDeprecatedRe.test(line)) {
        settingsStyleErrors.push(
          `${relFile}:${idx + 1} (deprecated settings API; remove SettingBadge / SettingInlineDisclosure / variant="surface")`,
        );
      }
    });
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

// Rule 8 (CSS): single-source settings surface checks
const agentCssPath = path.join(srcRoot, "modules/agent/agent.css");
if (fs.existsSync(agentCssPath)) {
  const agentCssLines = fs.readFileSync(agentCssPath, "utf8").split(/\r?\n/);
  agentCssLines.forEach((line, idx) => {
    if (/\.agent-settings-|\.agent-usage-dialog\s+\[data-slot=/.test(line)) {
      settingsStyleErrors.push(
        `modules/agent/agent.css:${idx + 1} (settings surface/shell rules must live in src/styles/settings-surface.css)`,
      );
    }
  });
}

const settingsCssPath = path.join(srcRoot, "styles/settings-surface.css");
if (fs.existsSync(settingsCssPath)) {
  const settingsCssStripped = fs
    .readFileSync(settingsCssPath, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\r\n]/g, ""));
  const settingsCssLines = settingsCssStripped.split(/\r?\n/);
  let inToastRule = false;
  settingsCssLines.forEach((line, idx) => {
    if (line.includes("[data-sonner-toast]")) inToastRule = true;
    if (!inToastRule && line.includes("!important")) {
      settingsStyleErrors.push(
        `styles/settings-surface.css:${idx + 1} (!important is only allowed inside [data-sonner-toast] rules)`,
      );
    }
    if (inToastRule && line.includes("}")) inToastRule = false;
  });
}

const groups = [
  ["Layering Violations", layeringErrors],
  ["Deep Import Violations", deepImportErrors],
  ["Circular Dependencies", cycles],
  ["Raw Tauri Invoke Violations", rawInvokeErrors],
  ["Raw Tauri Event Violations", rawEventErrors],
  ["Raw Host RPC String Violations", rawRpcErrors],
  ["Business File Size (>1500L) Violations", fileSizeErrors],
  ["Settings Style Violations", settingsStyleErrors],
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
  `check-boundaries passed: 0 layering, 0 deep imports, 0 cycles, 0 raw invoke, 0 raw event, 0 raw RPC strings, 0 >${MAX_BUSINESS_FILE_LINES}L leaks, 0 settings-style violations (${checkedNodes.length} domains checked).`,
);
