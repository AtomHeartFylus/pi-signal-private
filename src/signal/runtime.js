import * as defaultFs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateConfig } from './config.js';

const defaultRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const invalid = () => { throw new Error('invalid_config'); };
const inside = (root, target) => {
  const rel = path.relative(root, target);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
};

// Check every existing component. Missing trailing components are allowed only for creation.
async function checkedPath(fs, input, allowMissing = false) {
  const absolute = path.resolve(input);
  const root = path.parse(absolute).root;
  let current = root;
  let missing = false;
  for (const component of absolute.slice(root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, component);
    if (missing) continue;
    try {
      const st = await fs.lstat(current);
      if (st.isSymbolicLink()) invalid();
    } catch (e) {
      if (allowMissing && e?.code === 'ENOENT') { missing = true; continue; }
      throw e;
    }
  }
  if (!missing) {
    const real = await fs.realpath(absolute);
    // Reject aliases, including junction/reparse resolutions not reported as symbolic links.
    if (path.relative(real, absolute) !== '') invalid();
    return real;
  }
  return absolute;
}

async function directory(fs, p) {
  const real = await checkedPath(fs, p);
  if (!(await fs.stat(real)).isDirectory()) invalid();
  return real;
}
async function regular(fs, p) {
  const real = await checkedPath(fs, p);
  if (!(await fs.stat(real)).isFile()) invalid();
  return real;
}

export async function prepareRuntime(input, testDeps = {}) {
  const fs = testDeps.fs ?? defaultFs;
  try {
    const config = validateConfig(input, { requirePins: testDeps.requirePins ?? true, packageRoot: testDeps.packageRoot ?? defaultRoot });
    const platform = testDeps.platform ?? process.platform;
    if (!['win32', 'linux', 'darwin'].includes(platform)) invalid();
    const root = await fs.realpath(testDeps.packageRoot ?? defaultRoot);
    const systemConfig = testDeps.systemConfig ?? (platform === 'win32' ? path.join(path.parse(config.cwd).root, 'etc', 'signal-cli', 'config.json') : '/etc/signal-cli/config.json');
    try { await fs.lstat(systemConfig); invalid(); }
    catch (e) { if (e?.code !== 'ENOENT') throw e; }

    const java = await regular(fs, config.java);
    if (!['java', 'java.exe'].includes(path.basename(java).toLowerCase())) invalid();
    const signalHome = await directory(fs, config.signalHome);
    const profile = await directory(fs, config.profile); // Metadata only; never enumerate it.
    const cwd = await directory(fs, config.cwd);
    const privateDir = await checkedPath(fs, config.privateDir, true);
    const stateDir = await checkedPath(fs, config.stateDir, true);
    if (path.relative(profile + '.pi-signal-state', stateDir) !== '') invalid();
    const globalConfig = await regular(fs, config.globalConfig);
    for (const p of [java, signalHome, profile, cwd, privateDir, stateDir, globalConfig]) if (inside(root, p)) invalid();

    const globalHandle = await fs.open(globalConfig, 'r');
    try {
      const buf = Buffer.alloc(16385);
      let total = 0;
      while (total < buf.length) {
        const { bytesRead } = await globalHandle.read(buf, total, buf.length - total, null);
        if (!bytesRead) break;
        total += bytesRead;
      }
      if (total > 16384 || new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, total)).trim() !== '{}') invalid();
    } finally { await globalHandle.close(); }

    const lib = await directory(fs, path.join(signalHome, 'lib'));
    const jars = [];
    let count = 0;
    const dir = await fs.opendir(lib);
    for await (const entry of dir) {
      if (++count > 256) invalid();
      if (!entry.name.endsWith('.jar')) continue;
      if (!entry.isFile() || entry.isSymbolicLink()) invalid();
      jars.push(await regular(fs, path.join(lib, entry.name)));
    }
    if (!jars.some(p => path.basename(p) === 'signal-cli-0.14.11.jar')) invalid();
    jars.sort();

    let systemRoot;
    if (platform === 'win32') {
      const parent = testDeps.parentEnv ?? process.env;
      if (typeof parent.SystemRoot !== 'string' || !path.isAbsolute(parent.SystemRoot)) invalid();
      systemRoot = await directory(fs, parent.SystemRoot);
      await directory(fs, path.join(systemRoot, 'System32'));
    }
    await fs.mkdir(privateDir, { recursive: true, mode: 0o700 });
    await directory(fs, privateDir);
    const dirs = {};
    for (const name of ['home', 'tmp', 'config', 'data', 'cache', 'appdata', 'localappdata']) {
      const p = path.join(privateDir, name);
      const checked = await checkedPath(fs, p, true);
      if (inside(root, checked)) invalid();
      await fs.mkdir(p, { recursive: true, mode: 0o700 });
      dirs[name] = await directory(fs, p);
    }
    const javaBin = path.dirname(java);
    const env = {
      HOME: dirs.home, USERPROFILE: dirs.home, TMPDIR: dirs.tmp, TMP: dirs.tmp, TEMP: dirs.tmp,
      XDG_CONFIG_HOME: dirs.config, XDG_DATA_HOME: dirs.data, XDG_CACHE_HOME: dirs.cache,
      APPDATA: dirs.appdata, LOCALAPPDATA: dirs.localappdata,
      JAVA_HOME: path.dirname(javaBin), SIGNAL_CLI_CONFIG: globalConfig,
      PATH: platform === 'win32' ? [javaBin, path.join(systemRoot, 'System32'), systemRoot].join(';') : [javaBin, '/usr/bin', '/bin'].join(':'),
    };
    if (platform === 'win32') { env.SystemRoot = systemRoot; env.WINDIR = systemRoot; }
    return { java, baseArgs: ['--enable-native-access=ALL-UNNAMED', `-Duser.home=${dirs.home}`, `-Djava.io.tmpdir=${dirs.tmp}`, '-Dfile.encoding=UTF-8', '-cp', jars.join(platform === 'win32' ? ';' : ':'), 'org.asamk.signal.Main', '-c', profile, '-o', 'json'], env, cwd };
  } catch (e) {
    if (e?.message === 'invalid_binding') throw new Error('invalid_binding');
    invalid();
  }
}
