import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { prepareRuntime } from '../src/signal/runtime.js';
import { runJsonCommand, createRpcProcess } from '../src/signal/process.js';

// Explicit public runtime paths, never a real profile or account config. No CLI
// mode can replace the fresh profile with an authenticated one.
const args = process.argv.slice(2);
const get = key => { const i = args.indexOf(key); return i >= 0 ? args[i + 1] : undefined; };
const java = get('--java'), signalHome = get('--signal-home');
if (!java || !signalHome || args.length !== 4 || !path.isAbsolute(java) || !path.isAbsolute(signalHome)) {
  console.error('Supply --java <absolute Java executable> --signal-home <public Signal release directory>.'); process.exitCode = 2;
} else {
  const scratch = await mkdtemp(path.join(tmpdir(), 'pi-signal-empty-runtime-'));
  const closes = []; let stage = 'runtime_prepare', rpc;
  const observedSpawn = (...a) => { const child = spawn(...a); child.once('close', (code, signal) => closes.push({ code, signal })); return child; };
  try {
    const profile = path.join(scratch, 'fresh-empty-profile');
    const globalConfig = path.join(scratch, 'global-config.json');
    await mkdir(profile); await writeFile(globalConfig, '{}', { flag: 'wx', mode: 0o600 });
    const runtime = await prepareRuntime({ v: 3, node: 'desk', peers: { laptop: { deviceId: 3 } }, java, signalHome, profile, privateDir: path.join(scratch, 'private'), globalConfig, cwd: scratch, stateDir: profile + '.pi-signal-state', selfDevice: 2 });
    stage = 'empty_list_accounts';
    const accounts = await runJsonCommand(runtime, ['listAccounts'], { spawn: observedSpawn, timeoutMs: 20000 });
    if (!Array.isArray(accounts) || accounts.length !== 0 || closes[0]?.code !== 0) throw Error('empty_profile_expected');
    stage = 'empty_json_rpc';
    rpc = createRpcProcess(runtime, ['jsonRpc', '--receive-mode', 'manual', '--ignore-attachments', '--ignore-stories', '--ignore-avatars', '--ignore-stickers'], { spawn: observedSpawn, requestTimeoutMs: 15000 });
    let outcome;
    try {
      const id = await rpc.request('subscribeReceive', {});
      if (!Number.isSafeInteger(id) || id < 0) throw Error('invalid_subscription');
      outcome = 'subscription_integer';
      await rpc.request('unsubscribeReceive', { subscription: id });
    } catch (e) { if (e?.code !== 'rpc_error') throw Error('rpc_failed'); outcome = 'expected_no_account_rpc_error'; }
    await rpc.close(); rpc = undefined;
    if (closes.length !== 2) throw Error('closure_unconfirmed');
    console.log(JSON.stringify({ check: 'actual-signal-empty-runtime', profile: 'fresh-empty-only', listAccountsEmpty: true, rpcOutcome: outcome, nativeCloses: closes, networkAccounts: 0, messagesSent: 0, authenticatedProfilesOpened: 0 }));
  } catch { console.error(JSON.stringify({ check: 'actual-signal-empty-runtime', result: 'failed', stage })); process.exitCode = 1; }
  finally {
    if (rpc) await rpc.close(); // Real closure required before cleanup; no hidden survivor.
    await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}
