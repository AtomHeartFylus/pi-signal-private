import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { diagnostic } from './diagnostics.js';
import { isNodeAlias } from '../signal/config.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_LIFETIME = 600000;
const MAX_CLAIMS = 4096;
const fail = code => { throw new Error(code); };
const validId = id => typeof id === 'string' && UUID.test(id);

export function validateEnvelope(raw, now = Date.now()) {
  if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > 16384) fail('invalid_envelope');
  let e;
  try { e = JSON.parse(raw); } catch { fail('invalid_envelope'); }
  if (!e || typeof e !== 'object' || Array.isArray(e)) fail('invalid_envelope');
  const fields = e.kind === 'ask' ? ['v','kind','id','created_at','expires_at','text'] : e.kind === 'reply' ? ['v','kind','id','created_at','expires_at','reply_to','status','text'] : [];
  if (!fields.length || Object.keys(e).length !== fields.length || fields.some(k => !Object.hasOwn(e,k)) || e.v !== 1 || !validId(e.id) || !Number.isSafeInteger(e.created_at) || !Number.isSafeInteger(e.expires_at) || e.created_at > now + 30000 || e.expires_at <= now || e.expires_at <= e.created_at || e.expires_at - e.created_at > MAX_LIFETIME || typeof e.text !== 'string' || e.text.length < 1 || e.text.length > 2000 || (e.kind === 'reply' && (!validId(e.reply_to) || !['done','blocked','needs_input'].includes(e.status)))) fail('invalid_envelope');
  return e;
}

export function createBridge({ transportFactory, stateDir, peers, onInbound, now = Date.now, uuid = randomUUID }) {
  // The transport authenticates the sender; keep its alias out of the inner
  // envelope and snapshot the same allowlist for this bridge generation.
  if (!Array.isArray(peers) || !peers.length) fail('invalid_binding');
  const allowed = new Set(peers);
  if (allowed.size !== peers.length) fail('invalid_binding');
  for (const peer of allowed) if (!isNodeAlias(peer)) fail('invalid_binding');
  const solePeer = peers.length === 1 ? peers[0] : undefined;
  let phase = 'stopped', transport, lock, claims = new Map(), incoming = new Map(), outgoing = new Map(), received = 0, originated = 0, chain = Promise.resolve(), generation = 0, startTask, runIds = new Set();
  let lastDiagnostic, cleanupTask, startupStop, startupClosure, startingActive = false;
  const record = (stage, code) => { lastDiagnostic = diagnostic(stage, code); return lastDiagnostic.code; };
  const queue = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
  const lockPath = path.join(stateDir, 'signal-replay.lock');
  const ledgerPath = path.join(stateDir, 'signal-replay.json');
  const save = async () => {
    const tmp = `${ledgerPath}.${randomUUID()}.tmp`;
    try {
      const file = await open(tmp, 'wx', 0o600);
      try { await file.writeFile(JSON.stringify([...claims])); await file.sync(); } finally { await file.close(); }
      await rename(tmp, ledgerPath);
    } catch { await unlink(tmp).catch(() => {}); fail('ledger_write_failed'); }
  };
  const cleanup = () => {
    if (cleanupTask) return cleanupTask;
    cleanupTask = (async () => {
      incoming.clear(); outgoing.clear();
      if (transport) {
        try { await transport.stop(); } catch {
          if (!(lastDiagnostic?.stage === 'transport' || lastDiagnostic?.code === 'ledger_write_failed')) record('transport', 'stop_unconfirmed');
          return false;
        }
        transport = undefined;
      }
      if (lock) { await lock.close().catch(() => {}); lock = undefined; await unlink(lockPath).catch(() => {}); }
      phase = 'stopped';
      return true;
    })().finally(() => { cleanupTask = undefined; });
    return cleanupTask;
  };
  const receive = (raw, from, gen) => (phase === 'starting' ? startTask.catch(() => {}) : Promise.resolve()).then(() => queue(async () => {
    if (phase !== 'running' || gen !== generation) return;
    if (!allowed.has(from)) { record('inbound', 'invalid_envelope'); return; }
    let e;
    try { e = validateEnvelope(raw, now()); } catch { record('inbound', 'invalid_envelope'); return; }
    for (const [id, expiry] of claims) if (expiry <= now()) claims.delete(id);
    const key = e.id.toLowerCase();
    if (claims.has(key) || runIds.has(key)) { record('inbound', 'replay'); return; }
    if (e.kind === 'ask') { if (received >= 32 || incoming.size >= 32) { record('inbound', 'capacity'); return; } }
    else {
      const pending = outgoing.get(e.reply_to.toLowerCase());
      if (!pending || pending.peer !== from || pending.expiry <= now() || e.expires_at > pending.expiry) { record('inbound', 'correlation'); return; }
    }
    if (claims.size >= MAX_CLAIMS) { record('inbound', 'capacity'); return; }
    // Never rebind a UI-visible request ID during this run, even after its
    // persisted replay claim expires. Per-run ask/reply limits bound this set.
    runIds.add(key);
    claims.set(key, e.expires_at);
    try { await save(); } catch { record('inbound', 'ledger_write_failed'); ++generation; phase = 'stopping'; await cleanup(); return; }
    if (gen !== generation || phase !== 'running') return;
    if (e.kind === 'ask') { received++; incoming.set(key, { peer: from, expiry: e.expires_at }); } else outgoing.delete(e.reply_to.toLowerCase());
    try { await onInbound({ ...e, from }); } catch { /* Claim remains consumed. */ }
  }));
  const closed = (gen, code) => { if (gen !== generation) return; ++generation; const reason = record('transport', code); if (phase === 'starting') { startupClosure = reason; return; } phase = 'stopping'; void queue(cleanup); };
  return {
    start() {
      if (phase !== 'stopped' || startingActive) return Promise.reject(new Error('already_started'));
      phase = 'starting'; startingActive = true; startupStop = undefined; startupClosure = undefined; const gen = ++generation;
      startTask = (async () => { try {
        if (!path.isAbsolute(stateDir)) fail('invalid_profile');
        try { lock = await open(lockPath, 'wx', 0o600); } catch (e) { fail(e.code === 'EEXIST' ? 'profile_locked' : 'invalid_profile'); }
        let file, data;
        try { file = await open(ledgerPath, 'r'); } catch (e) { if (e.code !== 'ENOENT') fail('ledger_read_failed'); }
        if (file) {
          const bytes = Buffer.alloc(1024 * 1024 + 1); let length = 0;
          try {
            while (length < bytes.length) {
              const result = await file.read(bytes, length, bytes.length - length, null);
              if (!result.bytesRead) break;
              length += result.bytesRead;
            }
          } catch { fail('ledger_read_failed'); } finally { await file.close(); }
          if (length > 1024 * 1024) fail('invalid_ledger');
          data = bytes.toString('utf8', 0, length);
        } else data = '[]';
        let entries; try { entries = JSON.parse(data); } catch { fail('invalid_ledger'); }
        if (!Array.isArray(entries) || entries.length > MAX_CLAIMS || entries.some(x => !Array.isArray(x) || x.length !== 2 || !validId(x[0]) || !Number.isSafeInteger(x[1])) || new Set(entries.map(x => x[0].toLowerCase())).size !== entries.length) fail('invalid_ledger');
        claims = new Map(entries.filter(x => x[1] > now()).map(([id, expiry]) => [id.toLowerCase(), expiry]));
        received = originated = 0; incoming.clear(); outgoing.clear(); runIds.clear();
        if (gen !== generation || phase !== 'starting') fail('start_cancelled');
        transport = transportFactory();
        await transport.start((raw, from) => receive(raw, from, gen), code => closed(gen, code));
        if (gen !== generation || phase !== 'starting') fail('start_cancelled');
        phase = 'running';
        return { ok: true, state: phase };
      } catch (e) {
        const code = gen === generation ? record('startup', e?.message) : startupClosure ?? 'start_cancelled';
        ++generation; phase = 'stopping';
        if (startupStop) {
          if (!await startupStop) {
            if (!(lastDiagnostic?.stage === 'transport' || lastDiagnostic?.code === 'ledger_write_failed')) record('transport', 'stop_unconfirmed');
            fail(code);
          }
        }
        await cleanup(); fail(code);
      } finally { startingActive = false; } })();
      return startTask;
    },
    async ask(text, { signal, to = solePeer } = {}) {
      const item = await queue(() => {
        if (phase !== 'running') fail('not_running');
        if (signal?.aborted) fail('cancelled');
        if (to === undefined) fail('peer_required');
        if (!allowed.has(to)) fail('unknown_peer');
        if (originated >= 32 || outgoing.size >= 32) { record('outbound', 'capacity'); fail('ask_limit'); }
        const created_at = now(), id = uuid();
        const e = { v: 1, kind: 'ask', id, created_at, expires_at: created_at + MAX_LIFETIME, text };
        validateEnvelope(JSON.stringify(e), created_at);
        if (runIds.has(id.toLowerCase()) || claims.has(id.toLowerCase())) fail('duplicate_id');
        runIds.add(id.toLowerCase()); originated++; outgoing.set(id.toLowerCase(), { peer: to, expiry: e.expires_at });
        return { e, to, t: transport, gen: generation };
      });
      if (item.gen !== generation || phase !== 'running') { await queue(() => outgoing.delete(item.e.id.toLowerCase())); fail('not_running'); }
      try { await item.t.send(JSON.stringify(item.e), { signal, to: item.to }); }
      catch (e) { await queue(() => outgoing.delete(item.e.id.toLowerCase())); const code = e?.message === 'send_rejected' ? 'send_rejected' : 'send_uncertain'; if (item.gen === generation && phase === 'running') record('outbound', code); fail(code); }
      if (item.gen !== generation) fail('send_uncertain');
      return { ok: true, id: item.e.id, accepted: true };
    },
    async reply(request_id, status, text, { signal } = {}) {
      const item = await queue(() => {
        if (phase !== 'running') fail('not_running');
        if (signal?.aborted) fail('cancelled');
        const key = typeof request_id === 'string' ? request_id.toLowerCase() : '';
        const capability = incoming.get(key);
        const created_at = now();
        if (!capability || capability.expiry <= created_at) { record('outbound', 'invalid_capability'); fail('invalid_capability'); }
        // The requester's clock can be ahead. Respect both independent deadlines.
        const expires_at = Math.min(capability.expiry, created_at + MAX_LIFETIME);
        const id = uuid();
        const e = { v: 1, kind: 'reply', id, created_at, expires_at, reply_to: request_id, status, text };
        validateEnvelope(JSON.stringify(e), created_at);
        if (claims.has(id.toLowerCase()) || runIds.has(id.toLowerCase())) fail('duplicate_id');
        runIds.add(id.toLowerCase()); incoming.delete(key);
        return { e, to: capability.peer, t: transport, gen: generation };
      });
      if (item.gen !== generation || phase !== 'running') fail('not_running');
      try { await item.t.send(JSON.stringify(item.e), { signal, to: item.to }); } catch (e) { const code = e?.message === 'send_rejected' ? 'send_rejected' : 'send_uncertain'; if (item.gen === generation && phase === 'running') record('outbound', code); fail(code); }
      if (item.gen !== generation) fail('send_uncertain');
      return { ok: true, id: item.e.id, accepted: true };
    },
    async stop() {
      if (phase === 'stopped') return { ok: true, state: phase };
      ++generation; phase = 'stopping';
      if (startingActive) {
        // Interrupt start without releasing ownership before start itself has settled.
        if (transport && !startupStop) startupStop = Promise.resolve().then(() => transport.stop()).then(() => true, () => false);
        await startTask.catch(() => {});
      } else await queue(cleanup);
      if (phase !== 'stopped') fail('stop_unconfirmed');
      return { ok: true, state: phase };
    },
    status() { return { state: phase, pendingIncoming: incoming.size, pendingOutgoing: outgoing.size, ...(lastDiagnostic ? { lastDiagnostic: { ...lastDiagnostic } } : {}) }; },
  };
}
