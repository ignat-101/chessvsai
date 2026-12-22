import { db } from 'sdk';

const TABLE = 'app_storage';
const now = () => Math.floor(Date.now() / 1000);
const toJson = (value) => {
  const json = JSON.stringify(value);
  if (json === undefined) throw new TypeError('Storage values must be JSON-serializable');
  return json;
};
const fromJson = (value) => JSON.parse(value);
const encode = (value) => ({ ':key': value });

function expiryFor(ttl) {
  if (ttl === undefined) return null;
  if (!Number.isInteger(ttl) || ttl < 1 || ttl > 2_592_000) {
    throw new TypeError('ttl must be a whole number between 1 and 2592000 seconds');
  }
  return now() + ttl;
}

async function readSql(key) {
  const row = await db.get(`SELECT value, expires_at FROM ${TABLE} WHERE key = :key`, encode(key));
  if (!row || (row.expires_at !== null && row.expires_at <= now())) return null;
  return fromJson(row.value);
}

async function writeSql(key, value, expiresAt = null) {
  await db.run(
    `INSERT INTO ${TABLE} (key, value, expires_at) VALUES (:key, :value, :expires)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at`,
    { ':key': key, ':value': toJson(value), ':expires': expiresAt },
  );
}

async function get(key) { return readSql(key); }

async function set(key, value, options = {}) {
  await writeSql(key, value, expiryFor(options.ttl));
  return true;
}

async function add(key, value, options = {}) {
  if (await get(key, { consistent: true }) !== null) return false;
  const expiresAt = expiryFor(options.ttl);
  const timestamp = now();
  await db.run(
    `DELETE FROM ${TABLE} WHERE key = :key AND expires_at IS NOT NULL AND expires_at <= :now`,
    { ':key': key, ':now': timestamp },
  );
  const result = await db.run(
    `INSERT INTO ${TABLE} (key, value, expires_at) VALUES (:key, :value, :expires)
     ON CONFLICT(key) DO NOTHING`,
    { ':key': key, ':value': toJson(value), ':expires': expiresAt },
  );
  return result.rowsAffected > 0;
}

async function compareAndSwap(key, expected, value, options = {}) {
  const expectedJson = expected === null ? null : toJson(expected);
  const expiresAt = expiryFor(options.ttl);
  const timestamp = now();
  let result;

  if (expected === null) {
    await db.run(
      `DELETE FROM ${TABLE} WHERE key = :key AND expires_at IS NOT NULL AND expires_at <= :now`,
      { ':key': key, ':now': timestamp },
    );
    result = await db.run(
      `INSERT INTO ${TABLE} (key, value, expires_at) VALUES (:key, :value, :expires)
       ON CONFLICT(key) DO NOTHING`,
      { ':key': key, ':value': toJson(value), ':expires': expiresAt },
    );
  } else {
    result = await db.run(
      `UPDATE ${TABLE} SET value = :value, expires_at = :expires
       WHERE key = :key AND value = :expected
         AND (expires_at IS NULL OR expires_at > :now)`,
      { ':key': key, ':value': toJson(value), ':expires': expiresAt, ':expected': expectedJson, ':now': timestamp },
    );
  }

  if (result.rowsAffected > 0) return { ok: true, value };
  return { ok: false, value: await get(key, { consistent: true }) };
}

async function entries({ prefix = '', limit = 100, cursor = null } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new TypeError('entries limit must be a whole number between 1 and 100');
  }
  const rows = await db.all(
    `SELECT key, value FROM ${TABLE}
     WHERE substr(key, 1, :prefixLength) = :prefix
       AND (:cursor IS NULL OR key > :cursor)
       AND (expires_at IS NULL OR expires_at > :now)
     ORDER BY key LIMIT :pageLimit`,
    {
      ':prefix': prefix,
      ':prefixLength': prefix.length,
      ':cursor': cursor,
      ':now': now(),
      ':pageLimit': limit + 1,
    },
  );
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return {
    entries: page.map(({ key, value }) => [key, fromJson(value)]),
    cursor: hasMore ? page.at(-1).key : null,
  };
}

export const storage = { get, set, add, compareAndSwap, entries };
