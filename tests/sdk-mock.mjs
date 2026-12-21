const data = new Map();
export const calls = [];
let member = { status: 'left' };
let membershipError = null;
let consistentReadLimit = Infinity;
let consistentReadCount = 0;
const staleReads = new Map();
function validValue(value, root = true) {
  if (value === undefined || (root && value === null) || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint' || (typeof value === 'number' && !Number.isFinite(value))) throw new TypeError('Invalid KV value');
  if (value && typeof value === 'object') for (const v of Object.values(value)) validValue(v, false);
}
export function setConsistentReadLimit(limit) { consistentReadLimit = limit; consistentReadCount = 0; }
export function consistentReads() { return consistentReadCount; }
export function staleReadOnce(key, value) { staleReads.set(key, clone(value)); }

const clone = (value) => value === undefined || value === null ? null : structuredClone(value);
const equal = (left, right) => JSON.stringify(left) === JSON.stringify(right);

export const kv = {
  async get(key, options = {}) {
    if (options.consistent && ++consistentReadCount > consistentReadLimit) throw Object.assign(new Error('consistent reads limited'), { type: 'RATE_LIMITED', parameters: { retry_after: 1 } });
    if (!options.consistent && staleReads.has(key)) { const stale = staleReads.get(key); staleReads.delete(key); return clone(stale); }
    return data.has(key) ? clone(data.get(key)) : null;
  },
  async entries({ prefix = '', limit = 100, cursor } = {}) { const items = [...data.entries()].filter(([key]) => key.startsWith(prefix)).sort(([a], [b]) => a.localeCompare(b)); const start = cursor ? Number(cursor) : 0; const page = items.slice(start, start + limit); return { entries: clone(page), cursor: start + limit < items.length ? String(start + limit) : null }; },
  async set(key, value) { validValue(value); data.set(key, clone(value)); return true; },
  async add(key, value) { validValue(value); if (data.has(key)) return false; data.set(key, clone(value)); return true; },
  async compareAndSwap(key, expected, value) {
    validValue(value);
    const current = data.has(key) ? clone(data.get(key)) : null;
    if (!equal(current, expected)) return { ok: false, value: current };
    data.set(key, clone(value)); return { ok: true, value: clone(value) };
  },
};

export const api = {
  async getChatMember(params) {
    calls.push({ method: 'getChatMember', params });
    if (membershipError) throw membershipError;
    return clone(member);
  },
  async createInvoiceLink(params) { calls.push({ method: 'createInvoiceLink', params }); return 'https://t.me/invoice/mock'; },
  async answerPreCheckoutQuery(params) { calls.push({ method: 'answerPreCheckoutQuery', params }); return true; },
  async sendMessage(params) { calls.push({ method: 'sendMessage', params }); return { message_id: 1 }; },
};

export class EndpointError extends Error {
  constructor(message, parameters = {}) { super(message); this.parameters = parameters; }
}

export function reset() { data.clear(); calls.length = 0; member = { status: 'left' }; membershipError = null; consistentReadLimit = Infinity; consistentReadCount = 0; staleReads.clear(); }
export function setMember(status, isMember) { member = { status, ...(isMember === undefined ? {} : { is_member: isMember }) }; }
export function setMembershipError(value) { membershipError = value; }
