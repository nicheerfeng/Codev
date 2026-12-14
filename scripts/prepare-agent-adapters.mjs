// Prepare an isolated agent adapter in %LOCALAPPDATA%/codev-agent-tools. Does not change global CLI configuration.
import { access, mkdir, readFile, writeFile, rename, rm, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

const version = process.env.CODEV_CODEX_ACP_VERSION || "2.14.1";
const platformData = process.platform === "win32"
  ? process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local")
  : process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Application Support")
    : process.env.XDG_DATA_HOME || path.join(os.homedir(), ".local", "share");
const root = process.env.CODEV_AGENT_TOOLS_DIR || path.join(platformData, "codev-agent-tools");
const directory = path.join(root, `codex-acp-${version}`);
const manifestPath = path.join(directory, "package.json");
const activePath = path.join(root, "codex-active.json");
const entry = path.join(directory, "node_modules", "@agentclientprotocol", "codex-acp", "dist", "index.js");
const exists = async (name) => access(name, constants.R_OK).then(() => true, () => false);

async function readJson(file) {
  try { return JSON.parse(await readFile(file, "utf8")); }
  catch (cause) { throw new Error(`无法读取代理依赖清单：${file}`, { cause }); }
}

if (await exists(entry)) {
  const installed = await readJson(path.join(directory, "node_modules", "@agentclientprotocol", "codex-acp", "package.json"));
  if (installed.version !== version) throw new Error("Managed adapter version does not match its versioned directory.");
  console.log(`Codex ACP ${version} 已准备，使用独立依赖目录。`);
} else {
  await mkdir(directory, { recursive: true });
  const manifest = { private: true, name: "codev-managed-codex-adapter", version: "1.0.0", type: "module", dependencies: { "@agentclientprotocol/codex-acp": version } };
  if (await exists(manifestPath)) {
    const existing = await readJson(manifestPath);
    if (existing.dependencies?.["@agentclientprotocol/codex-acp"] !== version) throw new Error("The managed directory contains a different adapter manifest.");
  } else {
    await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  }
  const manager = process.env.npm_execpath;
  if (!manager || !/(pnpm|npm)/i.test(manager)) throw new Error("请通过 pnpm agent:prepare 运行此脚本。");
  const registryArgument = process.argv.slice(2).find((value) => value.startsWith("--registry="));
  const isPnpm = /pnpm/i.test(manager);
  const args = isPnpm
    ? [manager, "install", "--prod", "--ignore-scripts", "--no-frozen-lockfile"]
    : [manager, "install", "--omit=dev", "--include=optional", "--ignore-scripts", "--no-audit", "--no-fund"];
  if (registryArgument) args.push(registryArgument);
  console.log(`准备 Codex ACP ${version}；不会启动代理、登录或发送模型消息。`);
  const child = spawn(process.execPath, args, { cwd: directory, env: process.env, stdio: "inherit", windowsHide: true });
  const result = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", (code) => resolve(code)); });
  if (result !== 0) throw new Error(`Adapter installation exited with ${result}.`);
  if (!(await exists(entry))) throw new Error("Adapter entry point is missing after installation.");
  console.log(`Codex ACP ${version} 已准备。原生认证与项目配置保持原样。`);
}

// Structural title-generation suppression + optional CODEX_PATH PATH fallback (non-SHA256-locked).
const markerV1 = "// codev-managed-adapter-v1";
const markerV2 = "// codev-managed-adapter-v2";
const original = await readFile(entry, "utf8");
if (!original.includes(markerV1) && !original.includes(markerV2)) {
  let next = original;
  const genIdx = next.indexOf("  async generateAndPersist(userPromptText)");
  if (genIdx >= 0) {
    const braceRel = next.slice(genIdx).indexOf("{");
    const bodyOpen = braceRel >= 0 ? genIdx + braceRel + 1 : -1;
    let endIdx = bodyOpen >= 0 ? next.indexOf("    if (this.deferToExplicitTitle()) return;", bodyOpen) : -1;
    if (endIdx < 0 && bodyOpen >= 0) endIdx = next.indexOf("    if (!title) return;", bodyOpen);
    if (bodyOpen >= 0 && endIdx > bodyOpen) {
      const replacement = '\n    const title = Array.from(userPromptText.trim().split(/\\r?\\n/, 1)[0]).slice(0, 60).join("");\n    if (!title) return;\n';
      next = next.slice(0, bodyOpen) + replacement + next.slice(endIdx);
    }
  }
  const temporary = `${entry}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${next.trimEnd()}\n${markerV2}\n`, { flag: "wx" });
  await rename(temporary, entry);
}

const activeTmp = `${activePath}.${randomUUID()}.tmp`;
await writeFile(activeTmp, `${JSON.stringify({ version }, null, 2)}\n`, "utf8");
await rename(activeTmp, activePath);

// Clean older codex-acp-* directories (no rollback needed).
const siblings = await readdir(root, { withFileTypes: true }).catch(() => []);
for (const item of siblings) {
  if (item.isDirectory() && item.name.startsWith("codex-acp-") && item.name !== `codex-acp-${version}`) {
    await rm(path.join(root, item.name), { recursive: true, force: true }).catch(() => {});
  }
}
