'use strict';

// Oppretter tabeller i databasen (DATABASE_URL). Trygt å kjøre flere ganger.
const { getDb } = require('../lib/db');

getDb()
  .then(async (db) => {
    const r = await db.query(`select count(*)::int as n from sessions`);
    console.log(`Database klar (${db.kind}). Antall økter: ${r[0].n}`);
    process.exit(0);
  })
  .catch((e) => {
    console.error('Feil:', e.message);
    process.exit(1);
  });
