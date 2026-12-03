'use strict';

/*
 * Belastningstest og ende-til-ende-test.
 *
 * Simulerer en hel klasse mot en kjørende installasjon (lokalt eller Vercel):
 * en lærer oppretter økta, elevene logger inn, poller og skriver (autolagring + levering),
 * og læreren avslutter og starter runder til alt er ferdig. Til slutt kontrolleres reglene.
 *
 * Eksempler:
 *   node scripts/loadtest.js --url http://localhost:3000 --students 60
 *   node scripts/loadtest.js --url https://din-app.vercel.app --password hemmelig --students 60 --rounds 5
 *   node scripts/loadtest.js --students 20 --bots 40      (20 "ekte" + 40 testelever fra lærerkonsollen)
 *
 * Flere valg: --write <sek> (skrivetid per runde, standard 8), --poll <ms>, --keep (ikke slett økta),
 *             --bypass <hemmelighet> (Vercel "Protection Bypass for Automation" på preview-miljøer).
 */

const argv = process.argv.slice(2);
function arg(name, def) {
  const i = argv.indexOf('--' + name);
  if (i === -1) return def;
  const v = argv[i + 1];
  return v === undefined || v.startsWith('--') ? true : v;
}

const BASE = String(arg('url', process.env.LOADTEST_URL || 'http://localhost:3000')).replace(/\/$/, '');
const PASSWORD = String(arg('password', process.env.TEACHER_PASSWORD || 'laerer'));
const STUDENTS = Number(arg('students', 60));
const BOTS = Number(arg('bots', 0));
const ROUNDS = Number(arg('rounds', 4));
const WRITE_SECONDS = Number(arg('write', 8));
const STUDENT_POLL_MS = Number(arg('poll', 3000));
const TEACHER_POLL_MS = Number(arg('teacher-poll', 2500));
const JOIN_SPREAD_MS = Number(arg('join-spread', 4000));
const KEEP = !!arg('keep', false);
const BYPASS = arg('bypass', process.env.VERCEL_AUTOMATION_BYPASS_SECRET || '');
const TOTAL = STUDENTS + BOTS;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const jitter = (ms) => ms * (0.85 + Math.random() * 0.3);

let cookie = '';
const metrics = new Map();
const problems = [];

function record(name, ms, ok) {
  if (!metrics.has(name)) metrics.set(name, { times: [], errors: 0 });
  const m = metrics.get(name);
  m.times.push(ms);
  if (!ok) m.errors++;
}

async function call(name, method, path, body, { okStatuses = [] } = {}) {
  const t0 = performance.now();
  try {
    const res = await fetch(BASE + path, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(cookie ? { Cookie: cookie } : {}),
        ...(BYPASS ? { 'x-vercel-protection-bypass': BYPASS } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    const ok = res.ok || okStatuses.includes(res.status);
    record(name, performance.now() - t0, ok);
    if (!ok) problems.push(`${name}: HTTP ${res.status} ${JSON.stringify(data).slice(0, 120)}`);
    return { status: res.status, ok: res.ok, data, res };
  } catch (e) {
    record(name, performance.now() - t0, false);
    problems.push(`${name}: ${e.message}`);
    return { status: 0, ok: false, data: {}, res: null };
  }
}

function pct(sorted, p) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

const WORDS = 'skogen natt hus lys dør vind bil fugl himmel regn bro fjell hund katt sjø brev kart nøkkel skygge stemme'.split(' ');
const randomWords = (n) => Array.from({ length: n }, () => WORDS[Math.floor(Math.random() * WORDS.length)]).join(' ');

// ---------- Elev ----------

async function student(i, code, ctx) {
  const name = 'Elev' + String(i + 1).padStart(3, '0');
  await sleep(Math.random() * JOIN_SPREAD_MS);
  const j = await call('join', 'POST', '/api/join', { code, name });
  if (!j.ok) return;
  const creds = { code, sid: j.data.sid, token: j.data.token };
  const me = { name, version: null, state: null, wroteRound: -1, finished: null };
  ctx.students.push(me);
  ctx.joined++;

  const typeRound = async (round, previousLength) => {
    const steps = Math.max(2, Math.round((WRITE_SECONDS * 1000) / 1500));
    let content = '';
    for (let k = 1; k <= steps; k++) {
      await sleep(jitter(1500));
      content += (content ? ' ' : '') + randomWords(8) + '.';
      await call('save (autolagring)', 'POST', '/api/student/save', { ...creds, content }, { okStatuses: [409] });
    }
    await call('save (lever)', 'POST', '/api/student/save', { ...creds, content, submitted: true }, { okStatuses: [409] });
    me.lastContent = content;
    me.previousSeen = previousLength;
  };

  while (!ctx.stop) {
    const r = await call('student state', 'POST', '/api/student/state', { ...creds, v: me.version });
    if (r.status === 404) {
      problems.push(`${name}: fikk 'gone' (utestengt?)`);
      return;
    }
    if (r.ok && !r.data.unchanged) {
      me.version = r.data.version;
      me.state = r.data.state;
      const s = me.state;
      if (s.status === 'writing' && s.work && me.wroteRound !== s.round) {
        me.wroteRound = s.round;
        if (s.work.previous.length !== s.round) problems.push(`${name}: runde ${s.round} viste ${s.work.previous.length} tidligere avsnitt`);
        ctx.pending.add(typeRound(s.round, s.work.previous.length).finally(() => {}));
      }
      if (s.status === 'finished') {
        me.finished = s;
        return;
      }
    }
    await sleep(jitter(STUDENT_POLL_MS));
  }
}

// ---------- Lærer ----------

async function teacher(code, ctx) {
  let etag = null;
  let latest = null;
  const fetchState = async () => {
    const r = await call('teacher state', 'GET', `/api/teacher/sessions/${code}/state${etag ? '?v=' + encodeURIComponent(etag) : ''}`);
    if (r.ok && !r.data.unchanged) {
      etag = r.data.etag;
      latest = r.data.state;
    }
    return latest;
  };
  const act = (body) => call('teacher action', 'POST', `/api/teacher/sessions/${code}/action`, body);

  // Vent til elevene er inne
  while (ctx.joined < STUDENTS) await sleep(300);
  if (BOTS > 0) {
    const r = await act({ type: 'addBots', count: BOTS });
    if (!r.ok) throw new Error('Kunne ikke legge til testelever');
  }
  const t0 = Date.now();
  const start = await act({ type: 'start' });
  if (!start.ok) throw new Error('Kunne ikke starte økta: ' + JSON.stringify(start.data));
  console.log(`  Økta startet med ${TOTAL} elever (${STUDENTS} simulerte klienter + ${BOTS} testelever)`);

  for (let round = 0; round < ROUNDS; round++) {
    const rt = Date.now();
    for (;;) {
      const s = await fetchState();
      if (s && s.status === 'writing' && s.round === round && s.students.length && s.students.every((x) => x.submitted)) break;
      if (Date.now() - rt > 180000) throw new Error(`Runde ${round + 1} ble ikke ferdig innen 3 minutter`);
      await sleep(jitter(TEACHER_POLL_MS));
    }
    await act({ type: 'endRound' });
    console.log(`  Runde ${round + 1}/${ROUNDS} ferdig etter ${((Date.now() - rt) / 1000).toFixed(1)} s`);
    await sleep(500);
    const n = await act({ type: 'next' });
    if (!n.ok) throw new Error('Kunne ikke gå videre: ' + JSON.stringify(n.data));
  }
  const final = await fetchState();
  ctx.finalState = final;
  ctx.elapsed = Date.now() - t0;
}

// ---------- Kontroll av reglene ----------

function verify(ctx) {
  const f = ctx.finalState;
  const fail = (m) => problems.push('REGELBRUDD: ' + m);
  if (!f || f.status !== 'finished') return fail('økta ble ikke "finished"');
  if (f.texts.length !== TOTAL) fail(`forventet ${TOTAL} tekster, fikk ${f.texts.length}`);
  for (const t of f.texts) {
    if (t.parts.length !== ROUNDS) fail(`tekst ${t.n} har ${t.parts.length} bidrag (forventet ${ROUNDS})`);
    const authors = new Set(t.parts.map((p) => p.author));
    if (authors.size !== t.parts.length) fail(`tekst ${t.n} har samme forfatter flere ganger`);
    if (t.parts[0] && t.parts[0].author !== t.owner) fail(`tekst ${t.n}: første bidrag er ikke fra eieren`);
  }
  const perAuthor = new Map();
  for (const t of f.texts) for (const p of t.parts) perAuthor.set(p.author, (perAuthor.get(p.author) || 0) + 1);
  for (const [a, n] of perAuthor) if (n !== ROUNDS) fail(`${a} skrev ${n} bidrag (forventet ${ROUNDS})`);
  const emptyReal = f.texts.flatMap((t) => t.parts).filter((p) => p.author.startsWith('Elev') && !p.content.trim());
  if (emptyReal.length) fail(`${emptyReal.length} tomme bidrag fra simulerte elever`);

  const seen = ctx.students.filter((s) => s.finished).length;
  if (seen !== STUDENTS) fail(`${seen} av ${STUDENTS} elever fikk lesevisningen`);
  for (const s of ctx.students) {
    if (!s.finished) continue;
    if (s.finished.texts.length !== TOTAL) fail(`${s.name} ser ${s.finished.texts.length} tekster (forventet ${TOTAL})`);
    const mine = s.finished.texts.flatMap((t) => t.parts).filter((p) => p.mine).length;
    if (mine !== ROUNDS) fail(`${s.name} har ${mine} egne bidrag i lesevisningen (forventet ${ROUNDS})`);
  }
}

// ---------- Rapport ----------

function report(ctx) {
  const rows = [...metrics.entries()].map(([name, m]) => {
    const t = m.times.slice().sort((a, b) => a - b);
    return { name, n: t.length, err: m.errors, p50: pct(t, 50), p95: pct(t, 95), p99: pct(t, 99), max: t[t.length - 1] || 0 };
  });
  const total = rows.reduce((s, r) => s + r.n, 0);
  const errors = rows.reduce((s, r) => s + r.err, 0);
  const f = (n) => n.toFixed(0).padStart(6);
  console.log('\n  Endepunkt                 forespørsler  feil    p50    p95    p99    maks  (ms)');
  for (const r of rows) {
    console.log(`  ${r.name.padEnd(24)} ${String(r.n).padStart(12)} ${String(r.err).padStart(5)} ${f(r.p50)} ${f(r.p95)} ${f(r.p99)} ${f(r.max)}`);
  }
  const secs = (ctx.elapsed || 1) / 1000;
  console.log(`\n  Totalt ${total} forespørsler på ${secs.toFixed(0)} s (${(total / secs).toFixed(1)} per sekund), ${errors} feil`);
}

// ---------- Kjøring ----------

async function main() {
  console.log(`\nBelastningstest mot ${BASE}`);
  console.log(`  ${STUDENTS} simulerte elever + ${BOTS} testelever, ${ROUNDS} bidrag per tekst\n`);

  const health = await call('health', 'GET', '/api/health');
  if (!health.ok) throw new Error('Serveren svarer ikke på /api/health');

  const login = await call('teacher login', 'POST', '/api/teacher/login', { password: PASSWORD });
  if (!login.ok) throw new Error('Lærerinnlogging feilet (sjekk --password)');
  cookie = login.res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

  const created = await call('create session', 'POST', '/api/teacher/sessions', {
    topic: 'Belastningstest',
    rounds: ROUNDS,
    roundMinutes: 0,
  });
  if (!created.ok) throw new Error('Kunne ikke opprette økt');
  const code = created.data.code;
  console.log(`  Økt opprettet: ${code}`);

  const ctx = { students: [], joined: 0, stop: false, pending: new Set(), finalState: null, elapsed: 0 };
  const vus = Array.from({ length: STUDENTS }, (_, i) => student(i, code, ctx));
  const teacherRun = teacher(code, ctx);
  try {
    await teacherRun;
    await Promise.race([Promise.all(vus), sleep(30000)]);
  } finally {
    ctx.stop = true;
    await Promise.allSettled([...ctx.pending]);
  }
  verify(ctx);
  report(ctx);

  if (!KEEP) await call('delete session', 'DELETE', `/api/teacher/sessions/${code}`);
}

main()
  .then(() => {
    const unique = [...new Set(problems)];
    if (unique.length) {
      console.log(`\n  PROBLEMER (${problems.length}):`);
      for (const p of unique.slice(0, 25)) console.log('   - ' + p);
      process.exit(1);
    }
    console.log('\n  ✔ Alle kontroller bestått\n');
    process.exit(0);
  })
  .catch((e) => {
    console.error('\n  FEIL: ' + e.message + '\n');
    process.exit(1);
  });
