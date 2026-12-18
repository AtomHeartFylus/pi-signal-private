import { gunzipSync } from 'node:zlib';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';
import childProcess, { spawnSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import assert from 'node:assert/strict';

export const MAX_COMPRESSED = 8 * 1024 * 1024;
export const MAX_UNPACKED = 32 * 1024 * 1024;
const block = 512;
const fail = message => { throw Object.assign(new Error(message), { validationReason: message }); };
const text = bytes => {
  const end = bytes.indexOf(0);
  const part = end < 0 ? bytes : bytes.subarray(0, end);
  if ([...part].some(n => n < 32 || n > 126)) fail('invalid archive text');
  if (end >= 0 && bytes.subarray(end).some(n => n !== 0)) fail('invalid archive text padding');
  return part.toString('ascii');
};
const octal = bytes => {
  const raw = bytes.toString('ascii').replace(/[\0 ]+$/g, '').replace(/^ +/g, '');
  if (!/^[0-7]+$/.test(raw)) fail('invalid archive number');
  const n = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(n)) fail('archive number overflow');
  return n;
};

export function archivePath(name, directory = false) {
  if (directory && name.endsWith('/')) name = name.slice(0, -1);
  if (!name || name.includes('\\') || name.includes(':') || name.startsWith('/') || name.split('/').some(s => !s || s === '.' || s === '..' || /[. ]$/.test(s))) fail('unsafe archive path');
  if (name !== 'package' && !name.startsWith('package/')) fail('archive root');
  return name;
}

// A strict subset of ustar sufficient for npm's own pack output.
export function parseTarGzip(compressed, { maxCompressed = MAX_COMPRESSED, maxUnpacked = MAX_UNPACKED, allowedDirectories } = {}) {
  if (!Buffer.isBuffer(compressed) || compressed.length > maxCompressed) fail('compressed size');
  let tar;
  try { tar = gunzipSync(compressed, { maxOutputLength: maxUnpacked }); } catch { fail('invalid or oversized gzip'); }
  if (tar.length % block) fail('truncated archive');
  const entries = new Map(), seen = new Set();
  let pos = 0, ended = false;
  while (pos < tar.length) {
    const h = tar.subarray(pos, pos + block);
    if (h.every(n => n === 0)) {
      if (pos + block * 2 > tar.length || tar.subarray(pos).some(n => n !== 0)) fail('invalid archive ending');
      ended = true; break;
    }
    const stored = octal(h.subarray(148, 156));
    let sum = 0;
    for (let i = 0; i < block; i++) sum += i >= 148 && i < 156 ? 32 : h[i];
    if (stored !== sum) fail('archive checksum');
    const type = h[156];
    if (type !== 0 && type !== 48 && type !== 53) fail('unsupported archive entry');
    const directory = type === 53;
    const prefix = text(h.subarray(345, 500));
    const name = archivePath((prefix ? prefix + '/' : '') + text(h.subarray(0, 100)), directory);
    if (text(h.subarray(157, 257))) fail('unexpected archive link target');
    if (directory && allowedDirectories && !allowedDirectories.has(name)) fail('unexpected archive directory');
    if (!directory && name === 'package') fail('invalid archive root entry');
    if (seen.has(name)) fail('duplicate archive entry');
    seen.add(name);
    const size = octal(h.subarray(124, 136));
    if (directory && size !== 0) fail('directory data');
    const start = pos + block, end = start + size, next = start + Math.ceil(size / block) * block;
    if (!Number.isSafeInteger(next) || next > tar.length || end > tar.length) fail('truncated archive data');
    if (!directory) entries.set(name.slice('package/'.length), Buffer.from(tar.subarray(start, end)));
    pos = next;
  }
  if (!ended) fail('missing archive ending');
  return entries;
}

// Markdown inline and reference links, with fragments ignored; external schemes and anchors are not payload paths.
export function checkReadmeLinks(markdown, files) {
  const definitions = new Map();
  for (const match of markdown.matchAll(/^\s*\[([^\]]+)\]:\s*<?([^\s>]+)>?/gm)) definitions.set(match[1].toLowerCase(), match[2]);
  const targets = [];
  for (const match of markdown.matchAll(/!?\[[^\]]*\]\(\s*<?([^\s)>]+)>?(?:\s+[^)]*)?\)/g)) targets.push(match[1]);
  for (const match of markdown.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi)) targets.push(match[1]);
  for (const match of markdown.matchAll(/!?\[([^\]]+)\]\[([^\]]*)\]/g)) {
    const value = definitions.get((match[2] || match[1]).toLowerCase());
    if (!value) fail('undefined README reference');
    targets.push(value);
  }
  for (let target of targets) {
    if (/^(?:https?:|mailto:|#)/i.test(target)) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) fail('unsupported README link');
    try { target = decodeURIComponent(target.split(/[?#]/, 1)[0]); } catch { fail('invalid README link encoding'); }
    if (!target || target.startsWith('/') || target.includes('\\') || target.includes(':')) fail('unsafe README link');
    const normalized = path.posix.normalize(target);
    if (normalized === '..' || normalized.startsWith('../') || !files.has(normalized)) fail('README link outside payload');
  }
}

export function checkPrivatePaths(value) {
  // Normalize Windows separators, including doubled backslashes in JSON.
  // Only the literal example placeholder is exempt, not a username prefix.
  const paths = value.replace(/[\\/]+/g, '/').replace(/\/Users\/YOU(?=\/)/g, '');
  // Unix home roots are case-sensitive; a macOS JRE uses Contents/Home/bin.
  if (/\/users\/|[-_]pilot/i.test(paths) || /\/(?:home|root)\//.test(paths)) fail('private path marker');
}

export const EXPECTED = Object.freeze([
  'package.json', 'LICENSE', 'README.md', 'CHANGELOG.md', 'THIRD_PARTY_NOTICES.md',
  'docs/PROTOCOL.md', 'docs/SECURITY.md', 'examples/config.windows.json', 'examples/config.macos.json',
  'extensions/signal.ts', 'src/adapter.js', 'src/core/bridge.js', 'src/core/diagnostics.js',
  'src/signal/config.js', 'src/signal/process.js', 'src/signal/runtime.js', 'src/signal/transport.js',
  'src/signal/wire.js', 'src/setup.js', 'scripts/device-candidates.mjs',
]);
const script = fileURLToPath(import.meta.url);
const source = path.resolve(path.dirname(script), '..');
const sha = data => createHash('sha256').update(data).digest('hex');
const inside = (root, child) => { const rel = path.relative(root, child); return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)); };

export function parseArgs(args) {
  if (args.length !== 4 || new Set([args[0], args[2]]).size !== 2 || !['--host', '--npm-cli'].includes(args[0]) || !['--host', '--npm-cli'].includes(args[2]) || !args[1] || !args[3] || !path.isAbsolute(args[1]) || !path.isAbsolute(args[3])) fail('usage: --host ABSOLUTE_PATH --npm-cli ABSOLUTE_PATH');
  return Object.fromEntries([[args[0].slice(2), args[1]], [args[2].slice(2), args[3]]]);
}

export function isolatedEnv(root, original = process.env) {
  const env = {};
  // Windows needs these for process creation. No inherited PATH, NODE_OPTIONS, npm or provider variables.
  for (const key of ['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'ComSpec', 'PATHEXT']) if (original[key]) env[key] = original[key];
  Object.assign(env, {
    HOME: path.join(root, 'home'), USERPROFILE: path.join(root, 'home'), APPDATA: path.join(root, 'appdata'),
    LOCALAPPDATA: path.join(root, 'localappdata'), TMP: path.join(root, 'tmp'), TEMP: path.join(root, 'tmp'), TMPDIR: path.join(root, 'tmp'),
    PI_CODING_AGENT_DIR: path.join(root, 'agent'), PI_SIGNAL_CONFIG: path.join(root, 'config-must-not-exist.json'), PI_OFFLINE: '1',
    npm_config_userconfig: path.join(root, 'user.npmrc'), npm_config_globalconfig: path.join(root, 'global.npmrc'), npm_config_cache: path.join(root, 'cache'),
    npm_config_offline: 'true', npm_config_ignore_scripts: 'true', npm_config_audit: 'false', npm_config_update_notifier: 'false',
  });
  return env;
}

async function regularSource(relative) {
  let current = source;
  for (const part of relative.split('/')) {
    current = path.join(current, part);
    const st = await fs.lstat(current);
    if (st.isSymbolicLink()) fail('source symlink');
    const last = current === path.join(source, ...relative.split('/'));
    if (last ? !st.isFile() || st.size > MAX_UNPACKED : !st.isDirectory()) fail('source type or size');
  }
  return fs.readFile(current);
}

// Child outputs are bounded and never printed. A failure retains the actual child status.
function runChild(label, argv, cwd, env) {
  const result = spawnSync(process.execPath, argv, { cwd, env, encoding: 'utf8', timeout: 60000, maxBuffer: 1024 * 1024, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const record = { stage: label, status: result.status, signal: result.signal ?? null, error: result.error?.code ?? null };
  console.log(JSON.stringify(record));
  if (result.status !== 0 || result.error || result.signal) throw Object.assign(new Error('child failed: ' + label), { childStatus: result.status });
  return result.stdout;
}

async function loaderCheck(host, extracted, cwd, agent) {
  const marker = process.env.PI_SIGNAL_CONFIG;
  const config = path.join(agent, 'pi-signal-private', 'config.json');
  let cold = true;
  let markerAccesses = 0, subprocessAttempts = 0;
  const markerLstat = fs.lstat.bind(fs);
  for (const name of ['readFile', 'open', 'stat', 'lstat', 'access', 'realpath']) {
    const original = fs[name].bind(fs);
    fs[name] = (...args) => {
      if (typeof args[0] === 'string' && (path.resolve(args[0]) === marker || (cold && path.resolve(args[0]) === config))) { markerAccesses++; throw new Error('marker access prohibited'); }
      return original(...args);
    };
  }
  for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) childProcess[name] = () => { subprocessAttempts++; throw new Error('subprocess prohibited'); };
  syncBuiltinESMExports();
  const { discoverAndLoadExtensions } = await import(pathToFileURL(path.join(host, 'dist/core/extensions/loader.js')).href);
  const loaded = await discoverAndLoadExtensions([extracted], cwd, agent);
  assert.deepEqual(loaded.errors, []); assert.equal(loaded.extensions.length, 1);
  const ext = loaded.extensions[0];
  assert.equal(await fs.realpath(ext.resolvedPath), await fs.realpath(path.join(extracted, 'extensions/signal.ts')));
  assert.deepEqual([...ext.commands.keys()], ['signal']);
  assert.deepEqual([...ext.tools.keys()].sort(), ['signal_ask', 'signal_peers', 'signal_reply']);
  for (const name of ['session_start', 'session_shutdown', 'session_before_switch', 'session_before_fork', 'session_before_tree']) assert(ext.handlers.has(name));
  assert(!ext.handlers.has('agent_end')); assert(!ext.handlers.has('tool_result'));
  let status;
  const ctx = { hasUI: true, mode: 'tui', ui: { notify(message) { status = message; } } };
  await ext.commands.get('signal').handler('status', ctx);
  assert.match(status, /stopped/i);
  for (const [name, params] of [['signal_ask', { text: 'synthetic' }], ['signal_peers', {}], ['signal_reply', { request_id: '11111111-1111-4111-8111-111111111111', status: 'done', text: 'synthetic' }]]) {
    const result = await ext.tools.get(name).definition.execute('package-check', params, new AbortController().signal, undefined, ctx);
    assert.equal(result.isError, true); assert.equal(result.details.code, 'not_running');
  }
  for (const event of ['session_start', 'session_shutdown']) for (const fn of ext.handlers.get(event)) await fn({}, ctx);
  await assert.rejects(markerLstat(marker), { code: 'ENOENT' });
  assert.equal(markerAccesses, 0); assert.equal(subprocessAttempts, 0);

  // A fresh Pi resource loader must discover the installed package through
  // settings alone. No -e, no explicit extension path, no Signal override.
  delete process.env.PI_SIGNAL_CONFIG;
  const { DefaultResourceLoader, SettingsManager, getAgentDir } =
    await import(pathToFileURL(path.join(host, 'dist/index.js')).href);
  assert.equal(getAgentDir(), agent);
  const settingsManager = SettingsManager.create(cwd, agent, { projectTrusted: false });
  const resources = new DefaultResourceLoader({
    cwd, agentDir: agent, settingsManager, noSkills: true, noPromptTemplates: true,
    noThemes: true, noContextFiles: true,
  });
  await resources.reload();
  assert.deepEqual(settingsManager.drainErrors(), []);
  const installed = resources.getExtensions();
  assert.deepEqual(installed.errors, []);
  assert.equal(installed.extensions.length, 1);
  const active = installed.extensions[0];
  assert.equal(await fs.realpath(active.resolvedPath), await fs.realpath(ext.resolvedPath));
  assert.deepEqual([...active.tools.keys()].sort(), ['signal_ask', 'signal_peers', 'signal_reply']);
  const askSchema = active.tools.get('signal_ask').definition.parameters;
  assert.deepEqual(askSchema.required, ['text']);
  assert.equal(askSchema.properties.to.type, 'string');
  assert.equal(askSchema.additionalProperties, false);
  assert.equal(Object.hasOwn(active.tools.get('signal_reply').definition.parameters.properties, 'to'), false);
  const command = active.commands.get('signal').handler;
  await command('peers', ctx);
  assert.equal(status, 'Signal: not running in this session.');
  await command('status', ctx);
  assert.equal(status, 'Signal: stopped');
  assert.equal(markerAccesses, 0);
  assert.equal(subprocessAttempts, 0);

  cold = false;
  let confirmations = 0;
  ctx.sessionManager = { getSessionId: () => 'fixture', getSessionFile: () => path.join(cwd, 'fixture.jsonl') };
  ctx.ui.confirm = async (_title, prompt) => {
    assert.match(prompt, /desk \(2\)/);
    assert.match(prompt, /laptop \(1\), studio \(3\)/);
    confirmations++;
    return false;
  };
  await command('start', ctx);
  assert.equal(confirmations, 1);
  await command('status', ctx);
  assert.equal(status, 'Signal: stopped');
  await assert.rejects(fs.lstat(path.join(cwd, 'synthetic-profile.pi-signal-state')), { code: 'ENOENT' });

  process.env.PI_SIGNAL_CONFIG = path.join(cwd, 'missing-override.json');
  await command('start', ctx);
  assert.equal(status, 'Signal: start failed; startup: config_not_found.');
  // Replacing a running user's v2 config implicitly would risk a wrong binding.
  const { node, peers, ...base } = JSON.parse(await fs.readFile(config, 'utf8'));
  assert.equal(node, 'desk');
  const legacy = { ...base, v: 2, endpoint: 'coordinator', peerDevice: peers.laptop.deviceId,
    deviceLabels: { coordinator: 'A', peer: 'B' } };
  await fs.writeFile(process.env.PI_SIGNAL_CONFIG, JSON.stringify(legacy), { flag: 'wx' });
  await command('start', ctx);
  assert.equal(status, 'Signal: start failed; startup: invalid_config.');
  assert.equal(await fs.readFile(process.env.PI_SIGNAL_CONFIG, 'utf8'), JSON.stringify(legacy));
  assert.equal(confirmations, 1);
  assert.equal(subprocessAttempts, 0);
  assert.equal(markerAccesses, 0);
}

async function check({ host, 'npm-cli': npmCli }) {
  // Only test existence/type: never read a project npmrc or its potential credentials.
  try { await fs.lstat(path.join(source, '.npmrc')); fail('source .npmrc present'); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const tempBase = await fs.realpath(os.tmpdir());
  if (inside(await fs.realpath(source), tempBase)) fail('temporary directory inside checkout');
  const root = await fs.mkdtemp(path.join(tempBase, 'pi-signal-package-check-'));
  try {
    const env = isolatedEnv(root);
    for (const dir of ['home', 'appdata', 'localappdata', 'tmp', 'agent', 'cache', 'cwd', 'packed', 'extract']) await fs.mkdir(path.join(root, dir));
    await fs.writeFile(env.npm_config_userconfig, '', { flag: 'wx' });
    await fs.writeFile(env.npm_config_globalconfig, '', { flag: 'wx' });
    const cwd = path.join(root, 'cwd'), packed = path.join(root, 'packed'), extracted = path.join(root, 'extract');
    const flags = ['--offline', '--ignore-scripts', '--no-audit', '--no-update-notifier', '--userconfig', env.npm_config_userconfig, '--globalconfig', env.npm_config_globalconfig, '--cache', env.npm_config_cache, '--pack-destination', packed];
    runChild('npm-pack-dry-run', [npmCli, 'pack', '--dry-run', ...flags], source, env);
    runChild('npm-pack', [npmCli, 'pack', ...flags], source, env);
    const packedNames = await fs.readdir(packed);
    if (packedNames.length !== 1 || !packedNames[0].endsWith('.tgz')) fail('unexpected pack output');
    const tarPath = path.join(packed, packedNames[0]);
    const st = await fs.lstat(tarPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_COMPRESSED) fail('invalid packed artifact');
    const expected = [...EXPECTED];
    const allowedDirectories = new Set(['package']);
    for (const name of expected) {
      const parts = name.split('/'); parts.pop();
      let prefix = 'package';
      for (const part of parts) { prefix += '/' + part; allowedDirectories.add(prefix); }
    }
    const archive = await fs.readFile(tarPath);
    const entries = parseTarGzip(archive, { allowedDirectories });
    if (JSON.stringify([...entries.keys()].sort()) !== JSON.stringify(expected.sort())) fail('payload allowlist mismatch');
    const hashes = {};
    for (const name of expected) {
      const original = await regularSource(name), payload = entries.get(name);
      if (sha(original) !== sha(payload)) fail('source payload hash mismatch');
      checkPrivatePaths(payload.toString('utf8'));
      const destination = path.join(extracted, ...name.split('/'));
      await fs.mkdir(path.dirname(destination), { recursive: true });
      await fs.writeFile(destination, payload, { flag: 'wx' });
      if (sha(await fs.readFile(destination)) !== sha(original)) fail('extraction hash mismatch');
      hashes[name] = sha(original);
    }
    checkReadmeLinks(entries.get('README.md').toString('utf8'), new Set(expected));
    const packageMetadata = JSON.parse(entries.get('package.json').toString('utf8'));
    if (packageMetadata.license !== 'MIT') fail('unexpected package license');
    if (packedNames[0] !== `${packageMetadata.name}-${packageMetadata.version}.tgz`) fail('archive package identity mismatch');
    console.log(JSON.stringify({ stage: 'payload', status: 0, packageName: packageMetadata.name, version: packageMetadata.version, archiveName: packedNames[0], archiveSha256: sha(archive), files: expected.length, sourceExtractedSha256Matched: true, entrySha256: hashes['extensions/signal.ts'] }));
    const cli = path.join(host, 'dist/bundle/cli.js');
    // --offline is an agent-start flag, not a package-subcommand option in Pi 1.10.
    // Keep PI_OFFLINE/npm offline in the clean environment; local-directory
    // install/list use the verified non-network package-manager branch.
    const piArgs = [cli, '--agent-dir', env.PI_CODING_AGENT_DIR];
    runChild('pi-install-local-directory', [...piArgs, 'install', extracted], cwd, env);
    const settings = JSON.parse(await fs.readFile(path.join(env.PI_CODING_AGENT_DIR, 'settings.json'), 'utf8'));
    if (!Array.isArray(settings.packages) || settings.packages.length !== 1) fail('unexpected installed package settings');
    const record = settings.packages[0];
    const installed = typeof record === 'string' ? record : record?.source;
    // Pi persists local user-package paths relative to its agent directory.
    if (typeof installed !== 'string' || await fs.realpath(path.resolve(env.PI_CODING_AGENT_DIR, installed)) !== await fs.realpath(extracted)) fail('installed path is not extracted directory');
    const listing = runChild('pi-list', [...piArgs, 'list'], cwd, env);
    if (!listing.includes(installed)) fail('installed directory missing from list');
    const configDir = path.join(env.PI_CODING_AGENT_DIR, 'pi-signal-private');
    await fs.mkdir(configDir, { mode: 0o700 });
    const profile = path.join(cwd, 'synthetic-profile');
    await fs.writeFile(path.join(configDir, 'config.json'), JSON.stringify({
      v: 3, node: 'desk', peers: { laptop: { deviceId: 1 }, studio: { deviceId: 3 } },
      selfDevice: 2, profile, stateDir: profile + '.pi-signal-state',
      cwd, privateDir: cwd, java: path.join(cwd, 'never-execute'),
      signalHome: path.join(cwd, 'no-runtime'), globalConfig: path.join(cwd, 'unused.json'),
    }), { flag: 'wx', mode: 0o600 });
    runChild('pi-cold-loader', [script, '--internal-loader', host, extracted, cwd, env.PI_CODING_AGENT_DIR], cwd, env);
    console.log(JSON.stringify({ stage: 'complete', status: 0, levels: ['packed-artifact', 'local-directory-install-list', 'cold-loader-stopped', 'settings-discovery', 'agent-config-confirm-declined'], liveSignal: 'not-run' }));
  } finally {
    // Only the fresh mkdtemp root is removed, after synchronous children have exited.
    await fs.rm(root, { recursive: true, force: true });
  }
}

// Node resolves the main module through junctions, while argv can retain the alias.
// Node 24.0–24.1 predate import.meta.main.
if (import.meta.main ?? (process.argv[1] && await fs.realpath(process.argv[1]) === script)) {
  try {
    const args = process.argv.slice(2);
    if (args[0] === '--internal-loader' && args.length === 5) await loaderCheck(...args.slice(1));
    else await check(parseArgs(args));
  } catch (e) {
    console.error(JSON.stringify({ stage: 'failed', reason: e instanceof assert.AssertionError ? 'loader-assertion' : (e.validationReason ?? (e.message?.startsWith('child failed:') ? e.message : 'validation-failed')), childStatus: e.childStatus ?? null }));
    process.exitCode = Number.isInteger(e.childStatus) && e.childStatus > 0 && e.childStatus < 256 ? e.childStatus : 1;
  }
}
