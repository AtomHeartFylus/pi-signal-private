import { validateConfig } from './config.js';
import { prepareRuntime } from './runtime.js';
import { runJsonCommand, createRpcProcess } from './process.js';
import { wrapInner, filterReceive } from './wire.js';

const err = code => new Error(code);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const e164 = /^\+[1-9][0-9]{1,14}$/;
function ownAccount(value) {
  if (!Array.isArray(value) || value.length === 0) throw err('account_missing');
  if (value.length !== 1) throw err('account_ambiguous');
  const a = value[0];
  if (!a || typeof a !== 'object' || typeof a.aci !== 'string' || !uuid.test(a.aci) || (a.number != null && (typeof a.number !== 'string' || !e164.test(a.number)))) throw err('invalid_binding');
  return { aci: a.aci, number: a.number ?? null, selector: a.number ?? a.aci };
}
const startupCode = e => {
  const code = e?.message;
  if (['account_missing', 'account_ambiguous', 'invalid_binding', 'invalid_config', 'spawn_failed', 'start_cancelled', 'invalid_rpc', 'rpc_timeout', 'transport_closed'].includes(code)) return code;
  if (['timeout', 'request_timeout'].includes(code)) return 'rpc_timeout';
  if (['invalid_json', 'invalid_frame', 'frame_too_large', 'rpc_error', 'output_too_large'].includes(code)) return 'invalid_rpc';
  return 'startup_failed';
};
const faultCode = code => ['invalid_frame', 'frame_too_large', 'rpc_error'].includes(code) ? 'invalid_rpc' : code === 'request_timeout' ? 'rpc_timeout' : 'transport_closed';

// Native/FS effects begin at start only. Test dependencies are not configuration
// properties or model arguments. They cannot select a recipient in production.
export function createSignalTransport(input, dependencies = {}) {
  const config = validateConfig(input, dependencies.configOptions);
  const build = dependencies.prepareRuntime ?? prepareRuntime;
  const query = dependencies.runJsonCommand ?? runJsonCommand;
  const connect = dependencies.createRpcProcess ?? createRpcProcess;
  let phase = 'stopped', generation = 0, client, account, subscription;
  let startTask, stopTask, controller, callback, closeCallback, deliveredClose = false;
  let queued = [], draining = false, fault;
  const isCurrent = gen => gen === generation && phase !== 'stopping' && phase !== 'stopped';
  const receive = value => filterReceive(value, { ...account, subscription, node: config.node, peers: config.peers });
  const signalClosed = code => {
    if (deliveredClose || phase !== 'running') return;
    deliveredClose = true;
    try { closeCallback?.(code); } catch { /* No SDK content escapes. */ }
  };
  const drain = async gen => {
    if (draining || phase !== 'running') return;
    draining = true;
    try {
      while (isCurrent(gen) && queued.length) {
        const { raw, from } = queued.shift();
        try { await callback(raw, from); } catch { fault = 'message_handler_failed'; signalClosed(fault); break; }
      }
    } finally { draining = false; }
  };
  const notification = (value, gen) => {
    if (!isCurrent(gen)) return;
    // During subscription setup retain at most 32 bounded native notifications.
    // After that only validated app text enters the queue, not unrelated data.
    if (phase === 'starting') {
      if (queued.length >= 32) { fault = 'invalid_rpc'; void client?.close(); return; }
      queued.push(value); return;
    }
    const message = receive(value);
    if (message === null) return;
    if (queued.length >= 32) { fault = 'invalid_rpc'; signalClosed(fault); void client?.close(); return; }
    queued.push(message); void drain(gen);
  };
  return {
    start(onMessage, onClose) {
      if (phase !== 'stopped' || startTask) return Promise.reject(err('already_started'));
      phase = 'starting'; const gen = ++generation;
      callback = onMessage; closeCallback = onClose; deliveredClose = false; fault = undefined; queued = []; subscription = undefined;
      controller = new AbortController();
      startTask = Promise.resolve().then(async () => {
        try {
          if (!isCurrent(gen)) throw err('start_cancelled');
          const runtime = await build(config);
          if (!isCurrent(gen)) throw err('start_cancelled');
          account = ownAccount(await query(runtime, ['listAccounts'], { signal: controller.signal }));
          if (!isCurrent(gen)) throw err('start_cancelled');
          client = connect(runtime, ['-a', account.selector, 'jsonRpc', '--receive-mode', 'manual', '--ignore-attachments', '--ignore-stories', '--ignore-avatars', '--ignore-stickers'], {
            onNotification: value => notification(value, gen),
            onFault: code => { fault = faultCode(code); signalClosed(fault); },
            onClose: () => { if (isCurrent(gen)) { fault ??= 'transport_closed'; signalClosed(fault); } },
          });
          subscription = await client.request('subscribeReceive', {});
          if (!Number.isSafeInteger(subscription) || subscription < 0 || fault || client.isClosed()) throw err('invalid_rpc');
          if (!isCurrent(gen)) throw err('start_cancelled');
          const early = queued; queued = [];
          for (const value of early) {
            const message = receive(value);
            if (message !== null) queued.push(message);
          }
          phase = 'running';
          // Do not await callback: the core may still await its own startTask.
          void drain(gen);
        } catch (e) {
          const reason = startupCode(fault ? err(fault) : e);
          queued = [];
          if (client) await client.close(); // actual close, never a manufactured stop
          if (gen === generation) { client = undefined; account = undefined; phase = 'stopped'; }
          throw err(gen === generation ? reason : 'start_cancelled');
        } finally { startTask = undefined; }
      });
      return startTask;
    },
    async send(raw, { signal, to } = {}) {
      if (phase !== 'running' || !client || client.isClosed()) throw err('send_rejected');
      if (signal?.aborted || typeof to !== 'string' || !Object.hasOwn(config.peers, to)) throw err('send_rejected');
      let message;
      try { message = wrapInner(raw, config.node, to); } catch { throw err('send_rejected'); }
      const gen = generation;
      try {
        const value = await client.request('send', { noteToSelf: true, message }, { signal });
        if (gen !== generation || phase !== 'running' || !value || !Number.isSafeInteger(value.timestamp) || value.timestamp <= 0 || !Array.isArray(value.results) || !value.results.every(r => r?.type === 'SUCCESS')) throw err('send_uncertain');
      } catch { throw err('send_uncertain'); }
    },
    stop() {
      if (stopTask) return stopTask;
      if (phase === 'stopped' && !startTask) return Promise.resolve();
      phase = 'stopping'; ++generation; queued = []; controller?.abort();
      stopTask = (async () => {
        if (client) {
          if (subscription !== undefined && !client.isClosed()) {
            let timer;
            try { await Promise.race([client.request('unsubscribeReceive', { subscription }), new Promise(resolve => { timer = setTimeout(resolve, 500); })]); }
            catch { /* Best effort only; close still must be confirmed. */ }
            finally { clearTimeout(timer); }
          }
          await client.close();
        }
        await startTask?.catch(() => {});
        // Defensive reconfirmation: never discard a late startup handle.
        if (client) await client.close();
        client = account = subscription = undefined; callback = closeCallback = undefined;
        queued = []; phase = 'stopped';
      })().finally(() => { stopTask = undefined; });
      return stopTask;
    },
  };
}

// Human-operated setup only: local SDK identifiers stay private. Known labels are
// hints to assist explicit pinning, not authentication or automatic node selection.
export async function inspectDeviceCandidates(config, dependencies = {}) {
  config = validateConfig(config, { ...dependencies.configOptions, requirePins: false });
  if (!Object.hasOwn(config, 'deviceLabels')) throw err('invalid_config');
  const runtime = await (dependencies.prepareRuntime ?? prepareRuntime)(config, { requirePins: false });
  const query = dependencies.runJsonCommand ?? runJsonCommand;
  const own = ownAccount(await query(runtime, ['listAccounts']));
  const devices = await query(runtime, ['-a', own.selector, 'listDevices']);
  if (!Array.isArray(devices) || devices.length > 128) throw err('invalid_binding');
  return Object.fromEntries([config.node, ...Object.keys(config.peers)].map(alias => {
    const matches = devices.filter(d => d?.name === config.deviceLabels[alias]);
    if (matches.length !== 1) throw err('invalid_binding');
    const { id } = matches[0];
    if (!Number.isSafeInteger(id) || id <= 0 || devices.filter(d => d?.id === id).length !== 1) throw err('invalid_binding');
    return [alias, id];
  }));
}
