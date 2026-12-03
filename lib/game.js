'use strict';

const crypto = require('crypto');

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const pick = (arr) => arr[crypto.randomInt(arr.length)];

// Tilfeldig tildeling der ingen elev får en tekst de allerede har skrevet i.
// authored: Map<studentId, Set<textId>>. Returnerer Map<studentId, textId> eller null.
function matchRound(studentIds, textIds, authored) {
  const allowed = studentIds.map((sid) =>
    shuffle(textIds.filter((t) => !(authored.get(sid) || new Set()).has(t)))
  );
  const owner = new Map();
  const assign = (i, seen) => {
    for (const t of allowed[i]) {
      if (seen.has(t)) continue;
      seen.add(t);
      if (!owner.has(t) || assign(owner.get(t), seen)) {
        owner.set(t, i);
        return true;
      }
    }
    return false;
  };
  for (const i of shuffle(studentIds.map((_, i) => i))) {
    if (!assign(i, new Set())) return null;
  }
  const result = new Map();
  for (const [textId, i] of owner) result.set(studentIds[i], textId);
  return result;
}

const BOT_NAMES = [
  'Aksel', 'Amalie', 'Andreas', 'Astrid', 'Benjamin', 'Camilla', 'Daniel', 'Eira', 'Elias', 'Emilie',
  'Filip', 'Frida', 'Gustav', 'Hanna', 'Henrik', 'Ida', 'Isak', 'Jakob', 'Julie', 'Kasper',
  'Kristine', 'Lars', 'Leah', 'Lukas', 'Maja', 'Mats', 'Mia', 'Noah', 'Nora', 'Oliver',
  'Oskar', 'Ragnhild', 'Sander', 'Sara', 'Sebastian', 'Sigrid', 'Sofie', 'Theodor', 'Tiril', 'Tobias',
  'Thea', 'Ulrik', 'Vilde', 'Vetle', 'William', 'Yasmin', 'Zakarias', 'Live', 'Mathias', 'Selma',
  'Johan', 'Ingrid', 'Magnus', 'Emma', 'Jonas', 'Ella', 'Markus', 'Olivia', 'Kasper', 'Linnea',
];

const OPENINGS = [
  'Det var en grå morgen da alt begynte å bli rart i den lille byen.',
  'Ingen la merke til brevet som lå på trappen før det var altfor sent.',
  'Midt i skogen sto en gammel hytte som ingen hadde våget å åpne på mange år.',
  'Lyden kom fra kjelleren, og den ble sterkere for hvert sekund som gikk.',
];
const MIDDLES = [
  'Plutselig hørte de noen som løp bak seg, og hjertene banket fortere enn noen gang.',
  'Det viste seg at kartet de hadde funnet ikke stemte med noe de kjente igjen.',
  'En merkelig lukt fylte rommet, og lyset begynte å flakke.',
  'De bestemte seg for å gå videre, selv om ingen turte å si hva de egentlig tenkte.',
  'Ved siden av døren lå en nøkkel som absolutt ikke hadde vært der før.',
  'Da skjønte de at noen hadde fulgt etter dem hele tiden.',
];
const ENDINGS = [
  'Til slutt fant de ut hva som hadde skjedd, og alt ble forklart på en overraskende måte.',
  'Da solen gikk opp neste morgen var mysteriet løst, og alle kunne endelig puste lettet ut.',
  'Og slik endte det hele, med en hemmelighet som bare de fikk vite om.',
];

function botText(round, rounds) {
  if (round === 0) return pick(OPENINGS) + ' ' + pick(MIDDLES);
  if (round === rounds - 1) return pick(MIDDLES) + ' ' + pick(ENDINGS);
  return pick(MIDDLES) + ' ' + pick(MIDDLES);
}

module.exports = { shuffle, matchRound, botText, BOT_NAMES };
