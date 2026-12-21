#!/usr/bin/env node
/**
 * Architecture boundary checker for Codev frontend (`src/`).
 * Enforces:
 * 1. `lib/` and `shared/*` cannot depend on `modules/*`, `app/`, `settings/`, or `mobile/`.
 * 2. Cross-module imports into `modules/<name>` or `shared/<name>` must target the barrel (`index.ts`), never deep internal files.
 * 3. Zero circular dependencies across `lib`, `shared/*`, and `modules/*`.
 * 4. Raw Tauri `invoke` from `@tauri-apps/api/core` and `invokeIpc(...)` are restricted to `src/shared/ipc/`.
 */

import fs from "node:fs";
import path from "node:path";

const srcRoot = path.resolve("src");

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
  let raw = null;
  if (spec.startsWith("@/")) raw = path.join(srcRoot, spec.slice(2));
  else if (spec.startsWith(".")) raw = path.resolve(path.dirname(fromFile), spec);
  else return null;
  return raw;
}

const importRe =
  /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;
const dynRe = /import\s*\(\s*["']([^"']+)["']\s*\)/g;

const rawInvokeImportRe =
  /import\s*\{[^}]*\binvoke\b[^}]*\}\s*from\s*["']@tauri-apps\/api\/core["']/m;
const dynCoreImportRe = /import\s*\(\s*["']@tauri-apps\/api\/core["']\s*\)/m;
const rawInvokeIpcRe = /\binvokeIpc\s*(?:<[^>]*>)?\s*\(/m;

const layeringErrors = [];
const deepImportErrors = [];
const rawInvokeErrors = [];
const graph = new Map();

for (const file of walk(srcRoot)) {
  const fromDomain = domainOf(file);
  const relFile = path.relative(srcRoot, file).replace(/\\/g, "/");
  const content = fs.readFileSync(file, "utf8");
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

// Rule 3: Cycle detection across lib, shared/*, modules/*
const checkedNodes = [...graph.keys()].filter(
  (d) => d === "lib" || d.startsWith("shared/") || d.startsWith("modules/"),
);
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
    if (!(next === "lib" || next.startsWith("shared/") || next.startsWith("modules/"))) {
      continue;
    }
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

if (
  layeringErrors.length ||
  deepImportErrors.length ||
  cycles.length ||
  rawInvokeErrors.length
) {
  if (layeringErrors.length) {
    console.error(`\n[Layering Violations: ${layeringErrors.length}]`);
    for (const err of layeringErrors) console.error(`  - ${err}`);
  }
  if (deepImportErrors.length) {
    console.error(`\n[Deep Import Violations: ${deepImportErrors.length}]`);
    for (const err of deepImportErrors) console.error(`  - ${err}`);
  }
  if (cycles.length) {
    console.error(`\n[Circular Dependencies: ${cycles.length}]`);
    for (const c of cycles) console.error(`  - ${c}`);
  }
  if (rawInvokeErrors.length) {
    console.error(`\n[Raw Tauri Invoke Violations: ${rawInvokeErrors.length}]`);
    for (const err of rawInvokeErrors) console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(
  `check-boundaries passed: 0 layering violations, 0 deep imports, 0 circular dependencies, 0 raw invoke leaks (${checkedNodes.length} domains checked).`,
);
