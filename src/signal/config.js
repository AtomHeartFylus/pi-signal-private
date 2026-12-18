import * as fs from 'node:fs/promises';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const actualPackageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const paths = ['java', 'signalHome', 'profile', 'privateDir', 'globalConfig', 'cwd', 'stateDir'];
const requiredKeys = ['v', 'node', 'selfDevice', 'peers', ...paths];
const reservedAliases = new Set(['constructor', 'prototype', '__proto__']);
const fail = (reason = 'invalid_config') => { throw new Error(reason); };

export function isNodeAlias(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(value) && !reservedAliases.has(value);
}

function objectKeys(value) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) fail();
  const keys = Reflect.ownKeys(value);
  for (const key of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || !descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) fail();
  }
  return keys;
}

// The extension supplies Pi's lazy getAgentDir. The standalone TTY helper
// has no host module, so it uses the standard Pi environment and home.
export function resolveConfigFile(env, getAgentDir) {
  const absolute = value => typeof value === 'string' && !value.includes('\0') &&
    path.isAbsolute(value) && (process.platform !== 'win32' || path.parse(value).root.length > 1);
  const override = env.PI_SIGNAL_CONFIG;
  if (override !== undefined) {
    if (!absolute(override)) fail('config_override_invalid');
    return override;
  }
  const agent = getAgentDir ? getAgentDir() : (env.PI_CODING_AGENT_DIR || path.join(homedir(), '.pi', 'agent'));
  if (!absolute(agent)) fail();
  return path.join(agent, 'pi-signal-private', 'config.json');
}

export function validateConfig(value, { requirePins = true, packageRoot = actualPackageRoot } = {}) {
  const keys = objectKeys(value);
  if (typeof requirePins !== 'boolean' || requiredKeys.some(k => !Object.hasOwn(value, k)) || keys.some(k => !requiredKeys.includes(k) && k !== 'deviceLabels')) fail();
  if (value.v !== 3 || !isNodeAlias(value.node)) fail();
  const peerAliases = objectKeys(value.peers);
  if (!peerAliases.length || peerAliases.some(alias => !isNodeAlias(alias) || alias === value.node)) fail();
  for (const alias of peerAliases) {
    const fields = objectKeys(value.peers[alias]);
    if (fields.length !== 1 || fields[0] !== 'deviceId') fail();
  }
  const hasLabels = Object.hasOwn(value, 'deviceLabels');
  const labels = value.deviceLabels;
  if (hasLabels) {
    const aliases = [value.node, ...peerAliases];
    if (objectKeys(labels).length !== aliases.length || aliases.some(alias => !Object.hasOwn(labels, alias))) fail();
    const validLabel = s => typeof s === 'string' && s.length <= 80 && s.length > 0 && s.trim() === s && s.isWellFormed() && !/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(s);
    const names = aliases.map(alias => labels[alias]);
    if (!names.every(validLabel) || new Set(names).size !== names.length) fail();
  }
  if (paths.some(k => typeof value[k] !== 'string' || value[k].includes('\0') || !path.isAbsolute(value[k]))) fail();
  if (typeof packageRoot !== 'string' || !path.isAbsolute(packageRoot) || paths.some(k => inside(path.resolve(packageRoot), path.resolve(value[k])))) fail();
  // One profile has one durable replay/ownership namespace, independent of config file.
  if (path.relative(path.resolve(value.profile) + '.pi-signal-state', path.resolve(value.stateDir)) !== '') fail();
  const seenPins = new Set();
  for (const pin of [value.selfDevice, ...peerAliases.map(alias => value.peers[alias].deviceId)]) {
    if (!requirePins && pin === null) continue;
    if (!Number.isSafeInteger(pin) || pin <= 0 || seenPins.has(pin)) fail('invalid_binding');
    seenPins.add(pin);
  }
  const peers = Object.fromEntries(peerAliases.map(alias => [alias, { ...value.peers[alias] }]));
  return { ...value, peers, ...(hasLabels ? { deviceLabels: { ...labels } } : {}) };
}

function parseConfigJson(data) {
  const parsed = JSON.parse(data);
  // JSON.parse loses duplicate members. On already-valid, size-bounded JSON,
  // a string followed by a colon is a key; braces outside strings mark its scope.
  const objects = [];
  for (const [token, string, colon] of data.matchAll(/("(?:\\[\s\S]|[^"\\])*")([ \t\r\n]*:)?|[{}]/g)) {
    if (token === '{') objects.push(new Set());
    else if (token === '}') objects.pop();
    else if (colon) {
      const key = JSON.parse(string);
      const members = objects.at(-1);
      if (members.has(key)) fail();
      members.add(key);
    }
  }
  return parsed;
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

async function canonicalProspective(input) {
  let current = path.resolve(input);
  const suffix = [];
  for (;;) {
    try { return path.resolve(await fs.realpath(current), ...suffix.reverse()); }
    catch (e) {
      if (e?.code !== 'ENOENT') throw e;
      const parent = path.dirname(current);
      if (parent === current) throw e;
      suffix.push(path.basename(current));
      current = parent;
    }
  }
}

export async function loadConfig(file, { requirePins = true, packageRoot = actualPackageRoot } = {}) {
  try {
    if (typeof file !== 'string' || file.includes('\0') || !path.isAbsolute(file)) fail();
    const realFile = await fs.realpath(file).catch(error => {
      if (error.code === 'ENOENT') fail('config_not_found');
      fail();
    });
    if (typeof packageRoot !== 'string' || !path.isAbsolute(packageRoot)) fail();
    const realRoot = await fs.realpath(packageRoot);
    if (inside(realRoot, realFile)) fail();
    const handle = await fs.open(realFile, 'r');
    let data;
    try {
      if (!(await handle.stat()).isFile()) fail();
      const buffer = Buffer.alloc(16385);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (total > 16384) fail();
      data = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, total));
    } finally { await handle.close(); }
    const config = validateConfig(parseConfigJson(data), { requirePins, packageRoot });
    for (const key of ['java', 'signalHome', 'profile', 'privateDir', 'globalConfig', 'cwd', 'stateDir']) {
      if (inside(realRoot, await canonicalProspective(config[key]))) fail();
    }
    if (path.relative((await canonicalProspective(config.profile)) + '.pi-signal-state', await canonicalProspective(config.stateDir)) !== '') fail();
    return config;
  } catch (error) {
    if (error?.message === 'invalid_binding' || error?.message === 'config_not_found') fail(error.message);
    fail();
  }
}
