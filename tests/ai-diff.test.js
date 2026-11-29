// Import z obrázku: normalizace odpovědi AI, porovnání s tabulkou, operace pro uložení.
// Spuštění: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTime, normalizeExtracted, mergeRecord, buildImportRows, updateRow, importOps, summarizeRows,
  isEmptyRecord, IMPORT_STATUS,
} from '../js/ai-diff.js';

const work = (date, arrival, departure, extra = {}) => ({
  date, type: 'work', arrival, departure, absenceHours: null, note: '', confidence: 'high', ...extra,
});

test('normalizeTime přijme běžné zápisy a odmítne nesmysly', () => {
  assert.equal(normalizeTime('7:05'), '07:05');
  assert.equal(normalizeTime('07.30'), '07:30');
  assert.equal(normalizeTime(' 15h45 '), '15:45');
  assert.equal(normalizeTime('24:00'), null);
  assert.equal(normalizeTime('7:5'), null);
  assert.equal(normalizeTime(null), null);
  assert.equal(normalizeTime(''), null);
});

test('normalizeExtracted zahodí neplatná data a prázdné pracovní dny', () => {
  const r = normalizeExtracted({
    days: [
      work('2027-02-01', '7:00', '15:30'),
      work('2027-02-30', '7:00', '15:30'), // neexistující datum
      work('2027-02-02', null, null), // bez časů
      { date: '2027-02-03', type: 'vacation', arrival: '8:00', departure: null, absenceHours: null, note: '' },
      { date: '2027-02-04', type: 'nonsense', arrival: '8:00', departure: '16:00' },
    ],
    warnings: ['  dvě osoby  ', '', 42],
  });
  assert.deepEqual(r.days.map((d) => d.date), ['2027-02-01', '2027-02-03', '2027-02-04']);
  assert.equal(r.dropped, 2);
  assert.equal(r.days[0].arrival, '07:00');
  // celodenní dovolená nemá časy
  assert.equal(r.days[1].arrival, null);
  // neznámý typ → pracovní den
  assert.equal(r.days[2].type, 'work');
  assert.equal(r.days[2].confidence, 'medium');
  assert.deepEqual(r.warnings, ['dvě osoby']);
});

test('normalizeExtracted sloučí stejný den z více obrázků', () => {
  const same = normalizeExtracted({ days: [work('2027-02-01', '7:00', '15:30', { confidence: 'low' }), work('2027-02-01', '07:00', '15:30')] });
  assert.equal(same.days.length, 1);
  assert.equal(same.days[0].confidence, 'high');
  assert.equal(same.days[0].ambiguous, false);

  // jeden obrázek má jen příchod → doplní se, bez neshody
  const partial = normalizeExtracted({ days: [work('2027-02-01', '7:00', null), work('2027-02-01', '7:00', '15:30')] });
  assert.equal(partial.days[0].departure, '15:30');
  assert.equal(partial.days[0].ambiguous, false);

  const differ = normalizeExtracted({ days: [work('2027-02-01', '7:00', '15:30'), work('2027-02-01', '7:10', '15:30')] });
  assert.equal(differ.days[0].arrival, '07:00');
  assert.equal(differ.days[0].ambiguous, true);
  assert.equal(differ.days[0].confidence, 'low');
});

test('mergeRecord nemaže, co model nepřečetl, a ponechá poznámku z tabulky', () => {
  const existing = { date: '2027-02-01', type: 'work', arrival: '07:00', departure: '15:30', note: 'porada' };
  const after = mergeRecord(existing, work('2027-02-01', '07:10', null, { note: 'z obrázku' }));
  assert.equal(after.arrival, '07:10');
  assert.equal(after.departure, '15:30');
  assert.equal(after.note, 'porada');
  assert.equal(after.filled, false);
  // jiný typ dne: časy z tabulky se nepřebírají
  const vac = mergeRecord(existing, { ...work('2027-02-01', null, null), type: 'vacation' });
  assert.equal(vac.arrival, null);
});

test('buildImportRows rozliší nový, shodný, konfliktní a neplatný den', () => {
  const records = [
    { date: '2027-02-02', type: 'work', arrival: '07:00', departure: '15:30', note: '' },
    { date: '2027-02-03', type: 'work', arrival: '07:00', departure: '15:30', note: '' },
    { date: '2027-02-05', type: 'work', arrival: null, departure: null, note: '' }, // prázdný
  ];
  const rows = buildImportRows([
    work('2027-02-01', '07:00', '15:30'),
    work('2027-02-02', '07:00', '15:30'),
    work('2027-02-03', '08:00', '15:30'),
    work('2027-02-04', '15:00', '07:00'),
    work('2027-02-05', '07:00', '15:30'),
  ], records);
  assert.deepEqual(rows.map((r) => r.status), ['new', 'same', 'conflict', 'invalid', 'new']);
  assert.deepEqual(rows[2].changed, ['arrival']);
  assert.equal(rows[3].error.key, 'error.departureBeforeArrival');
  // shodné a neplatné řádky nejsou nikdy zaškrtnuté
  assert.equal(rows[1].checked, false);
  assert.equal(rows[3].checked, false);
  assert.equal(rows[0].checked, true);
  assert.deepEqual(summarizeRows(rows), { new: 2, same: 1, conflict: 1, invalid: 1, checked: rows.filter((r) => r.checked).length });
});

test('isEmptyRecord: pracovní den bez časů a poznámky je prázdný', () => {
  assert.equal(isEmptyRecord(null), true);
  assert.equal(isEmptyRecord({ type: 'work', arrival: null, departure: null, note: '' }), true);
  assert.equal(isEmptyRecord({ type: 'work', arrival: null, departure: null, note: 'x' }), false);
  assert.equal(isEmptyRecord({ type: 'sick' }), false);
});

test('updateRow přepočítá stav a ručně opravený řádek zaškrtne', () => {
  const [row] = buildImportRows([work('2027-02-04', '15:00', '07:00')], []);
  assert.equal(row.status, IMPORT_STATUS.INVALID);
  const fixed = updateRow(row, { departure: '16:00' });
  assert.equal(fixed.status, IMPORT_STATUS.NEW);
  assert.equal(fixed.after.departure, '16:00');
  assert.equal(fixed.checked, true);
});

test('importOps vrátí jen zaškrtnuté platné řádky s původním stavem pro vrácení', () => {
  const records = [{ date: '2027-02-03', type: 'work', arrival: '07:00', departure: '15:30', note: '' }];
  const rows = buildImportRows([work('2027-02-01', '07:00', '15:30'), work('2027-02-03', '08:00', '15:30')], records);
  rows[1].checked = true;
  const ops = importOps(rows);
  assert.deepEqual(ops.map((o) => o.date), ['2027-02-01', '2027-02-03']);
  assert.equal(ops[0].before, null);
  assert.equal(ops[1].before.arrival, '07:00');
  assert.equal(ops[1].after.arrival, '08:00');
});

test('náhradní volno z obrázku hlídá zůstatek banky jako ruční zápis', () => {
  const comp = { ...work('2027-02-01', null, null), type: 'comp' };
  const [ok] = buildImportRows([comp], [], undefined, () => 10 * 60);
  assert.equal(ok.status, IMPORT_STATUS.NEW);
  const [short] = buildImportRows([comp], [], undefined, () => 60);
  assert.equal(short.status, IMPORT_STATUS.INVALID);
  assert.equal(short.error.key, 'error.compMissing');
});
