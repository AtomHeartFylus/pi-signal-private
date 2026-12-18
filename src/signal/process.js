import { spawn as nodeSpawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { TextDecoder } from 'node:util';

const MAX_FRAME = 262144;
const MAX_COMMAND = 65536;
const METHODS = new Set(['subscribeReceive', 'unsubscribeReceive', 'send']);
const error = code => Object.assign(new Error(code), { code });
const launch = (runtime, tailArgs, spawn) => spawn(runtime.java, [...runtime.baseArgs, ...tailArgs], {
  env: runtime.env, cwd: runtime.cwd, shell: false,
  stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
});
const notify = (fn, value) => { try { fn?.(value); } catch { /* application callback is not a process diagnostic */ } };

// Own the handle until its actual close event, regardless of kill's return value.
function owner(child, { killGraceMs = 1000, onClose } = {}) {
  let closed = false, closing = false, timer;
  let resolveClosed;
  const closedPromise = new Promise(resolve => { resolveClosed = resolve; });
  const kill = sig => { try { child.kill(sig); } catch { /* still owned */ } };
  child.once('close', (code, sig) => {
    closed = true;
    if (timer) clearTimeout(timer);
    notify(onClose, { code, signal: sig });
    resolveClosed();
  });
  return {
    close() {
      if (!closing && !closed) {
        closing = true;
        // Give EOF a chance to let the SDK flush/close normally, especially on
        // Windows where SIGTERM is forceful. Arm before end/kill for sync close.
        timer = setTimeout(() => {
          if (closed) return;
          kill('SIGTERM');
          if (!closed) timer = setTimeout(() => { if (!closed) kill('SIGKILL'); }, killGraceMs);
        }, killGraceMs);
        try { child.stdin.end(); } catch { /* still owned until real close */ }
      }
      return closedPromise;
    },
    isClosed: () => closed,
  };
}

export async function runJsonCommand(runtime, tailArgs, { spawn = nodeSpawn, signal, timeoutMs = 10000, killGraceMs = 1000 } = {}) {
  if (signal?.aborted) throw error('aborted');
  let child;
  try { child = launch(runtime, tailArgs, spawn); } catch { throw error('spawn_failed'); }
  let failure, size = 0;
  const chunks = [], listeners = [];
  const listen = (target, event, fn) => { target.on(event, fn); listeners.push([target, event, fn]); };
  const owned = owner(child, { killGraceMs });
  const fail = code => { if (!failure) failure = code; void owned.close(); };
  const abort = () => fail('aborted');
  signal?.addEventListener('abort', abort, { once: true });
  // Recheck because custom spawn implementations may synchronously trigger abort.
  if (signal?.aborted) abort();
  const timer = setTimeout(() => fail('timeout'), timeoutMs);
  listen(child.stderr, 'data', () => {});
  listen(child.stderr, 'error', () => fail('pipe_fault'));
  listen(child.stdin, 'error', () => fail('pipe_fault'));
  listen(child.stdout, 'error', () => fail('pipe_fault'));
  listen(child, 'error', () => fail('process_fault'));
  listen(child.stdout, 'data', chunk => {
    if (failure) return;
    size += chunk.length;
    if (size > MAX_COMMAND) return fail('output_too_large');
    chunks.push(Buffer.from(chunk));
  });
  let exitCode;
  child.once('close', code => { exitCode = code; });
  try { child.stdin.end(); } catch { fail('pipe_fault'); }
  await new Promise(resolve => child.once('close', resolve));
  clearTimeout(timer);
  signal?.removeEventListener('abort', abort);
  for (const [target, event, fn] of listeners) target.removeListener(event, fn);
  if (failure) throw error(failure);
  if (exitCode !== 0) throw error('exit_nonzero');
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { throw error('invalid_json'); }
}

export function createRpcProcess(runtime, tailArgs, { spawn = nodeSpawn, onNotification, onFault, onClose, requestTimeoutMs = 10000, killGraceMs = 1000, uuid = randomUUID } = {}) {
  let child;
  try { child = launch(runtime, tailArgs, spawn); } catch { throw error('spawn_failed'); }
  const pending = new Map();
  const listeners = [];
  const listen = (target, event, fn) => { target.on(event, fn); listeners.push([target, event, fn]); };
  let accepting = true, faulted = false, buffer = Buffer.alloc(0);
  const rejectAll = code => {
    for (const entry of pending.values()) { entry.cleanup(); entry.reject(error(code)); }
    pending.clear();
  };
  const owned = owner(child, { killGraceMs, onClose: () => {
    accepting = false;
    rejectAll('process_closed');
    buffer = Buffer.alloc(0);
    for (const [target, event, fn] of listeners) target.removeListener(event, fn);
    listeners.length = 0;
    notify(onClose);
  } });
  const fault = code => {
    if (faulted || owned.isClosed()) return;
    faulted = true; accepting = false;
    rejectAll(code);
    notify(onFault, code);
    void owned.close();
  };
  listen(child, 'error', () => fault('process_fault'));
  listen(child.stderr, 'data', () => {});
  listen(child.stderr, 'error', () => fault('pipe_fault'));
  listen(child.stdin, 'error', () => fault('pipe_fault'));
  listen(child.stdout, 'error', () => fault('pipe_fault'));
  const frame = bytes => {
    let msg;
    try { msg = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { fault('invalid_frame'); return; }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0') return fault('invalid_frame');
    if (typeof msg.method === 'string' && !Object.hasOwn(msg, 'id')) {
      if (!Object.hasOwn(msg, 'params')) return fault('invalid_frame');
      notify(onNotification, msg); return;
    }
    if (typeof msg.id !== 'string' || (Object.hasOwn(msg, 'result') === Object.hasOwn(msg, 'error'))) return fault('invalid_frame');
    const item = pending.get(msg.id);
    if (!item) return; // expired or unknown ID
    pending.delete(msg.id); item.cleanup();
    if (Object.hasOwn(msg, 'error')) item.reject(error('rpc_error'));
    else item.resolve(msg.result);
  };
  listen(child.stdout, 'data', chunk => {
    if (!accepting) return;
    const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    let start = 0;
    for (let i = 0; i < data.length; i++) {
      if (data[i] !== 10) continue;
      const part = data.subarray(start, i);
      if (buffer.length + part.length > MAX_FRAME) return fault('frame_too_large');
      const combined = buffer.length ? Buffer.concat([buffer, part]) : part;
      buffer = Buffer.alloc(0);
      frame(combined.length && combined[combined.length - 1] === 13 ? combined.subarray(0, -1) : combined);
      if (!accepting) return;
      start = i + 1;
    }
    const rest = data.subarray(start);
    if (buffer.length + rest.length > MAX_FRAME) return fault('frame_too_large');
    if (rest.length) buffer = Buffer.concat([buffer, rest]);
  });
  listen(child.stdout, 'end', () => { if (accepting && buffer.length) fault('invalid_frame'); });
  return {
    request(method, params, { signal } = {}) {
      if (!accepting) return Promise.reject(error('process_closed'));
      if (!METHODS.has(method)) return Promise.reject(error('method_not_allowed'));
      if (signal?.aborted) return Promise.reject(error('aborted'));
      if (pending.size >= 32) return Promise.reject(error('pending_limit'));
      let id, line;
      try {
        id = uuid();
        if (typeof id !== 'string' || pending.has(id)) throw error('id_failure');
        line = JSON.stringify({ jsonrpc: '2.0', method, params, id }) + '\n';
        if (Buffer.byteLength(line) > MAX_FRAME) return Promise.reject(error('request_too_large'));
      } catch { return Promise.reject(error('request_invalid')); }
      return new Promise((resolve, reject) => {
        let timer;
        const cleanup = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); };
        const cancel = code => { if (!pending.delete(id)) return; cleanup(); reject(error(code)); };
        const abort = () => cancel('aborted');
        pending.set(id, { resolve, reject, cleanup });
        signal?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => cancel('request_timeout'), requestTimeoutMs);
        if (signal?.aborted) { abort(); return; }
        try { child.stdin.write(line); } catch { cancel('pipe_fault'); fault('pipe_fault'); }
      });
    },
    close() { accepting = false; rejectAll('process_closed'); return owned.close(); },
    isClosed: owned.isClosed,
  };
}
