// Database access. Production uses Postgres (DATABASE_URL). On your own computer,
// with no DATABASE_URL, it uses PGlite: a real Postgres that runs inside Node and
// keeps its files in ./data, so there is nothing to install.
// Both give the same interface: query(sql, params) -> rows, and tx(fn).

const SCHEMA = `
CREATE TABLE IF NOT EXISTS groups (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  is_test BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_creator BOOLEAN NOT NULL DEFAULT FALSE,
  claimed_at TIMESTAMPTZ,
  link_version INTEGER NOT NULL DEFAULT 1,
  upi_id TEXT,
  phone TEXT,
  remind_ok BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS members_name ON members (group_id, lower(name));
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT NOT NULL,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (token_hash, member_id)
);
CREATE TABLE IF NOT EXISTS expenses (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  payer_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  total INTEGER NOT NULL CHECK (total > 0),
  spend_date TEXT NOT NULL,
  lines JSONB NOT NULL,
  scanned BOOLEAN NOT NULL DEFAULT FALSE,
  client_key TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL,
  deleted_at TIMESTAMPTZ,
  UNIQUE (payer_id, client_key)
);
CREATE TABLE IF NOT EXISTS shares (
  id TEXT PRIMARY KEY,
  expense_id TEXT NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  amount_24h INTEGER NOT NULL,
  rows JSONB NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('own','none','open','paid','settled','written_off')),
  opened_at TIMESTAMPTZ,
  paid_at TIMESTAMPTZ,
  received_at TIMESTAMPTZ,
  not_received BOOLEAN NOT NULL DEFAULT FALSE,
  question TEXT,
  answer TEXT,
  UNIQUE (expense_id, member_id)
);
CREATE TABLE IF NOT EXISTS reminders (
  share_id TEXT NOT NULL REFERENCES shares(id) ON DELETE CASCADE,
  n INTEGER NOT NULL CHECK (n IN (1, 2)),
  channel TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('sending','sent','failed')),
  attempts INTEGER NOT NULL DEFAULT 1,
  at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (share_id, n)
);
CREATE TABLE IF NOT EXISTS events (
  id BIGSERIAL PRIMARY KEY,
  type TEXT NOT NULL,
  group_id TEXT,
  member_id TEXT,
  ref TEXT,
  at TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS events_type_at ON events (type, at);
`;

export async function openDb({ databaseUrl, dataDir, pool: poolOptions }) {
  if (databaseUrl) {
    const { default: pg } = await import('pg');
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 5, ...poolOptions });
    pool.on('error', (err) => console.error('Database connection dropped:', err.message));
    await pool.query(SCHEMA);
    return {
      query: async (sql, params = []) => (await pool.query(sql, params)).rows,
      tx: async (fn) => {
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          const out = await fn(async (sql, params = []) => (await client.query(sql, params)).rows);
          await client.query('COMMIT');
          return out;
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      },
      close: () => pool.end(),
    };
  }
  const local = '@electric-sql/pglite'; // a variable, so Netlify leaves it out of the API function
  const { PGlite } = await import(local);
  const db = await PGlite.create(dataDir); // undefined = in memory (tests)
  await db.exec(SCHEMA);
  return {
    query: async (sql, params = []) => (await db.query(sql, params)).rows,
    tx: (fn) => db.transaction((t) => fn(async (sql, params = []) => (await t.query(sql, params)).rows)),
    close: () => db.close(),
  };
}
