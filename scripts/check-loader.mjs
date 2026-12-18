import assert from 'node:assert/strict';
import { mkdtemp, rm, access, realpath, readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const at = process.argv.indexOf('--host');
const host = at >= 0 ? process.argv[at + 1] : process.env.PI_HOST_ROOT;
if (!host) { console.error('Supply --host <installed Pi directory>.'); process.exitCode = 2; }
else {
  const scratch = await mkdtemp(join(tmpdir(), 'pi-signal-loader-'));
  const variables = ['HOME', 'USERPROFILE', 'PI_CODING_AGENT_DIR', 'PI_SIGNAL_CONFIG'];
  const saved = new Map(variables.map(n => [n, process.env[n]]));
  try {
    process.env.HOME = process.env.USERPROFILE = scratch;
    process.env.PI_CODING_AGENT_DIR = join(scratch, 'empty-agent');
    process.env.PI_SIGNAL_CONFIG = join(scratch, 'must-remain-absent.json');
    const { discoverAndLoadExtensions } = await import(pathToFileURL(join(resolve(host), 'dist/core/extensions/loader.js')).href);
    const loaded = await discoverAndLoadExtensions([project], scratch, process.env.PI_CODING_AGENT_DIR);
    assert.deepEqual(loaded.errors, []);
    assert.equal(loaded.extensions.length, 1);
    const ext = loaded.extensions[0];
    const expected = join(project, 'extensions/signal.ts');
    assert.equal(await realpath(ext.resolvedPath), await realpath(expected));
    assert.deepEqual([...ext.commands.keys()], ['signal']);
    assert.deepEqual([...ext.tools.keys()], ['signal_ask', 'signal_peers', 'signal_reply']);
    assert(!ext.handlers.has('agent_end')); assert(!ext.handlers.has('tool_result'));
    const ctx = { hasUI: true, mode: 'tui', ui: { notify() {} } };
    await ext.commands.get('signal').handler('status', ctx);
    for (const [name, params] of [['signal_ask', { text: 'synthetic' }], ['signal_peers', {}], ['signal_reply', { request_id: '11111111-1111-4111-8111-111111111111', status: 'done', text: 'synthetic' }]]) {
      const output = await ext.tools.get(name).definition.execute('loader-offline', params, new AbortController().signal, undefined, ctx);
      assert.equal(output.isError, true); assert.equal(output.details.code, 'not_running');
    }
    for (const event of ['session_start', 'session_shutdown']) for (const fn of ext.handlers.get(event)) await fn({}, ctx);
    await assert.rejects(access(process.env.PI_SIGNAL_CONFIG), { code: 'ENOENT' });
    console.log(JSON.stringify({ check: 'actual-pi-loader', hostVersion: JSON.parse(await readFile(join(host, 'package.json'), 'utf8')).version, packageDiscovery: true, entrySha256: createHash('sha256').update(await readFile(expected)).digest('hex'), stoppedTools: 3, configCreated: false, modelCalls: 0, transportStarts: 0 }));
  } finally {
    for (const [n, value] of saved) { if (value === undefined) delete process.env[n]; else process.env[n] = value; }
    await rm(scratch, { recursive: true, force: true });
  }
}
