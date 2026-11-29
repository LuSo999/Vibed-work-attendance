// Import docházky z obrázku přes AI – čisté funkce bez DOM a sítě (testovatelné v Node).
// 1) normalizeExtracted: odpověď modelu → platné dny (časy HH:MM, data, typy, sloučení duplicit)
// 2) buildImportRows:    porovnání s uloženou docházkou → řádky náhledu se stavem
// 3) importOps:          zaškrtnuté řádky → [{date, before, after}] pro store.saveDays a „Zpět“
import {
  DAY_TYPES, parseDate, parseTime, toTimeString, validateDay,
} from './calc.js';

/** Stavy řádku náhledu. */
export const IMPORT_STATUS = Object.freeze({
  NEW: 'new', // v tabulce nic není
  SAME: 'same', // stejné hodnoty jako v tabulce
  CONFLICT: 'conflict', // v tabulce je něco jiného
  INVALID: 'invalid', // neprojde validací (např. odchod před příchodem)
});

export const CONFIDENCE = ['high', 'medium', 'low'];
const TYPES = Object.values(DAY_TYPES);
const NOTE_MAX = 200;

/**
 * Čas z modelu → 'HH:MM' nebo null. Přijme i '7:05', '7.05', '07h05', '705' není čas.
 */
export function normalizeTime(value) {
  if (value === null || value === undefined) return null;
  const m = /^\s*(\d{1,2})\s*[:.h]\s*(\d{2})\s*$/.exec(String(value));
  if (!m) return null;
  const min = parseTime(`${m[1]}:${m[2]}`);
  return min === null ? null : toTimeString(min);
}

function normalizeHours(value) {
  if (value === null || value === undefined || value === '') return null;
  const h = Number(String(value).replace(',', '.'));
  return Number.isFinite(h) && h > 0 && h <= 24 ? h : null;
}

/** Porovnávané hodnoty dne (poznámka a příznak doplnění se do konfliktu nepočítají). */
function comparable(r) {
  const type = r?.type ?? DAY_TYPES.WORK;
  const timed = type === DAY_TYPES.WORK || (r?.absenceHours != null && r?.absenceHours !== '');
  return {
    type,
    arrival: timed ? normalizeTime(r?.arrival) : null,
    departure: timed ? normalizeTime(r?.departure) : null,
    absenceHours: type === DAY_TYPES.WORK ? null : normalizeHours(r?.absenceHours),
  };
}

const sameValues = (a, b) => {
  const x = comparable(a);
  const y = comparable(b);
  return x.type === y.type && x.arrival === y.arrival && x.departure === y.departure && x.absenceHours === y.absenceHours;
};

/** Prázdný záznam (pracovní den bez časů) se bere, jako by v tabulce nic nebylo. */
export function isEmptyRecord(r) {
  if (!r) return true;
  const c = comparable(r);
  return c.type === DAY_TYPES.WORK && !c.arrival && !c.departure && !r.note;
}

/**
 * Odpověď modelu → seznam dnů. Neplatná data a dny bez obsahu se zahodí (do `dropped`).
 * Stejné datum z více obrázků se sloučí; když se hodnoty liší, den dostane `ambiguous: true`
 * a nižší jistotu.
 * @param {{days?: Array, warnings?: string[]}} raw
 * @returns {{ days: Array<{date,type,arrival,departure,absenceHours,note,confidence,ambiguous}>, dropped: number, warnings: string[] }}
 */
export function normalizeExtracted(raw) {
  const out = new Map();
  let dropped = 0;
  for (const d of Array.isArray(raw?.days) ? raw.days : []) {
    const date = typeof d?.date === 'string' ? d.date.trim() : '';
    if (!parseDate(date)) { dropped++; continue; }
    const type = TYPES.includes(d.type) ? d.type : DAY_TYPES.WORK;
    const absenceHours = type === DAY_TYPES.WORK ? null : normalizeHours(d.absenceHours);
    const timed = type === DAY_TYPES.WORK || absenceHours !== null;
    const day = {
      date,
      type,
      arrival: timed ? normalizeTime(d.arrival) : null,
      departure: timed ? normalizeTime(d.departure) : null,
      absenceHours,
      note: typeof d.note === 'string' ? d.note.trim().slice(0, NOTE_MAX) : '',
      confidence: CONFIDENCE.includes(d.confidence) ? d.confidence : 'medium',
      ambiguous: false,
    };
    // pracovní den bez jediného času nic nenese
    if (type === DAY_TYPES.WORK && !day.arrival && !day.departure) { dropped++; continue; }
    const prev = out.get(date);
    if (!prev) { out.set(date, day); continue; }
    if (sameValues(prev, day)) {
      // shoda z více obrázků: ponechá vyšší jistotu
      if (CONFIDENCE.indexOf(day.confidence) < CONFIDENCE.indexOf(prev.confidence)) prev.confidence = day.confidence;
      if (!prev.note && day.note) prev.note = day.note;
      continue;
    }
    // neshoda: doplní chybějící časy, jinak ponechá první čtení a označí den
    const merged = { ...prev };
    for (const k of ['arrival', 'departure']) if (!merged[k] && day[k] && merged.type === day.type) merged[k] = day[k];
    merged.ambiguous = !sameValues(merged, day) || prev.ambiguous;
    if (merged.ambiguous) merged.confidence = 'low';
    out.set(date, merged);
  }
  const warnings = (Array.isArray(raw?.warnings) ? raw.warnings : [])
    .filter((w) => typeof w === 'string' && w.trim()).map((w) => w.trim().slice(0, 300));
  return { days: [...out.values()].sort((a, b) => a.date.localeCompare(b.date)), dropped, warnings };
}

/**
 * Nalezený den + uložený záznam → nový záznam. Co model nepřečetl (čas null), nemaže to,
 * co už v tabulce je: při stejném typu dne se chybějící příchod/odchod převezme z tabulky.
 * Poznámka z tabulky má přednost (model ji jen doplní).
 */
export function mergeRecord(existing, found) {
  const after = {
    date: found.date,
    type: found.type,
    arrival: found.arrival,
    departure: found.departure,
    absenceHours: found.absenceHours,
    filled: false,
    note: existing?.note || found.note || '',
  };
  if (existing && (existing.type ?? DAY_TYPES.WORK) === found.type) {
    if (!after.arrival && existing.arrival) after.arrival = existing.arrival;
    if (!after.departure && existing.departure) after.departure = existing.departure;
  }
  return after;
}

/**
 * Výchozí zaškrtnutí řádku v náhledu – co se uloží, když uživatel jen potvrdí.
 * @param {{status: string, before: object|null, after: object, confidence: string, ambiguous: boolean}} row
 * @returns {boolean}
 */
export function defaultChecked(row) {
  // TODO(human): rozhodnout, které řádky budou předem zaškrtnuté (viz rangeExistingPolicy v plan.js)
  return row.status === IMPORT_STATUS.NEW;
}

function rowFor(found, stored, rules, balanceFor) {
  const before = isEmptyRecord(stored) ? null : stored;
  const after = mergeRecord(stored, found);
  // balanceFor(date): zůstatek banky bez vlivu dne – kontrola náhradního volna jako při ručním zápisu
  const error = validateDay(after, balanceFor(found.date, stored), rules);
  let status;
  if (error) status = IMPORT_STATUS.INVALID;
  else if (!before) status = IMPORT_STATUS.NEW;
  else if (sameValues(before, after)) status = IMPORT_STATUS.SAME;
  else status = IMPORT_STATUS.CONFLICT;
  const a = comparable(after);
  const b = comparable(before);
  const changed = before ? Object.keys(a).filter((k) => a[k] !== b[k]) : [];
  return {
    date: found.date, status, before: stored ?? null, after, found, changed, error, confidence: found.confidence, ambiguous: found.ambiguous,
  };
}

const selectable = (row) => row.status !== IMPORT_STATUS.INVALID && row.status !== IMPORT_STATUS.SAME;

/**
 * Porovná nalezené dny s docházkou v tabulce.
 * @param {Array} days výstup normalizeExtracted().days
 * @param {Map<string, object>|Array} records uložené záznamy
 * @param {object} [rules] pravidla uživatele (pro validateDay)
 * @param {(date: string) => number} [balanceFor] zůstatek banky bez vlivu dne (pro náhradní volno)
 * @returns {Array<{date, status, before, after, found, changed: string[], error: {key,params}|null, confidence, ambiguous, checked}>}
 */
export function buildImportRows(days, records, rules = undefined, balanceFor = () => Infinity) {
  const map = records instanceof Map ? records : new Map((records ?? []).map((r) => [r.date, r]));
  return days.map((found) => {
    const row = rowFor(found, map.get(found.date) ?? null, rules, balanceFor);
    row.checked = selectable(row) && defaultChecked(row);
    return row;
  });
}

/**
 * Ruční úprava řádku v náhledu (typ, příchod, odchod) → přepočtený řádek. Upravený řádek
 * uživatel zkontroloval, takže se zaškrtne, pokud je platný a něco mění.
 */
export function updateRow(row, patch, rules = undefined, balanceFor = () => Infinity) {
  const found = { ...row.found, ...patch, confidence: 'high', ambiguous: false };
  if (found.type === DAY_TYPES.WORK) found.absenceHours = null;
  const next = rowFor(found, row.before, rules, balanceFor);
  next.checked = selectable(next);
  return next;
}

/** Zaškrtnuté a platné řádky → operace pro store.saveDays (before = pro vrácení). */
export function importOps(rows) {
  return rows
    .filter((r) => r.checked && selectable(r))
    .map((r) => ({ date: r.date, before: r.before ?? null, after: r.after }));
}

/** Souhrn náhledu pro hlavičku: počty podle stavů. */
export function summarizeRows(rows) {
  const counts = { new: 0, same: 0, conflict: 0, invalid: 0, checked: 0 };
  for (const r of rows) {
    counts[r.status]++;
    if (r.checked) counts.checked++;
  }
  return counts;
}
