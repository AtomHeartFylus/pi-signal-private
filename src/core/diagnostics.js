// Finite categories only: never expose native errors, payloads or account data.
const allowed = {
  startup: new Set(['startup_failed','invalid_profile','profile_locked','invalid_ledger','ledger_read_failed','start_cancelled','spawn_failed','config_not_found','config_override_invalid','invalid_config','invalid_binding','account_missing','account_ambiguous','rpc_timeout','invalid_rpc','not_ready','transport_closed']),
  transport: new Set(['transport_closed','stop_unconfirmed','rpc_timeout','invalid_rpc','pipe_error','message_handler_failed']),
  inbound: new Set(['delivery_failed','invalid_envelope','replay','correlation','capacity','ledger_write_failed']),
  outbound: new Set(['invalid_capability','capacity','send_rejected','send_uncertain']),
};
const fallback = { startup: 'startup_failed', transport: 'transport_closed', inbound: 'invalid_envelope', outbound: 'send_uncertain' };
export function diagnostic(stage, code) {
  if (!Object.hasOwn(allowed, stage)) return undefined;
  return { stage, code: allowed[stage].has(code) ? code : fallback[stage] };
}
