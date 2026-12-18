import test from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { archivePath, parseTarGzip, checkReadmeLinks, checkPrivatePaths, parseArgs, isolatedEnv } from '../../scripts/check-package.mjs';

function entry(name, content = '', type = '0') {
  const data = Buffer.from(content), h = Buffer.alloc(512);
  h.write(name, 0, 'ascii');
  const oct = (offset, width, n) => h.write(n.toString(8).padStart(width - 1, '0') + '\0', offset, 'ascii');
  oct(100, 8, 0o644); oct(108, 8, 0); oct(116, 8, 0); oct(124, 12, data.length); oct(136, 12, 0);
  h.fill(32, 148, 156); h.write(type, 156); h.write('ustar\0', 257); h.write('00', 263);
  oct(148, 8, h.reduce((a, b) => a + b, 0));
  return Buffer.concat([h, data, Buffer.alloc((512 - data.length % 512) % 512)]);
}
const archive = (...entries) => gzipSync(Buffer.concat([...entries, Buffer.alloc(1024)]));

test('rejects home and pilot paths without echoing private input', () => {
  const local = 'D:\\Users\\Sample User\\profile';
  for (const value of [
    local, JSON.stringify({ profile: local }), 'c:/uSeRs/sample', '/Users/sample/.pi',
    '/home/sample/project', '/root/.config', 'file:///Users/Sample User/path',
    'example-pilot', 'C:/Users/YOU-extra/file', '/Users/YOU/example and /Users/sample/file',
  ]) {
    assert.throws(() => checkPrivatePaths(value), { message: 'private path marker' });
  }
  for (const value of ['C:/Users/YOU/SignalBridge', '/Users/YOU/Library/jre/Contents/Home/bin/java', '~/.pi/agent', 'a private development pilot']) {
    assert.doesNotThrow(() => checkPrivatePaths(value));
  }
});

test('valid regular payload and directory', () => {
  const parsed = parseTarGzip(archive(entry('package/docs/', '', '5'), entry('package/docs/a.md', 'hello')));
  assert.equal(parsed.size, 1); assert.equal(parsed.get('docs/a.md').toString(), 'hello');
});
test('rejects traversal, ADS, separators and root escape', () => {
  for (const name of ['package/../x', 'package/a:b', 'package/./x', 'package//x', '/package/x', 'package\\x', 'other/x', 'package/x.']) assert.throws(() => archivePath(name));
});
test('rejects links, PAX, and duplicate paths', () => {
  for (const type of ['1', '2', 'x', 'g', 'L']) assert.throws(() => parseTarGzip(archive(entry('package/a', '', type))));
  assert.throws(() => parseTarGzip(archive(entry('package/a'), entry('package/a'))));
});
test('rejects truncation, checksum corruption, and missing end blocks', () => {
  const valid = entry('package/a', 'body');
  assert.throws(() => parseTarGzip(gzipSync(valid.subarray(0, 511))));
  const corrupt = Buffer.from(valid); corrupt[1] ^= 1;
  assert.throws(() => parseTarGzip(archive(corrupt)));
  assert.throws(() => parseTarGzip(gzipSync(valid)));
  const short = Buffer.from(valid.subarray(0, 512)); short.write('00000002000\0', 124, 'ascii');
  short.fill(32, 148, 156); short.write(short.reduce((a, b) => a + b, 0).toString(8).padStart(7, '0') + '\0', 148, 'ascii');
  assert.throws(() => parseTarGzip(gzipSync(short)));
});
test('enforces compressed and decompressed limits', () => {
  const data = archive(entry('package/a', 'x'.repeat(4096)));
  assert.throws(() => parseTarGzip(data, { maxCompressed: 1 }));
  assert.throws(() => parseTarGzip(data, { maxUnpacked: 1024 }));
});
test('rejects directories outside the payload directory allowlist', () => {
  const allowedDirectories = new Set(['package', 'package/docs']);
  assert.throws(() => parseTarGzip(archive(entry('package/private/', '', '5')), { allowedDirectories }));
  assert.doesNotThrow(() => parseTarGzip(archive(entry('package/docs/', '', '5')), { allowedDirectories }));
});
test('CLI reached through a directory alias must not silently skip validation', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'pi-signal-cli-alias-'));
  try {
    const scripts = fileURLToPath(new URL('../../scripts/', import.meta.url));
    await symlink(scripts, path.join(root, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
    const result = spawnSync(process.execPath, [path.join('alias', 'check-package.mjs')], {
      cwd: root, env: isolatedEnv(root), timeout: 10000, encoding: 'utf8', windowsHide: true,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    assert.equal(result.status, 1);
    assert.deepEqual(JSON.parse(result.stderr), {
      stage: 'failed', reason: 'usage: --host ABSOLUTE_PATH --npm-cli ABSOLUTE_PATH', childStatus: null,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('CLI requires exactly two absolute, distinct options', () => {
  const host = path.resolve('host'), npm = path.resolve('npm-cli.js');
  assert.deepEqual(parseArgs(['--npm-cli', npm, '--host', host]), { 'npm-cli': npm, host });
  for (const args of [[], ['--host', host], ['--host', host, '--host', host], ['--host', 'relative', '--npm-cli', npm], ['--host', host, '--other', npm]]) assert.throws(() => parseArgs(args));
});
test('environment is allowlisted and points to scratch, not inherited secrets', () => {
  const root = path.resolve('scratch');
  const env = isolatedEnv(root, { HOME: 'private', NODE_OPTIONS: '--require evil', OPENAI_API_KEY: 'secret', npm_config_registry: 'remote', SystemRoot: 'windows' });
  assert.equal(env.HOME, path.join(root, 'home')); assert.equal(env.PI_CODING_AGENT_DIR, path.join(root, 'agent'));
  assert.equal(env.SystemRoot, 'windows'); assert.equal(env.npm_config_offline, 'true');
  for (const key of ['NODE_OPTIONS', 'OPENAI_API_KEY', 'npm_config_registry']) assert.equal(env[key], undefined);
});
test('README local targets must exist inside payload', () => {
  const files = new Set(['docs/SECURITY.md', 'README.md']);
  checkReadmeLinks('[security](docs/SECURITY.md#details) [web](https://example.org) [ref][s]\n\n[s]: ./README.md', files);
  for (const s of ['[x](../outside)', '[x](docs/missing.md)', '[x](%2e%2e/private)', '[x](C:/x)', '[x][missing]']) assert.throws(() => checkReadmeLinks(s, files));
});
