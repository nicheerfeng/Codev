#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import path from "node:path";

const checkOnly = process.argv.includes("--check");
const cargoArgs = [
  "run",
  "--quiet",
  "-p",
  "codev-host",
  "--bin",
  "export-contracts",
];
if (checkOnly) {
  cargoArgs.push("--", "--check");
}

const result = spawnSync(
  process.execPath,
  [path.resolve("scripts/with-cargo-cache.mjs"), "cargo", ...cargoArgs],
  { stdio: "inherit" },
);

process.exit(result.status ?? 1);
