'use strict';

const path = require('path');

// Neon-integrasjonen i Vercel setter DATABASE_URL (og POSTGRES_URL). Uten disse brukes innebygd Postgres lokalt.
const DATABASE_URL = process.env.DATABASE_URL || process.env.POSTGRES_URL;

const SCHEMA = [
  `create table if not exists sessions (
    code text primary key,
    created_at timestamptz not null default now(),
    topic text not null default '',
    rounds int not null,
    round_seconds int not null default 0,
    show_authors boolean not null default false,
    status text not null default 'lobby',
    round int not null default 0,
    ends_at timestamptz,
    locked_at timestamptz,
    version int not null default 1
  )`,
  `create table if not exists students (
    id text primary key,
    session_code text not null references sessions(code) on delete cascade,
    name text not null,
    name_key text not null,
    token text not null,
    is_bot boolean not null default false,
    joined_at timestamptz not null default now(),
    unique (session_code, name_key)
  )`,
  `create table if not exists texts (
    id text primary key,
    session_code text not null references sessions(code) on delete cascade,
    owner_id text not null references students(id) on delete cascade,
    n int not null,
    unique (session_code, n)
  )`,
  `create table if not exists parts (
    text_id text not null references texts(id) on delete cascade,
    session_code text not null references sessions(code) on delete cascade,
    round int not null,
    author_id text not null references students(id) on delete cascade,
    content text not null default '',
    submitted boolean not null default false,
    hidden boolean not null default false,
    updated_at timestamptz not null default now(),
    primary key (text_id, round),
    unique (session_code, round, author_id)
  )`,
  `create table if not exists rate_limits (
    key text primary key,
    window_start bigint not null,
    count int not null
  )`,
];

let dbPromise;

function getDb() {
  if (!dbPromise) {
    dbPromise = init().catch((e) => {
      dbPromise = null;
      throw e;
    });
  }
  return dbPromise;
}

function rowsOf(r) {
  const rows = r.rows;
  rows.rowCount = r.rowCount != null ? r.rowCount : r.affectedRows || 0;
  return rows;
}

async function initPg() {
  const { Pool } = require('pg');
  const pool = new Pool({
    connectionString: DATABASE_URL,
    max: Number(process.env.PG_POOL_MAX) || 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
  });
  pool.on('error', (e) => console.error('Postgres-feil:', e.message));
  try {
    const { attachDatabasePool } = require('@vercel/functions');
    if (typeof attachDatabasePool === 'function') attachDatabasePool(pool);
  } catch (e) {
    // Ikke på Vercel, eller eldre versjon av pakken
  }
  return {
    kind: 'postgres',
    query: async (text, params) => rowsOf(await pool.query(text, params)),
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('begin');
        const out = await fn(async (text, params) => rowsOf(await client.query(text, params)));
        await client.query('commit');
        return out;
      } catch (e) {
        try {
          await client.query('rollback');
        } catch (e2) {
          // ignorer
        }
        throw e;
      } finally {
        client.release();
      }
    },
  };
}

async function initPglite() {
  // Lastes dynamisk slik at pakken ikke bygges inn i produksjonsfunksjonen
  const modName = '@electric-sql/pglite';
  const { PGlite } = await import(modName);
  const dir = process.env.PGLITE_DIR || path.join(__dirname, '..', 'data', 'pglite');
  const pg = new PGlite(dir);
  await pg.waitReady;
  return {
    kind: 'pglite',
    query: async (text, params) => rowsOf(await pg.query(text, params)),
    tx: (fn) =>
      pg.transaction((t) => fn(async (text, params) => rowsOf(await t.query(text, params)))),
  };
}

async function ensureSchema(db) {
  const r = await db.query(`select to_regclass('public.parts')::text as t`);
  if (r[0] && r[0].t) return;
  await db.tx(async (q) => {
    await q('select pg_advisory_xact_lock(727274)');
    for (const stmt of SCHEMA) await q(stmt);
  });
}

async function init() {
  const db = DATABASE_URL ? await initPg() : await initPglite();
  await ensureSchema(db);
  return db;
}

module.exports = { getDb };
