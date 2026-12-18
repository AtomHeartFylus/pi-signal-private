import { isNodeAlias } from './config.js';

// Signal v4 envelope. These functions never expose native event metadata.
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const bytes = value => Buffer.byteLength(value, 'utf8');
const route = (from, to) => isNodeAlias(from) && isNodeAlias(to) && from !== to;
const exact = (obj, keys) => object(obj) && Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
const text = s => typeof s === 'string' && s.isWellFormed();
const absent = x => x == null;

function inner(raw) {
  if (!text(raw) || bytes(raw) > 16384) throw new Error('invalid_inner');
  let value;
  try { value = JSON.parse(raw); } catch { throw new Error('invalid_inner'); }
  if (!object(value) || value.v !== 1) throw new Error('invalid_inner');
  return value;
}

export function wrapInner(raw, from, to) {
  if (!route(from, to)) throw new Error('invalid_route');
  const payload = inner(raw);
  const result = JSON.stringify({v: 4, from, to, payload});
  if (bytes(result) > 18432) throw new Error('invalid_outer');
  return result;
}

// The parsed alias is only a claim until filterReceive binds it to sourceDevice.
export function unwrapOuter(raw, node) {
  if (!isNodeAlias(node) || !text(raw) || bytes(raw) > 18432) return null;
  let value;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!exact(value, ['v', 'from', 'to', 'payload']) || value.v !== 4 || value.to !== node || !route(value.from, value.to) || !object(value.payload)) return null;
  const result = JSON.stringify(value.payload);
  try { inner(result); } catch { return null; }
  return {raw: result, from: value.from};
}

// Only the documented sync transcript is admitted. Unknown data fields fail closed.
const emptyLists = ['mentions', 'previews', 'attachments', 'contacts', 'textStyles'];
const emptyObjects = ['groupCallUpdate', 'reaction', 'quote', 'payment', 'sticker', 'remoteDelete', 'pollCreate', 'pollVote', 'pollTerminate', 'groupInfo', 'storyContext', 'pinMessage', 'unpinMessage', 'adminDelete', 'editMessage'];
const sentAllowed = new Set(['destination', 'destinationNumber', 'destinationUuid', 'timestamp', 'message', 'expiresInSeconds', 'isExpirationUpdate', 'viewOnce', 'isEndSession', 'isProfileKeyUpdate', 'hasProfileKey', ...emptyLists, ...emptyObjects]);
const flags = ['isExpirationUpdate', 'viewOnce', 'isEndSession', 'isProfileKeyUpdate'];
const otherBodies = ['dataMessage', 'editMessage', 'storyMessage', 'callMessage', 'receiptMessage', 'typingMessage'];
const otherSync = ['sentStoryMessage', 'blockedNumbers', 'blockedGroupIds', 'readMessages', 'type'];
const syncAllowed = new Set(['sentMessage', ...otherSync]);
const envelopeAllowed = new Set(['source', 'sourceNumber', 'sourceUuid', 'sourceName', 'sourceDevice', 'timestamp', 'serverReceivedTimestamp', 'serverDeliveredTimestamp', 'isUnidentifiedSender', 'syncMessage', ...otherBodies]);
export function filterReceive(notification, {subscription, selector, aci, number, node, peers}) {
  if (!Number.isSafeInteger(subscription) || subscription < 0 || typeof selector !== 'string' || typeof aci !== 'string' || !isNodeAlias(node) || !object(peers)) return null;
  if (!exact(notification, ['jsonrpc', 'method', 'params']) || notification.jsonrpc !== '2.0' || notification.method !== 'receive') return null;
  const p = notification.params;
  if (!exact(p, ['subscription', 'result']) || p.subscription !== subscription || !object(p.result)) return null;
  const r = p.result;
  if (Object.keys(r).some(k => k !== 'account' && k !== 'envelope' && k !== 'exception') || !Object.hasOwn(r, 'account') || r.account !== selector || !absent(r.exception) || !Object.hasOwn(r, 'envelope') || !object(r.envelope)) return null;
  const e = r.envelope;
  if (Object.keys(e).some(k => !envelopeAllowed.has(k)) || !Object.hasOwn(e, 'sourceUuid') || e.sourceUuid !== aci || (!absent(e.sourceNumber) && e.sourceNumber !== number)) return null;
  if (!Object.hasOwn(e, 'sourceDevice') || !Number.isSafeInteger(e.sourceDevice) || e.sourceDevice <= 0) return null;
  if (otherBodies.some(k => !absent(e[k])) || !Object.hasOwn(e, 'syncMessage') || !object(e.syncMessage)) return null;
  const sync = e.syncMessage;
  if (Object.keys(sync).some(k => !syncAllowed.has(k)) || otherSync.some(k => !absent(sync[k])) || !Object.hasOwn(sync, 'sentMessage') || !object(sync.sentMessage)) return null;
  const s = sync.sentMessage;
  if (Object.keys(s).some(k => !sentAllowed.has(k))) return null;
  if (flags.some(k => !absent(s[k]) && s[k] !== false)) return null;
  // Producer exposes presence only, never key bytes; ordinary text may carry it.
  if (!absent(s.hasProfileKey) && typeof s.hasProfileKey !== 'boolean') return null;
  if (emptyObjects.some(k => !absent(s[k])) || emptyLists.some(k => !absent(s[k]) && (!Array.isArray(s[k]) || s[k].length !== 0))) return null;
  if (!absent(s.expiresInSeconds) && (!Number.isSafeInteger(s.expiresInSeconds) || s.expiresInSeconds < 0)) return null;
  const hasUuid = Object.hasOwn(s, 'destinationUuid') && !absent(s.destinationUuid);
  const hasNumber = Object.hasOwn(s, 'destinationNumber') && !absent(s.destinationNumber);
  if ((!hasUuid && !hasNumber) || (hasUuid && s.destinationUuid !== aci) || (hasNumber && (number == null || s.destinationNumber !== number))) return null;
  if (!Object.hasOwn(s, 'message')) return null;
  const message = unwrapOuter(s.message, node);
  if (!message || !Object.hasOwn(peers, message.from)) return null;
  const peer = peers[message.from];
  if (!object(peer) || !Object.hasOwn(peer, 'deviceId') || peer.deviceId !== e.sourceDevice) return null;
  return message;
}
