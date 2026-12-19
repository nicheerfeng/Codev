import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicFile = join(root, 'src-tauri/src/modules/updater/update.pub');
const keyDir = join(process.env.LOCALAPPDATA ?? '', 'CodevReleaseKeys');
const keyFile = join(keyDir, 'update-ed25519.dpapi');
const [arg] = process.argv.slice(2);

// Local signing uses Windows user-bound protection. Never print private material.
function protect(data, operation) {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) throw Error('Local signing requires Windows DPAPI');
  const result = spawnSync(join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), [
    '-NoProfile', '-NonInteractive', '-Command', `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${operation}($inputBytes,$null,'CurrentUser'))`,
  ], {input: data.toString('base64'), encoding:'utf8'});
  if (result.status !== 0 || !result.stdout.trim()) throw Error(`DPAPI ${operation} failed`);
  return Buffer.from(result.stdout.trim(), 'base64');
}
function publicBytes(key) {
  return Buffer.from(createPublicKey(key).export({format:'jwk'}).x, 'base64url');
}
if (arg === '--init') {
  if (existsSync(publicFile) || existsSync(keyFile)) throw Error('Refusing to replace existing signing identity');
  const {privateKey} = generateKeyPairSync('ed25519');
  mkdirSync(keyDir, {recursive:true});
  const wrapped = protect(privateKey.export({format:'der',type:'pkcs8'}), 'Protect');
  writeFileSync(keyFile, wrapped, {flag:'wx'});
  writeFileSync(publicFile, publicBytes(privateKey).toString('base64')+'\n', {flag:'wx'});
  process.exit(0);
}
if (!arg) throw Error('Usage: node scripts/update-manifest.mjs <release directory>');
const dir = resolve(arg);
const version = JSON.parse(readFileSync(join(root, 'src-tauri/tauri.conf.json'), 'utf8')).version;
const files = readdirSync(dir).filter(n=>/\.(exe|AppImage)$/i.test(n)).sort();
if (!files.includes(`Codev-${version}-Windows-x64-Setup.exe`)) throw Error('Missing versioned Windows x64 installer');
const assets = files.map(name => {
  if (!name.startsWith(`Codev-${version}-`) || !/^[\w.-]+$/.test(name)) throw Error(`Unexpected asset name: ${name}`);
  const bytes = readFileSync(join(dir,name));
  if (!bytes.length) throw Error(`Empty release file: ${name}`);
  return {name, size: bytes.length, sha256:createHash('sha256').update(bytes).digest('hex')};
});
const key = createPrivateKey({format:'der',type:'pkcs8',key:process.env.CODEV_UPDATE_KEY_BASE64
  ? Buffer.from(process.env.CODEV_UPDATE_KEY_BASE64,'base64') : protect(readFileSync(keyFile),'Unprotect')});
if (!publicBytes(key).equals(Buffer.from(readFileSync(publicFile,'utf8'),'base64'))) throw Error('Signing key does not match pinned public key');
const payload = JSON.stringify({version, published_at:new Date().toISOString(), assets});
const signature = sign(null, Buffer.from(payload), key);
if (!verify(null,Buffer.from(payload),createPublicKey(key),signature)) throw Error('Signing failed');
writeFileSync(join(dir,'SHA256SUMS.txt'),assets.map(a=>`${a.sha256}  ${a.name}\n`).join(''));
writeFileSync(join(dir,'latest.json'),JSON.stringify({payload,signature:signature.toString('base64')})+'\n');
console.log(`Signed Codev ${version}: ${files.join(', ')}`);
