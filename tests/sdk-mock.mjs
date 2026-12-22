const data = new Map();
const database = new Map();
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
  async delete(key) { return data.delete(key); },
};

function paramsOf(params = {}) {
  return Object.fromEntries(Object.entries(params).map(([key, value]) => [key.replace(/^:/, ''), value]));
}

export const db = {
  async get(query, params = {}) {
    const values = paramsOf(params);
    if (query.includes('SELECT value, expires_at')) {
      if (staleReads.has(values.key)) {
        const stale = staleReads.get(values.key);
        staleReads.delete(values.key);
        return stale === null ? null : { value: JSON.stringify(stale), expires_at: null };
      }
      const row = database.get(values.key);
      return row ? { value: row.value, expires_at: row.expires_at } : null;
    }
    if (query.includes('SELECT value FROM app_storage')) {
      const row = database.get(values.key);
      return row ? { value: row.value } : null;
    }
    throw new Error(`Unsupported mock db.get query: ${query}`);
  },
  async all(query, params = {}) {
    const values = paramsOf(params);
    if (!query.includes('SELECT key, value FROM app_storage')) throw new Error(`Unsupported mock db.all query: ${query}`);
    const rows = [...database.entries()]
      .filter(([key, row]) =>
        key.slice(0, values.prefixLength) === values.prefix &&
        (values.cursor === null || key > values.cursor) &&
        (row.expires_at === null || row.expires_at > values.now),
      )
      .sort(([left], [right]) => left.localeCompare(right))
      .slice(0, values.pageLimit)
      .map(([key, row]) => ({ key, value: row.value }));
    return structuredClone(rows);
  },
  async run(query, params = {}) {
    const values = paramsOf(params);
    if (query.includes('DELETE FROM app_storage')) {
      const row = database.get(values.key);
      if (row && row.expires_at !== null && row.expires_at <= values.now) {
        database.delete(values.key);
        return { rowsAffected: 1, lastInsertRowid: 0 };
      }
      return { rowsAffected: 0, lastInsertRowid: 0 };
    }
    if (query.includes('UPDATE app_storage SET value')) {
      const row = database.get(values.key);
      if (row && row.value === values.expected && (row.expires_at === null || row.expires_at > values.now)) {
        database.set(values.key, { value: values.value, expires_at: values.expires });
        return { rowsAffected: 1, lastInsertRowid: 0 };
      }
      return { rowsAffected: 0, lastInsertRowid: 0 };
    }
    if (query.includes('INSERT INTO app_storage')) {
      const existing = database.get(values.key);
      if (existing && query.includes('DO NOTHING')) return { rowsAffected: 0, lastInsertRowid: 0 };
      if (existing && query.includes('DO UPDATE SET value = excluded.value')) {
        database.set(values.key, { value: values.value, expires_at: values.expires ?? null });
        return { rowsAffected: 1, lastInsertRowid: 0 };
      }
      if (existing && query.includes('WHERE app_storage')) {
        if (existing.expires_at === null || existing.expires_at > values.now) return { rowsAffected: 0, lastInsertRowid: 0 };
      } else if (existing) {
        return { rowsAffected: 0, lastInsertRowid: 0 };
      }
      database.set(values.key, { value: values.value, expires_at: values.expires ?? null });
      return { rowsAffected: 1, lastInsertRowid: 0 };
    }
    throw new Error(`Unsupported mock db.run query: ${query}`);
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

export function reset() { data.clear(); database.clear(); calls.length = 0; member = { status: 'left' }; membershipError = null; consistentReadLimit = Infinity; consistentReadCount = 0; staleReads.clear(); }
export function setMember(status, isMember) { member = { status, ...(isMember === undefined ? {} : { is_member: isMember }) }; }
export function setMembershipError(value) { membershipError = value; }
export function seedLegacy(key, value) { data.set(key, clone(value)); }
export function databaseValue(key) { const row = database.get(key); return row ? JSON.parse(row.value) : null; }
