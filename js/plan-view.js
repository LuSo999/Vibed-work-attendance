// UI záložky „Plán“: rozvrh lichého/sudého týdne, nastavení, plán měsíce,
// výjimky dnů a hromadné doplnění docházky. Výpočty dělá čistý modul plan.js.
import {
  DAY_TYPES, formatMinutes, parseTime, describeBreakRule, hoursToMinutes, toTimeString, monthSummary, safeDayResult,
} from './calc.js';
import {
  CORE_WARNING_KEYS, buildMonthPlan, fillCandidates, isoWeek,
  weekParity, normalizeSettings, settingsWarnings, workedForStay, stayForWorked,
  rulesFromSettings, switchAnchorMode, validateOverride, isEmptyOverride, bulkClearFixed, scheduledDay,
  applyRuleChange, isRuleChange, ruleChangeImpact, holidayChangeImpact, RULES_SINCE_EVER, NOTE_MAX, canEditOverride,
  bulkRelaxAnchor, anchorRelaxSuggestion, absenceRange,
} from './plan.js';
import { haptic, reveal, swipeable } from './motion.js';
import { enhanceTimeInputs, pickTime } from './time24.js';
import {
  t, tr, weekdayName, weekdayShort, formatMonthYear, formatDayMonth, onLanguageChange,
} from './i18n.js';
import {
  $, escapeHtml, todayStr, formatDateLong, formatDateShort, toast, confirmDialog, setError,
} from './ui.js';

let ctx; // { getState, saveRecord, saveDays, saveSettings, saveOverride, deleteOverride, applyOverrides, openDayDialog, changeLanguage, saveHolidays }
const now = new Date();
let planMonth = { y: now.getFullYear(), m: now.getMonth() + 1 };
let weeksKey = '';

const signed = (min) => formatMinutes(min, { sign: true });
const h = (min) => `${formatMinutes(min)} h`;
const typeLabel = (type) => t(`type.${type}`);
const parityLabel = (parity) => t(`parity.${parity}`);

// Rozvrh a jeho popisky se po změně jazyka překreslí celé.
onLanguageChange(() => { weeksKey = ''; });

// ---------------------------------------------------------------------------
// Odznak týdne (sdílený s přehledem)
// ---------------------------------------------------------------------------
export function weekBadgeHtml(settings, date = todayStr()) {
  const { week } = isoWeek(date);
  const parity = weekParity(date, settings.parityFlip);
  const tone = parity === 'odd'
    ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-200'
    : 'bg-sky-100 text-sky-800 dark:bg-sky-900/50 dark:text-sky-200';
  return `
    <span class="inline-flex items-center gap-1 rounded-full px-3 py-1 text-sm font-semibold ${tone}">
      ${escapeHtml(t('week.badge', { week, parity: parityLabel(parity) }))}
    </span>
    <button type="button" data-flip-parity class="rounded-full px-3 py-1 text-sm font-medium text-slate-500 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800" title="${escapeHtml(t('week.flipTitle'))}">⇄ ${escapeHtml(t('week.flip'))}</button>`;
}

export async function flipParity() {
  const { settings } = ctx.getState();
  ctx.saveSettings({ ...settings, parityFlip: !settings.parityFlip });
  toast(t('week.flipped'));
}

// ---------------------------------------------------------------------------
// Dopad změny na historii (sdílený dialog pravidel a dotaz na svátky)
// ---------------------------------------------------------------------------
/** Vykreslí dopad změny: zůstatek banky před → po a počet dotčených uzavřených dnů. */
export function renderImpact(el, impact) {
  const changed = impact.affectedDays > 0 || impact.balanceAfter !== impact.balanceBefore;
  el.className = `mt-3 rounded-xl px-3 py-2 text-sm ${changed ? 'bg-amber-50 text-amber-800 dark:bg-amber-950/40 dark:text-amber-300' : 'bg-slate-50 text-slate-600 dark:bg-slate-800 dark:text-slate-300'}`;
  el.innerHTML = `${escapeHtml(t(changed ? 'impact.changed' : 'impact.unchanged'))}<br>
    ${escapeHtml(t('impact.balance'))} <b class="tabular">${signed(impact.balanceBefore)} h → ${signed(impact.balanceAfter)} h</b><br>
    ${escapeHtml(t('impact.days'))} <b class="tabular">${impact.affectedDays}</b>`;
}

// ---------------------------------------------------------------------------
// Rozvrh lichého / sudého týdne
// ---------------------------------------------------------------------------
const fieldCls = 'tabular w-full rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-sm dark:border-slate-700 dark:bg-slate-800';

/** Konce dne z rozvrhu po doplnění kotvou (minuty nebo null = dopočítá se). */
function scheduleEnds(settings, { arriveAt, leaveAt }) {
  const anchor = parseTime(settings.anchorTime);
  return {
    arr: arriveAt ? parseTime(arriveAt) : settings.anchorMode === 'arrival' ? anchor : null,
    lv: leaveAt ? parseTime(leaveAt) : settings.anchorMode === 'departure' ? anchor : null,
  };
}

function renderWeeks(settings, avgRegular) {
  const today = todayStr();
  const current = weekParity(today, settings.parityFlip);
  const key = JSON.stringify([settings.schedule, settings.parityFlip, settings.anchorMode, settings.anchorTime, current]);
  const root = $('#plan-weeks');
  const arrMode = settings.anchorMode === 'arrival';
  const anchorLabel = t('schedule.anchorLabel', { time: settings.anchorTime });
  const emptyArr = arrMode ? anchorLabel : t('schedule.compute');
  const emptyLv = arrMode ? t('schedule.compute') : anchorLabel;

  if (key !== weeksKey) {
    weeksKey = key;
    root.innerHTML = ['odd', 'even'].map((week) => `
      <section class="rounded-2xl bg-white p-4 shadow-sm ring-1 dark:bg-slate-900 ${week === current ? 'ring-2 ring-indigo-500' : 'ring-slate-200 dark:ring-slate-800'}">
        <div class="mb-1 flex items-center justify-between">
          <h3 class="font-semibold">${escapeHtml(t(week === 'odd' ? 'schedule.oddWeek' : 'schedule.evenWeek'))}</h3>
          ${week === current ? `<span class="rounded-full bg-indigo-600 px-2 py-0.5 text-xs font-semibold text-white">${escapeHtml(t('schedule.thisWeek'))}</span>` : ''}
        </div>
        <div class="grid grid-cols-[2rem_1fr_1fr] gap-2 text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">
          <span></span><span>${escapeHtml(t('field.arrival'))}</span><span>${escapeHtml(t('field.departure'))}</span>
        </div>
        <div class="divide-y divide-slate-100 dark:divide-slate-800">
          ${[1, 2, 3, 4, 5].map((day) => `
            <div class="py-2">
              <div class="grid grid-cols-[2rem_1fr_1fr] items-center gap-2">
                <span class="font-medium">${escapeHtml(weekdayName(day).slice(0, 2))}</span>
                ${['arriveAt', 'leaveAt'].map((field) => `
                <label class="min-w-0">
                  <span class="sr-only">${escapeHtml(t(field === 'arriveAt' ? 'schedule.srArrival' : 'schedule.srDeparture', { day: weekdayName(day), parity: parityLabel(week) }))}</span>
                  <input type="time" data-time24 data-optional data-empty-label="${escapeHtml(field === 'arriveAt' ? emptyArr : emptyLv)}" data-week="${week}" data-day="${day}" data-field="${field}" value="${escapeHtml(settings.schedule[week][day][field])}" class="${fieldCls}">
                </label>`).join('')}
              </div>
              <p data-hours="${week}-${day}" class="tabular mt-1 pl-10 text-xs"></p>
              <p data-warn="${week}-${day}" class="mt-0.5 pl-10 text-xs text-amber-700 dark:text-amber-400" hidden></p>
            </div>`).join('')}
        </div>
      </section>`).join('');
    enhanceTimeInputs(root);
  }

  // texty hodin a varování se aktualizují bez překreslení výběrů času
  const warnings = settingsWarnings(settings).filter((w) => w.field === 'schedule');
  for (const week of ['odd', 'even']) {
    for (const day of [1, 2, 3, 4, 5]) {
      const sched = settings.schedule[week][day];
      const { arr, lv } = scheduleEnds(settings, sched);
      const hoursEl = root.querySelector(`[data-hours="${week}-${day}"]`);
      // jeden konec z kotvy „kolem“/„vypnuto“ není pevný – kotva se smí posunout
      const looseAnchor = settings.anchorStrength !== 'hard' && !(sched.arriveAt && sched.leaveAt);
      if (arr !== null && lv !== null && !looseAnchor) {
        const worked = workedForStay(Math.max(0, lv - arr), rulesFromSettings(settings));
        hoursEl.innerHTML = `<span class="font-semibold">${escapeHtml(t('schedule.fixedDay', { hours: h(worked) }))}</span>`;
        hoursEl.title = t('schedule.fixedDayTitle', { from: toTimeString(arr), to: toTimeString(lv) });
      } else {
        const arrivalMoves = arr === null || (looseAnchor && !sched.arriveAt);
        const what = t(arrivalMoves ? 'schedule.computeArrival' : 'schedule.computeLeave');
        const avg = avgRegular != null ? ` · ≈ ${h(avgRegular)}` : '';
        hoursEl.innerHTML = `<span class="text-slate-500 dark:text-slate-400">${escapeHtml(what + avg)}</span>`;
        hoursEl.title = t('schedule.regularTitle');
      }
      const w = warnings.filter((x) => x.week === week && x.day === day).map((x) => `⚠ ${tr(x.message)}`);
      setError(root.querySelector(`[data-warn="${week}-${day}"]`), w.join(' ') || null);
    }
  }
}

function onScheduleChange(e) {
  const input = e.target.closest('input[data-week]');
  if (!input) return;
  const { settings } = ctx.getState();
  const next = normalizeSettings(settings);
  const { week, day, field } = input.dataset;
  next.schedule[week][day] = { ...next.schedule[week][day], [field]: input.value };
  ctx.saveSettings(next);
  const warn = settingsWarnings(next).some((w) => w.field === 'schedule' && w.week === week && String(w.day) === day);
  toast(t(warn ? 'toast.savedCheckWarnings' : 'schedule.saved'));
}

// ---------------------------------------------------------------------------
// Nastavení
// ---------------------------------------------------------------------------
const TIME_FIELDS = ['anchorTime', 'earliestArrival', 'latestDeparture', 'coreStart', 'coreEnd'];
const SETTINGS_FIELDS = [...TIME_FIELDS, 'dailyFundHours', 'maxWorkedHoursPerDay', 'breakAfterHours', 'breakLengthMinutes'];
const NUMBER_FIELDS = ['dailyFundHours', 'maxWorkedHoursPerDay', 'breakAfterHours', 'breakLengthMinutes'];

/** Vysvětlení pravidla přestávky s příkladem pro denní fond. */
function breakRuleText(settings) {
  const rules = rulesFromSettings(settings);
  const stay = stayForWorked(rules.DAILY_FUND_MIN, rules);
  const anchor = parseTime(settings.anchorTime);
  const example = settings.anchorMode === 'arrival'
    ? t('settings.breakExampleArr', { arrival: settings.anchorTime, leave: toTimeString(Math.min(1439, anchor + stay)) })
    : t('settings.breakExampleDep', { arrival: toTimeString(Math.max(0, anchor - stay)), leave: settings.anchorTime });
  return t('settings.breakText', {
    rule: describeBreakRule(rules), fund: formatMinutes(rules.DAILY_FUND_MIN), stay: formatMinutes(stay), example,
  });
}

const RULE_FIELDS = ['dailyFundHours', 'breakAfterHours', 'breakLengthMinutes'];

const ruleSummary = (v) => t('rules.summary', {
  fund: formatMinutes(Math.round(v.dailyFundHours * 60)), minutes: v.breakLengthMinutes, after: formatMinutes(Math.round(v.breakAfterHours * 60)),
});

function renderRuleHistory(settings) {
  const el = $('#rule-history');
  const versions = settings.ruleVersions ?? [];
  el.hidden = versions.length < 2;
  el.innerHTML = versions.length < 2 ? '' : `<li class="font-medium">${escapeHtml(t('rules.history'))}</li>${versions.map((v) => `
    <li>${escapeHtml(v.from === RULES_SINCE_EVER ? t('rules.originally') : t('rules.since', { date: formatDateShort(v.from) }))}: ${escapeHtml(ruleSummary(v))}</li>`).join('')}`;
}

function renderSettingsForm(settings) {
  const f = $('#form-plan-settings');
  renderRuleHistory(settings);
  for (const name of SETTINGS_FIELDS) {
    if (document.activeElement !== f[name]) f[name].value = settings[name];
  }
  f.anchorMode.value = settings.anchorMode;
  f.anchorStrength.value = settings.anchorStrength;
  f.carryOverOvertime.checked = settings.carryOverOvertime;
  $('#anchor-strength-hint').textContent = t(`anchorStrength.hint.${settings.anchorStrength}`, { coreStart: settings.coreStart, coreEnd: settings.coreEnd });
  f.czHolidays.checked = ctx.getState().app?.czHolidays !== false;
  $('#anchor-hint').textContent = settings.anchorStrength === 'off' ? t('settings.anchorHintOff', { time: settings.anchorTime })
    : settings.anchorMode === 'arrival'
    ? t('settings.anchorHintArr', { time: settings.anchorTime, limit: settings.latestDeparture })
    : t('settings.anchorHintDep', { time: settings.anchorTime, limit: settings.earliestArrival });
  $('#break-rule-text').textContent = breakRuleText(settings);
  const warnings = settingsWarnings(settings).filter((w) => w.field !== 'schedule');
  const el = $('#plan-settings-warnings');
  el.innerHTML = warnings.map((w) => `<li>⚠ ${escapeHtml(tr(w.message))}</li>`).join('');
  el.hidden = !warnings.length;
}

async function onAnchorModeChange() {
  const f = $('#form-plan-settings');
  const { settings } = ctx.getState();
  const mode = f.anchorMode.value;
  const { settings: next, changes } = switchAnchorMode(settings, mode);
  if (!changes.length) return;
  const text = t('settings.switchConfirm', { mode: t(`anchor.${mode}`), changes: changes.map((c) => `• ${tr(c)}`).join('\n') });
  const ok = await confirmDialog(text, t('settings.switch'), { danger: false });
  if (!ok) {
    f.anchorMode.value = settings.anchorMode;
    return;
  }
  ctx.saveSettings(next);
  toast(t('settings.switched', { mode: t(`anchor.${mode}`).toLowerCase(), time: next.anchorTime }));
}

function onSettingsChange(e) {
  const f = $('#form-plan-settings');
  if (!e.target.name) return;
  if (e.target.name === 'language') {
    ctx.changeLanguage(e.target.value);
    return;
  }
  if (e.target.name === 'czHolidays') {
    openHolidaysDialog(e.target.checked);
    return;
  }
  if (e.target.name === 'anchorMode') {
    onAnchorModeChange();
    return;
  }
  const { settings } = ctx.getState();
  const raw = { ...settings };
  for (const name of TIME_FIELDS) raw[name] = f[name].value;
  for (const name of NUMBER_FIELDS) raw[name] = f[name].valueAsNumber;
  raw.anchorStrength = f.anchorStrength.value;
  raw.carryOverOvertime = f.carryOverOvertime.checked;
  const breakErr = !(raw.dailyFundHours > 0 && raw.dailyFundHours <= 24) ? 'settings.errFund'
    : !(raw.breakAfterHours > 0 && raw.breakAfterHours <= 24) ? 'settings.errBreakAfter'
    : !(Number.isInteger(raw.breakLengthMinutes) && raw.breakLengthMinutes >= 0) ? 'settings.errBreakLength'
      : raw.breakLengthMinutes >= hoursToMinutes(raw.breakAfterHours) ? 'settings.errBreakShorter'
        : null;
  setError($('#break-rule-error'), breakErr ? t(breakErr) : null);
  if (breakErr) return;
  // Fond a přestávka mění výpočet historie → jen přes potvrzení s datem platnosti.
  const rulePatch = Object.fromEntries(RULE_FIELDS.map((k) => [k, raw[k]]));
  if (isRuleChange(settings, rulePatch)) {
    openRulesDialog(settings, rulePatch);
    return;
  }
  for (const k of RULE_FIELDS) raw[k] = settings[k];
  const next = normalizeSettings(raw);
  ctx.saveSettings(next);
  if (e.target.name === 'carryOverOvertime') {
    // nic se nepřepočítává ani nemaže, mění se jen období zůstatku banky
    toast(t(next.carryOverOvertime ? 'settings.carryOn' : 'settings.carryOff'));
    return;
  }
  const warns = settingsWarnings(next).filter((w) => w.field !== 'schedule');
  toast(t(warns.length ? 'toast.savedCheckWarnings' : 'settings.saved'));
}

// ---------------------------------------------------------------------------
// Změna pravidel výpočtu – ochrana historie (fond, přestávka, státní svátky)
// ---------------------------------------------------------------------------
let rulesChange = null; // { kind: 'rules', settings, patch } | { kind: 'holidays', enabled }

function rulesDialogNext() {
  const f = $('#form-rules');
  const from = f.scope.value === 'all' ? RULES_SINCE_EVER : f.from.value || todayStr();
  return applyRuleChange(rulesChange.settings, rulesChange.patch, from);
}

function updateRulesDialog() {
  if (!rulesChange) return;
  const { records, withdrawals, settings } = ctx.getState();
  const f = $('#form-rules');
  f.from.disabled = f.scope.value === 'all';
  const impact = rulesChange.kind === 'holidays'
    ? holidayChangeImpact({ records, withdrawals, settings, enabled: rulesChange.enabled, asOf: todayStr() })
    : ruleChangeImpact({ records, withdrawals, settings: rulesChange.settings, next: rulesDialogNext(), asOf: todayStr() });
  renderImpact($('#rules-impact'), impact);
}

/** Otevře dialog dopadu; onOk se zavolá jen po potvrzení, onCancel jinak. */
function showRulesDialog({ title, text, scoped, onOk, onCancel }) {
  $('#rules-title').textContent = title;
  $('#rules-change-text').textContent = text;
  $('#rules-scope').hidden = !scoped;
  const f = $('#form-rules');
  f.scope.value = 'from';
  f.from.value = todayStr();
  updateRulesDialog();
  const dlg = $('#dlg-rules');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'ok') onOk();
    else onCancel();
    rulesChange = null;
  }, { once: true });
}

function openRulesDialog(settings, patch) {
  rulesChange = { kind: 'rules', settings, patch };
  const cur = settings.ruleVersions[settings.ruleVersions.length - 1];
  showRulesDialog({
    title: t('rules.title'),
    text: `${ruleSummary(cur)} → ${ruleSummary({ ...cur, ...patch })}`,
    scoped: true,
    onOk() {
      const f = $('#form-rules');
      ctx.saveSettings(rulesDialogNext());
      const from = f.scope.value === 'all' ? t('rules.savedRetro') : t('rules.since', { date: formatDateShort(f.from.value || todayStr()) });
      toast(t('rules.saved', { from }));
    },
    onCancel() {
      renderSettingsForm(ctx.getState().settings); // vrátí pole na uložené hodnoty
      toast(t('rules.cancelled'));
    },
  });
}

/** Zapnutí/vypnutí státních svátků z nastavení – vždy zpětně, jen po potvrzení dopadu. */
function openHolidaysDialog(enabled) {
  rulesChange = { kind: 'holidays', enabled };
  showRulesDialog({
    title: t(enabled ? 'holidays.enableTitle' : 'holidays.disableTitle'),
    text: t('holidays.retroText'),
    scoped: false,
    onOk: () => ctx.saveHolidays(enabled),
    onCancel() {
      renderSettingsForm(ctx.getState().settings);
      toast(t('rules.cancelled'));
    },
  });
}

// ---------------------------------------------------------------------------
// Plán měsíce
// ---------------------------------------------------------------------------
const KIND_CHIP = {
  done: { label: 'legend.done', chip: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300' },
  filled: { label: 'legend.filled', chip: 'bg-teal-100 text-teal-800 dark:bg-teal-900/60 dark:text-teal-200' },
  missing: { label: 'legend.missing', chip: 'bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-200' },
  absence: { label: 'legend.absence', chip: 'bg-sky-100 text-sky-800 dark:bg-sky-900/60 dark:text-sky-200' },
  fixed: { label: 'tag.fixedDay', chip: 'bg-violet-100 text-violet-800 dark:bg-violet-900/60 dark:text-violet-200' },
  override: { label: 'legend.override', chip: 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200' },
  regular: { label: 'legend.regular', chip: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-900/60 dark:text-indigo-200' },
  cleared: { label: '', chip: 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200' },
  relaxed: { label: 'tag.relaxed', chip: 'bg-orange-100 text-orange-800 dark:bg-orange-900/60 dark:text-orange-200' },
  anchorOff: { label: 'tag.anchorOff', chip: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200' },
  off: { label: '', chip: '' },
};

/** Styl řádku: výjimka má přednost (kromě proběhlých dnů). */
function styleKey(d) {
  if (d.override && d.plannedWorked !== null) return 'override';
  return d.kind;
}

const chip = (key, text = t(KIND_CHIP[key].label)) => `<span class="chip ${KIND_CHIP[key].chip}">${escapeHtml(text)}</span>`;

/** Který konec dne je pevný z rozvrhu/výjimky (klíč štítku). */
function fixedLabel(d) {
  if (d.explicitArrival && d.explicitLeave) return t('tag.fixedTimes');
  if (d.explicitLeave) return t('tag.fixedLeave');
  if (d.explicitArrival) return t('tag.fixedArrival');
  return null;
}

const NOTE_ICON = '📝';

function typeText(d) {
  if (!d.workday && d.kind === 'off') return escapeHtml(d.holiday ? t(d.holiday) : t('common.weekend'));
  const parts = [];
  if (d.clearedFixed) parts.push(chip('cleared', t(`tag.cleared.${d.clearedFixed}`)));
  if (d.type && d.type !== DAY_TYPES.WORK && d.kind !== 'absence') {
    parts.push(chip('absence', typeLabel(d.type) + (d.absence && d.absence < d.credited ? ` ${formatMinutes(d.absence)} h` : '')));
  }
  const fixed = fixedLabel(d);
  if (d.kind === 'absence') parts.push(chip('absence', typeLabel(d.type)));
  else if (d.kind === 'done' && d.record?.type === DAY_TYPES.WORK) { /* proběhlý den: stačí časy */ }
  else if (d.kind === 'fixed') parts.push(chip(styleKey(d), styleKey(d) === 'fixed' ? fixed ?? t(d.actualArrival ? 'tag.todayArrival' : 'tag.fixedDay') : undefined));
  else parts.push(chip(styleKey(d)));
  if (fixed && (d.kind !== 'fixed' || styleKey(d) !== 'fixed')) parts.push(chip('fixed', fixed));
  if (d.relaxed) parts.push(chip('relaxed'));
  if (d.window) parts.push(chip('anchorOff'));
  return parts.join(' ');
}

/** Příchod/odchod: skutečnost normálně, plán tlumeně kurzívou. */
function timeText(actual, planned) {
  if (actual) return `<span class="font-semibold">${escapeHtml(actual)}</span>`;
  if (planned) return `<span class="italic text-slate-500 dark:text-slate-400" title="${escapeHtml(t('table.planned'))}">${escapeHtml(planned)}</span>`;
  return '<span class="text-slate-300 dark:text-slate-600">··</span>';
}

/** Čas, na který jde klepnout a přepsat ho (klik zachytí #plan-days dřív než otevření dne). */
const editable = (field, html) => `<span data-edit-time="${field}" class="-mx-1 cursor-pointer rounded-md px-1 py-0.5 underline decoration-slate-300 decoration-dotted underline-offset-4 hover:bg-indigo-100 hover:decoration-indigo-400 dark:decoration-slate-600 dark:hover:bg-indigo-900/60">${html}</span>`;

/** Řádek časů dne: skutečnost, plán, nebo povolené okno při vypnuté kotvě. */
function timesLine(d) {
  if (d.kind === 'absence' || (d.kind === 'off' && !d.record)) return '';
  const r = d.record;
  const planned = d.plannedWorked !== null;
  const arr = d.window && !r?.arrival ? `<span class="italic text-slate-500 dark:text-slate-400">${escapeHtml(t('table.arriveBy', { time: d.window.arriveBy }))}</span>`
    : timeText(r?.arrival, planned ? d.arrival : null);
  const lv = d.window ? `<span class="italic text-slate-500 dark:text-slate-400">${escapeHtml(t('table.leaveFrom', { time: d.window.leaveFrom }))}</span>`
    : timeText(r?.departure, planned ? d.plannedLeave : null);
  if (!r?.arrival && !planned) return '';
  return `<span class="tabular text-[15px]">${editable('arrival', arr)} <span class="text-slate-300 dark:text-slate-600">–</span> ${editable('departure', lv)}</span>`;
}

/** Skutečnost: započtené hodiny a změna banky (zeleně přidáno, červeně ubráno). */
function actualCell(d, rules) {
  if (!d.record) return d.kind === 'missing' ? '<span class="font-semibold text-rose-600 dark:text-rose-400">—</span>' : '';
  const res = safeDayResult(d.record, rules);
  if (!res.complete) return `<span class="text-[11px] font-semibold text-amber-600 dark:text-amber-400">${escapeHtml(t('month.inProgress'))}</span>`;
  const delta = res.bankDelta;
  const tone = delta > 0 ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300'
    : delta < 0 ? 'bg-rose-100 text-rose-700 dark:bg-rose-900/50 dark:text-rose-300' : 'text-slate-400 dark:text-slate-500';
  return `<span class="tabular block font-bold">${formatMinutes(res.credited)}</span>
    <span class="tabular mt-0.5 inline-block rounded-md px-1 text-[11px] font-semibold ${tone}">${delta ? signed(delta) : '±0:00'}</span>`;
}

/** Celý popis dne do tooltipu řádku. */
function rowTitle(d) {
  const r = d.record;
  const parts = [t('week.badge', { week: d.week, parity: parityLabel(d.parity) })];
  if (r?.arrival) parts.push(t('table.actualTimes', { from: r.arrival, to: r.departure ?? '…' }));
  if (d.plannedLeave) parts.push(t('table.plannedTimes', { arrival: d.arrival, leave: d.plannedLeave }));
  if (d.window) parts.push(t('table.windowTitle', { arriveBy: d.window.arriveBy, leaveFrom: d.window.leaveFrom, hours: formatMinutes(d.plannedWorked) }));
  return [...parts, ...d.warnings.map(tr)].join(' · ');
}

function summaryCard(label, value, sub = '', cls = '') {
  return `
    <div class="card p-3.5">
      <p class="eyebrow">${escapeHtml(label)}</p>
      <p class="tabular mt-1 text-xl font-bold tracking-tight ${cls}">${value}</p>
      ${sub ? `<p class="mt-0.5 truncate text-[11px] ${sub.cls ?? 'text-slate-500 dark:text-slate-400'}">${escapeHtml(sub.text ?? sub)}</p>` : ''}
    </div>`;
}

const tone = (min) => (min > 0 ? 'text-emerald-600 dark:text-emerald-400' : min < 0 ? 'text-rose-600 dark:text-rose-400' : '');

function currentPlan(overridesPatch = null) {
  const { settings, records, overrides } = ctx.getState();
  let ovs = overrides;
  if (overridesPatch) ovs = [...overrides.filter((o) => o.date !== overridesPatch.date), ...(overridesPatch.remove ? [] : [overridesPatch])];
  return buildMonthPlan({ year: planMonth.y, month: planMonth.m, today: todayStr(), settings, records, overrides: ovs });
}

function renderMonthPlan() {
  const plan = currentPlan();
  const { summary: s } = plan;
  const { settings, records, withdrawals } = ctx.getState();
  const rules = rulesFromSettings(settings);
  const actual = monthSummary(records, planMonth.y, planMonth.m, withdrawals, rules);
  const d0 = new Date();
  const current = planMonth.y === d0.getFullYear() && planMonth.m === d0.getMonth() + 1;
  $('#plan-month-title').textContent = formatMonthYear(planMonth.y, planMonth.m);
  $('#plan-month-back').hidden = current;

  // Skutečnost (fond, odpracováno, přesčas) a plán (předpoklad s odchylkou) v jedné řadě
  $('#plan-summary').innerHTML = [
    summaryCard(t('month.fund'), h(actual.fund), t('month.workdays', { count: actual.workdays })),
    summaryCard(t('month.worked'), h(actual.credited), t('month.workedSub', { hours: formatMinutes(actual.worked) })),
    summaryCard(t('month.overtime'), `${signed(actual.overtime)} h`, t('month.perMonth'), tone(actual.overtime)),
    summaryCard(t('summary.projected'), h(s.projected), {
      text: `${t('summary.deviation')} ${signed(s.deviation)} h`,
      cls: s.deviation === 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-rose-600 dark:text-rose-400',
    }),
  ].join('');
  $('#plan-summary-extra').innerHTML = [
    summaryCard(t('summary.average'), s.averageRegular != null ? h(s.averageRegular) : '—', t('summary.averageSub', { count: s.regularDays })),
    summaryCard(t('summary.remaining'), h(s.planRemaining)),
    summaryCard(t('month.used'), h(actual.used), t('type.comp')),
  ].join('');
  renderSummaryToggle();

  // plnění fondu: skutečnost plně, zbytek plánu šrafovaně
  const fund = actual.fund || 1;
  const pctActual = Math.min(100, (actual.credited / fund) * 100);
  const pctPlan = Math.max(0, Math.min(100 - pctActual, (s.planRemaining / fund) * 100));
  $('#month-progress').style.width = `${pctActual}%`;
  $('#month-progress-plan').style.width = `${pctPlan}%`;
  $('#month-progress-text').textContent = `${formatMinutes(actual.credited)} / ${formatMinutes(actual.fund)} h (${Math.round(pctActual)} %)`;

  renderRelaxHint(s);

  const warnEl = $('#plan-warnings');
  warnEl.innerHTML = plan.warnings.map((w) => `<li>⚠ ${escapeHtml(tr(w))}</li>`).join('');
  warnEl.hidden = !plan.warnings.length;

  const candidates = fillCandidatesFor();
  const bulk = $('#btn-bulk-fill');
  bulk.hidden = !candidates.length;
  bulk.textContent = t('fill.bulkButton', { count: candidates.length });

  const today = todayStr();
  let lastWeek = null;
  $('#plan-days').innerHTML = plan.days.map((d) => {
    const dayNum = Number(d.date.slice(8));
    const warnLabel = t(d.warnings.some((w) => CORE_WARNING_KEYS.has(w.key)) ? 'table.warnCore' : 'table.warn');
    const warn = d.warnings.length ? `<span class="chip bg-amber-50 text-amber-700 dark:bg-amber-950/50 dark:text-amber-400">⚠ ${escapeHtml(warnLabel)}</span>` : '';
    const isToday = d.date === today;
    const off = !d.workday;
    const header = d.week !== lastWeek ? weekHeaderRow(d, plan.days) : '';
    lastWeek = d.week;
    const times = timesLine(d);
    const chips = off && !d.record ? `<span class="text-xs text-slate-400 dark:text-slate-500">${typeText(d)}</span>` : `${typeText(d)}${warn}`;
    return `${header}
      <li data-plan-date="${d.date}" ${isToday ? 'aria-current="date"' : ''} class="${flashing(d.date) ? 'flash ' : ''}border-t border-slate-100 first:border-t-0 dark:border-slate-800/80">
        <button type="button" data-day-row data-expand-source title="${escapeHtml(rowTitle(d))}" class="grid w-full grid-cols-[3.25rem_1fr_3.5rem_4.25rem] items-center gap-x-2 px-3 py-3 text-left transition-colors hover:bg-slate-50 active:bg-slate-100 sm:grid-cols-[3.5rem_1fr_4.5rem_5.5rem] sm:px-4 dark:hover:bg-slate-800/50 dark:active:bg-slate-800 ${off ? 'bg-slate-50/80 dark:bg-slate-950/40' : ''}">
          <span class="flex flex-col items-center rounded-2xl py-1 ${isToday ? 'bg-indigo-600 text-white shadow-[0_6px_14px_-6px_rgb(79_70_229/.8)]' : ''}">
            <span class="text-[11px] font-semibold uppercase ${isToday ? 'text-indigo-100' : off ? 'text-rose-500' : 'text-slate-500 dark:text-slate-400'}">${escapeHtml(weekdayShort(d.date))}</span>
            <span class="tabular text-lg font-bold leading-6">${dayNum}</span>
          </span>
          <span class="min-w-0">
            ${times ? `<span class="block">${times}</span>` : ''}
            <span class="mt-0.5 flex flex-wrap items-center gap-1">${chips}</span>
            ${d.note ? `<span class="mt-1 block truncate text-xs text-amber-700 dark:text-amber-300">${NOTE_ICON} ${escapeHtml(d.note)}</span>` : ''}
            ${d.record?.note ? `<span class="mt-0.5 block truncate text-xs text-slate-500 dark:text-slate-400">${escapeHtml(d.record.note)}</span>` : ''}
          </span>
          <span class="tabular text-right text-sm text-slate-500 dark:text-slate-400">${d.plannedWorked !== null && d.kind !== 'absence' ? formatMinutes(d.plannedWorked) : ''}</span>
          <span class="text-right text-sm">${actualCell(d, rules)}</span>
        </button>
      </li>`;
  }).join('');
}

/** Odstíny týdnů: lichý teplý, sudý studený; parita je vždy i napsaná. */
const WEEK_TONE = {
  odd: {
    header: 'bg-amber-50 text-amber-900 dark:bg-amber-950/30 dark:text-amber-100',
    badge: 'bg-amber-200 text-amber-900 dark:bg-amber-800/70 dark:text-amber-100',
  },
  even: {
    header: 'bg-sky-50 text-sky-900 dark:bg-sky-950/30 dark:text-sky-100',
    badge: 'bg-sky-200 text-sky-900 dark:bg-sky-800/70 dark:text-sky-100',
  },
};

/** Hlavička týdne: číslo týdne, lichý/sudý a rozsah dat (v rámci zobrazeného měsíce). */
function weekHeaderRow(d, days) {
  const inWeek = days.filter((x) => x.week === d.week);
  const from = formatDayMonth(inWeek[0].date);
  const to = formatDayMonth(inWeek[inWeek.length - 1].date);
  return `
      <li class="flex items-center gap-2 border-t border-slate-100 px-3 py-1.5 text-xs font-semibold first:border-t-0 sm:px-4 dark:border-slate-800/80 ${WEEK_TONE[d.parity].header}">
        <span class="rounded-md px-1.5 text-[10px] font-bold ${WEEK_TONE[d.parity].badge}">${escapeHtml(t(`parity.short.${d.parity}`))}</span>${escapeHtml(t('table.weekHeader', { week: d.week, parity: parityLabel(d.parity), from, to }))}
      </li>`;
}

/** Posune seznam tak, aby byl dnešek ve výřezu (jen v aktuálním měsíci). */
export function scrollPlanToToday() {
  const row = document.querySelector(`[data-plan-date="${todayStr()}"]`);
  if (row && !$('#tab-month').hidden) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/** Zobrazený měsíc (pro export CSV). */
export function getPlanMonth() {
  return { ...planMonth };
}

// Řádky čerstvě změněné uživatelem krátce zablikají (i když je snímek Firestore mezitím překreslí).
const flashUntil = new Map();
function markFlash(dates) {
  const until = performance.now() + 900;
  for (const date of dates) flashUntil.set(date, until);
}
const flashing = (date) => (flashUntil.get(date) ?? 0) > performance.now();

let summaryExpanded = false;
function renderSummaryToggle() {
  const btn = $('#btn-plan-summary-more');
  btn.textContent = t(summaryExpanded ? 'summary.less' : 'summary.more');
  btn.setAttribute('aria-expanded', String(summaryExpanded));
  $('#plan-summary-extra').classList.toggle('hidden', !summaryExpanded);
  $('#plan-summary-extra').classList.toggle('grid', summaryExpanded);
}

// ---------------------------------------------------------------------------
// Panel nastavení plánu (záložky Rozvrh a Pravidla)
// ---------------------------------------------------------------------------
let settingsTab = 'schedule';

function showSettingsTab(tab) {
  settingsTab = tab;
  for (const btn of document.querySelectorAll('[data-settings-tab]')) {
    const active = btn.dataset.settingsTab === tab;
    btn.setAttribute('aria-selected', String(active));
    btn.tabIndex = active ? 0 : -1;
    btn.classList.toggle('border-indigo-600', active);
    btn.classList.toggle('text-indigo-700', active);
    btn.classList.toggle('dark:text-indigo-300', active);
    btn.classList.toggle('border-transparent', !active);
    btn.classList.toggle('text-slate-500', !active);
    btn.classList.toggle('dark:text-slate-400', !active);
  }
  $('#panel-schedule').hidden = tab !== 'schedule';
  $('#form-plan-settings').hidden = tab !== 'rules';
}

export function openPlanSettings(tab = settingsTab) {
  showSettingsTab(tab);
  $('#dlg-plan-settings').showModal();
  document.querySelector(`[data-settings-tab="${tab}"]`).focus();
}

function setPlanMonth(next, direction = null) {
  planMonth = next;
  renderMonthPlan();
  reveal($('[data-swipe-month]'), direction);
}

function shiftPlanMonth(delta) {
  let { y, m } = planMonth;
  m += delta;
  if (m < 1) { m = 12; y--; }
  if (m > 12) { m = 1; y++; }
  setPlanMonth({ y, m }, delta > 0 ? 'next' : 'prev');
}

// ---------------------------------------------------------------------------
// Hromadné doplnění docházky
// ---------------------------------------------------------------------------
function fillCandidatesFor() {
  const { settings, records, overrides } = ctx.getState();
  return fillCandidates({ year: planMonth.y, month: planMonth.m, today: todayStr(), settings, records, overrides });
}

function describeFill(rec) {
  if (!rec.arrival) return typeLabel(rec.type);
  const abs = rec.absenceHours ? ` + ${typeLabel(rec.type).toLowerCase()} ${formatMinutes(Math.round(rec.absenceHours * 60))} h` : '';
  return `${rec.arrival}–${rec.departure}${abs}`;
}

function openBulkFill() {
  const list = fillCandidatesFor();
  if (!list.length) return;
  $('#fill-list').innerHTML = list.map((c) => `
    <li class="flex items-center justify-between gap-3 py-2">
      <span>${formatDateShort(c.date)} <span class="text-xs text-slate-500 dark:text-slate-400">${escapeHtml(weekdayShort(c.date))}</span></span>
      <span class="tabular text-right font-medium">${escapeHtml(describeFill(c.record))}${c.before?.arrival ? `<span class="block text-[11px] font-normal text-slate-500">${escapeHtml(t('fill.arrivalKept'))}</span>` : ''}</span>
    </li>`).join('');
  $('#fill-count').textContent = t('fill.count', { count: list.length });
  const dlg = $('#dlg-fill');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const errors = [];
    for (const c of list) {
      const err = ctx.saveRecord(c.record);
      if (err) errors.push(`${formatDateShort(c.date)}: ${err}`);
    }
    if (errors.length) toast(t('fill.someFailed', { errors: errors.join('; ') }), 'error');
    else toast(t('fill.done', { count: list.length }));
  }, { once: true });
}

// ---------------------------------------------------------------------------
// Přepsání času klepnutím v tabulce
// ---------------------------------------------------------------------------
const timeLabel = (field, date) => `${t(`field.${field}`)} · ${formatDateShort(date)}`;

/**
 * Proběhlý den a dnešek přepisují docházku, budoucí den výjimku plánu (pevný příchod/odchod).
 * @returns {boolean} false = čas tu přepsat nejde, řádek se otevře jako dřív
 */
function editTime(d, field) {
  if (!d) return false;
  const today = todayStr();
  const planned = field === 'arrival' ? d.arrival : d.plannedLeave;
  if (d.date <= today) {
    ctx.editRecordTime(d.date, field, planned);
    return true;
  }
  if (!canEditOverride(d, today)) return false;
  editOverrideTime(d, field, planned);
  return true;
}

async function editOverrideTime(d, field, planned) {
  const key = field === 'arrival' ? 'arriveAt' : 'leaveAt';
  const { overrides, settings } = ctx.getState();
  const current = overrides.find((o) => o.date === d.date);
  const value = await pickTime({ value: current?.[key] ?? planned ?? '', label: timeLabel(field, d.date) });
  if (value === null) return;
  const ov = {
    date: d.date, absenceType: null, absenceHours: null, arriveAt: null, leaveAt: null,
    workedHours: null, clearFixed: null, anchorStrength: null, note: '', ...current, [key]: value || null,
  };
  if (isEmptyOverride(ov)) {
    ctx.deleteOverride(d.date);
    toast(t('ov.deleted'));
    return;
  }
  const { error, warnings } = validateOverride(ov, settings);
  if (error) return toast(tr(error), 'error');
  ctx.saveOverride(ov);
  markFlash([d.date]);
  toast(t(warnings.length ? 'ov.savedWarnings' : 'ov.saved'));
}

// ---------------------------------------------------------------------------
// Výjimka dne
// ---------------------------------------------------------------------------
let overrideDate = null;

function overrideFromForm() {
  const f = $('#form-override');
  const clearArr = f.clearArrival.checked && !f.clearArrival.disabled;
  const clearLv = f.clearLeave.checked && !f.clearLeave.disabled;
  return {
    date: overrideDate,
    absenceType: f.absenceType.value || null,
    absenceHours: f.absenceType.value && f.absenceHours.value !== '' ? f.absenceHours.valueAsNumber : null,
    arriveAt: f.arriveAt.value || null,
    leaveAt: f.leaveAt.value || null,
    workedHours: f.workedHours.value !== '' ? f.workedHours.valueAsNumber : null,
    clearFixed: clearArr && clearLv ? 'both' : clearArr ? 'arrival' : clearLv ? 'leave' : null,
    anchorStrength: f.anchorStrength.value || null,
    note: f.note.value,
  };
}

function updateOverrideDialog() {
  const f = $('#form-override');
  const ov = overrideFromForm();
  $('#ov-absence-hours').hidden = !ov.absenceType;
  $('#ov-note-count').textContent = `${f.note.value.length}/${NOTE_MAX}`;
  const { settings } = ctx.getState();
  const { error, warnings } = validateOverride(ov, settings);
  setError($('#ov-error'), error ? tr(error) : null);
  $('#ov-save').disabled = Boolean(error);
  const w = $('#ov-warnings');
  w.innerHTML = warnings.map((x) => `<li>⚠ ${escapeHtml(tr(x))}</li>`).join('');
  w.hidden = !warnings.length;

  if (!error) {
    const plan = currentPlan(isEmptyOverride(ov) ? { date: overrideDate, remove: true } : ov);
    const d = plan.days.find((x) => x.date === overrideDate);
    const parts = [];
    if (d.kind === 'absence') parts.push(t('ov.previewAbsence', { type: typeLabel(d.type).toLowerCase(), hours: h(d.credited) }));
    else if (d.window) {
      parts.push(t('ov.previewWindow', { hours: h(d.plannedWorked), arriveBy: d.window.arriveBy, leaveFrom: d.window.leaveFrom }));
    } else if (d.plannedWorked !== null) {
      parts.push(t('ov.previewPlan', {
        hours: h(d.plannedWorked),
        absence: d.absence ? t('ov.previewPlanAbsence', { hours: h(d.absence) }) : '',
        from: d.arrival ?? '—',
        to: d.plannedLeave ?? '—',
        computed: d.kind === 'regular' ? t(d.relaxed ? 'ov.previewRelaxed' : 'ov.previewComputed') : '',
      }));
    }
    parts.push(plan.summary.unbalanced ? tr(plan.warnings[0]) : t('ov.previewBalanced'));
    $('#ov-preview').textContent = parts.join(' · ');
  }
}

function absenceOptions() {
  const select = $('#form-override').absenceType;
  const value = select.value;
  select.innerHTML = `<option value="">${escapeHtml(t('ov.noAbsence'))}</option>${
    [DAY_TYPES.VACATION, DAY_TYPES.SICK, DAY_TYPES.DOCTOR, DAY_TYPES.COMP]
      .map((type) => `<option value="${type}">${escapeHtml(typeLabel(type))}</option>`).join('')}`;
  select.value = value;
}

export function openOverrideDialog(date) {
  overrideDate = date;
  const { overrides, settings } = ctx.getState();
  const ov = overrides.find((o) => o.date === date);
  const f = $('#form-override');
  f.absenceType.value = ov?.absenceType ?? '';
  f.absenceHours.value = ov?.absenceHours ?? '';
  f.arriveAt.value = ov?.arriveAt ?? '';
  f.leaveAt.value = ov?.leaveAt ?? '';
  f.workedHours.value = ov?.workedHours ?? '';
  f.note.value = ov?.note ?? '';
  f.anchorStrength.value = ov?.anchorStrength ?? '';
  $('#ov-anchor-hint').textContent = t('ov.anchorStrengthHint', { mode: t(`anchorStrength.${settings.anchorStrength}`).toLowerCase() });
  // zrušit lze jen pevný čas, který rozvrh pro tento den má
  const sched = scheduledDay(date, settings);
  for (const [field, name] of [['arriveAt', 'clearArrival'], ['leaveAt', 'clearLeave']]) {
    const key = name === 'clearArrival' ? 'arrival' : 'leave';
    const has = Boolean(sched[field]);
    f[name].disabled = !has;
    f[name].checked = has && (ov?.clearFixed === key || ov?.clearFixed === 'both');
    $(`#ov-clear-${key}-time`).textContent = has ? `(${sched[field]})` : t('ov.notInSchedule');
    $(`#ov-clear-${key}-wrap`).classList.toggle('opacity-50', !has);
  }
  const schedText = [
    sched.arriveAt && t('ov.schedArrival', { time: sched.arriveAt }),
    sched.leaveAt && t('ov.schedLeave', { time: sched.leaveAt }),
  ].filter(Boolean).join(', ');
  $('#ov-schedule').textContent = t('ov.schedule', {
    schedule: schedText || t('ov.noFixedTimes'), anchor: t(`anchor.${settings.anchorMode}`).toLowerCase(), time: settings.anchorTime,
  });
  $('#ov-title').textContent = formatDateLong(date);
  const { week } = isoWeek(date);
  $('#ov-sub').textContent = t('ov.sub', { week, parity: parityLabel(weekParity(date, settings.parityFlip)) });
  $('#ov-delete').hidden = !ov;
  updateOverrideDialog();
  $('#dlg-override').showModal();
}

// ---------------------------------------------------------------------------
// Hromadné zrušení pevných časů (s vrácením jedním krokem)
// ---------------------------------------------------------------------------
let lastBulk = null; // { ops, text: {key, params} } – poslední hromadná akce, vratná jedním krokem

function bulkClearOps() {
  const f = $('#form-bulk-clear');
  const { settings, overrides } = ctx.getState();
  return bulkClearFixed({ from: f.from.value, to: f.to.value, what: f.what.value, today: todayStr(), settings, overrides });
}

function updateBulkClear() {
  const f = $('#form-bulk-clear');
  const ops = f.from.value && f.to.value && f.from.value <= f.to.value ? bulkClearOps() : [];
  $('#bulk-clear-preview').textContent = ops.length
    ? t('bulk.preview', { count: ops.length, dates: ops.map((o) => formatDateShort(o.date)).join(', ') })
    : t('bulk.none');
  $('#bulk-clear-ok').disabled = !ops.length;
}

function openBulkClear() {
  const f = $('#form-bulk-clear');
  const today = todayStr();
  f.from.value = today;
  const last = new Date(Date.UTC(planMonth.y, planMonth.m, 0)).toISOString().slice(0, 10);
  f.to.value = last < today ? today : last;
  updateBulkClear();
  const dlg = $('#dlg-bulk-clear');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const ops = bulkClearOps();
    if (!ops.length) return;
    ctx.applyOverrides(ops.map((o) => ({ date: o.date, data: o.after })));
    lastBulk = {
      ops,
      text: { key: 'bulk.done', params: { what: { key: `bulk.${f.what.value}` }, count: ops.length, from: formatDateShort(f.from.value), to: formatDateShort(f.to.value) } },
    };
    renderBulkUndo();
  }, { once: true });
}

function renderBulkUndo() {
  $('#bulk-undo').hidden = !lastBulk;
  if (lastBulk) $('#bulk-undo-text').textContent = tr(lastBulk.text);
}

// ---------------------------------------------------------------------------
// Uvolnění kotvy: hromadně v rozsahu a doporučení při nevyrovnatelném měsíci
// ---------------------------------------------------------------------------
function bulkRelaxOps() {
  const f = $('#form-bulk-relax');
  const { settings, overrides } = ctx.getState();
  return bulkRelaxAnchor({ from: f.from.value, to: f.to.value, strength: f.strength.value, today: todayStr(), settings, overrides });
}

function updateBulkRelax() {
  const f = $('#form-bulk-relax');
  const ops = f.from.value && f.to.value && f.from.value <= f.to.value ? bulkRelaxOps() : [];
  $('#bulk-relax-hint').textContent = t(`anchorStrength.hint.${f.strength.value}`, { coreStart: ctx.getState().settings.coreStart, coreEnd: ctx.getState().settings.coreEnd });
  $('#bulk-relax-preview').textContent = ops.length
    ? t('bulk.preview', { count: ops.length, dates: ops.map((o) => formatDateShort(o.date)).join(', ') })
    : t('bulkRelax.none');
  $('#bulk-relax-ok').disabled = !ops.length;
}

function openBulkRelax() {
  const f = $('#form-bulk-relax');
  const today = todayStr();
  f.from.value = today;
  const last = new Date(Date.UTC(planMonth.y, planMonth.m, 0)).toISOString().slice(0, 10);
  f.to.value = last < today ? today : last;
  f.strength.value = 'soft';
  updateBulkRelax();
  const dlg = $('#dlg-bulk-relax');
  dlg.returnValue = '';
  dlg.showModal();
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    const ops = bulkRelaxOps();
    if (!ops.length) return;
    ctx.applyOverrides(ops.map((o) => ({ date: o.date, data: o.after })));
    lastBulk = {
      ops,
      text: { key: 'bulkRelax.done', params: { mode: { key: `anchorStrength.${f.strength.value}` }, count: ops.length, from: formatDateShort(f.from.value), to: formatDateShort(f.to.value) } },
    };
    renderBulkUndo();
  }, { once: true });
}

// „Ponechat“ skryje doporučení pro daný měsíc do obnovení stránky (nikam se neukládá)
const relaxDismissed = new Set();
let relaxSuggestion = null;

function renderRelaxHint(summary) {
  const box = $('#plan-relax-hint');
  const key = `${planMonth.y}-${planMonth.m}`;
  const monthEnd = new Date(Date.UTC(planMonth.y, planMonth.m, 0)).toISOString().slice(0, 10);
  relaxSuggestion = null;
  // jen pro měsíc, který ještě neskončil, a jen když je nevyrovnaný
  if (!summary.unbalanced || relaxDismissed.has(key) || monthEnd < todayStr()) {
    box.hidden = true;
    return;
  }
  const { settings, records, overrides } = ctx.getState();
  const sug = anchorRelaxSuggestion({ year: planMonth.y, month: planMonth.m, today: todayStr(), settings, records, overrides });
  // po uvolnění (nebo s uvolněnou kotvou v nastavení) už se nic nenabízí
  if (!sug || sug.reason === 'alreadyRelaxed') {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  $('#btn-relax-apply').hidden = !sug.helps;
  if (sug.helps) {
    relaxSuggestion = sug;
    $('#plan-relax-title').textContent = t('relax.title');
    const dates = sug.changed.map((d) => formatDayMonth(d)).join(', ');
    $('#plan-relax-text').textContent = [
      t('relax.preview', { hours: formatMinutes(sug.balanced), count: sug.changed.length, dates }),
      sug.after ? t('relax.partial', { hours: formatMinutes(Math.abs(sug.after)) }) : t('relax.full'),
    ].join(' ');
  } else {
    $('#plan-relax-title').textContent = t('relax.noHelpTitle');
    $('#plan-relax-text').textContent = t(sug.reason === 'noDays' ? 'relax.noDays' : 'relax.noEffect');
  }
}

function applyRelaxSuggestion() {
  const sug = relaxSuggestion;
  if (!sug) return;
  ctx.applyOverrides(sug.ops.map((o) => ({ date: o.date, data: o.after })));
  lastBulk = { ops: sug.ops, text: { key: 'relax.done', params: { count: sug.ops.length } } };
  renderBulkUndo();
}

function undoBulk() {
  if (!lastBulk) return;
  ctx.applyOverrides(lastBulk.ops.map((o) => ({ date: o.date, data: o.before })));
  toast(t('bulk.undone'));
  lastBulk = null;
  renderBulkUndo();
}

// ---------------------------------------------------------------------------
// Dovolená / nemoc v rozsahu od–do
// ---------------------------------------------------------------------------
function rangeResult() {
  const f = $('#form-range');
  return absenceRange({ from: f.from.value, to: f.to.value || f.from.value, type: f.type.value, records: ctx.getState().records });
}

function updateRangeDialog() {
  const f = $('#form-range');
  if (f.from.value && (!f.to.value || f.to.value < f.from.value)) f.to.value = f.from.value;
  const r = rangeResult();
  setError($('#range-error'), r.error ? tr(r.error) : null);
  const replaced = r.ops.filter((o) => o.before).length;
  const lines = r.error ? [] : [
    `<p class="font-semibold text-slate-800 dark:text-slate-100">${escapeHtml(t('range.preview', { count: r.ops.length, type: typeLabel(f.type.value).toLowerCase() }))}</p>`,
    r.skippedOff ? `<p>${escapeHtml(t('range.skippedOff', { count: r.skippedOff }))}</p>` : '',
    replaced ? `<p class="text-amber-700 dark:text-amber-400">${escapeHtml(t('range.replaced', { count: replaced }))}</p>` : '',
    r.kept.length ? `<p>${escapeHtml(t('range.kept', { count: r.kept.length, dates: r.kept.map(formatDayMonth).join(', ') }))}</p>` : '',
  ];
  $('#range-preview').innerHTML = lines.join('');
  $('#range-preview').hidden = Boolean(r.error);
  $('#range-ok').disabled = Boolean(r.error) || !r.ops.length;
}

export function openRangeDialog(date = todayStr()) {
  const f = $('#form-range');
  f.from.value = date;
  f.to.value = date;
  updateRangeDialog();
  const dlg = $('#dlg-range');
  dlg.returnValue = '';
  dlg.showModal();
}

function initRangeDialog() {
  const f = $('#form-range');
  f.addEventListener('input', updateRangeDialog);
  f.addEventListener('change', updateRangeDialog);
  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-open-range]')) openRangeDialog();
  });
  $('#dlg-range').addEventListener('close', () => {
    if ($('#dlg-range').returnValue !== 'ok') return;
    const r = rangeResult();
    if (r.error || !r.ops.length) return;
    const type = typeLabel(f.type.value);
    ctx.saveDays(r.ops.map((o) => ({ date: o.date, record: o.after })));
    markFlash(r.ops.map((o) => o.date));
    haptic();
    toast(t('range.saved', { count: r.ops.length, type: type.toLowerCase() }), 'success', {
      action: {
        label: t('entry.undo'),
        onClick() {
          ctx.saveDays(r.ops.map((o) => ({ date: o.date, record: o.before })));
          toast(t('entry.undone'));
        },
      },
    });
  });
}

// ---------------------------------------------------------------------------
// Inicializace a vykreslení
// ---------------------------------------------------------------------------
export function initPlanView(context) {
  ctx = context;
  absenceOptions();
  onLanguageChange(absenceOptions);

  $('#plan-weeks').addEventListener('change', onScheduleChange);
  $('#form-plan-settings').addEventListener('change', onSettingsChange);
  $('#form-plan-settings').addEventListener('submit', (e) => e.preventDefault());
  $('#btn-plan-prev').addEventListener('click', () => shiftPlanMonth(-1));
  $('#btn-plan-next').addEventListener('click', () => shiftPlanMonth(1));
  $('#btn-plan-today').addEventListener('click', () => {
    const d = new Date();
    const next = { y: d.getFullYear(), m: d.getMonth() + 1 };
    const dir = next.y * 12 + next.m > planMonth.y * 12 + planMonth.m ? 'next' : next.y * 12 + next.m < planMonth.y * 12 + planMonth.m ? 'prev' : null;
    setPlanMonth(next, dir);
    scrollPlanToToday();
  });
  $('#btn-bulk-fill').addEventListener('click', openBulkFill);
  $('#btn-plan-settings').addEventListener('click', () => openPlanSettings());
  $('#btn-plan-settings-close').addEventListener('click', () => $('#dlg-plan-settings').close());
  $('#dlg-plan-settings').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close(); // klik na pozadí
  });
  const tabs = [...document.querySelectorAll('[data-settings-tab]')];
  for (const btn of tabs) {
    btn.addEventListener('click', () => showSettingsTab(btn.dataset.settingsTab));
    // šipky mezi záložkami (vzor WAI-ARIA tabs)
    btn.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const next = tabs[(tabs.indexOf(btn) + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      showSettingsTab(next.dataset.settingsTab);
      next.focus();
    });
  }
  showSettingsTab('schedule');
  $('#btn-plan-summary-more').addEventListener('click', () => {
    summaryExpanded = !summaryExpanded;
    renderSummaryToggle();
  });
  $('#btn-bulk-clear').addEventListener('click', openBulkClear);
  $('#btn-bulk-relax').addEventListener('click', openBulkRelax);
  $('#form-bulk-relax').addEventListener('input', updateBulkRelax);
  $('#form-bulk-relax').addEventListener('change', updateBulkRelax);
  $('#btn-relax-apply').addEventListener('click', applyRelaxSuggestion);
  $('#btn-relax-keep').addEventListener('click', () => {
    relaxDismissed.add(`${planMonth.y}-${planMonth.m}`);
    $('#plan-relax-hint').hidden = true;
  });
  $('#form-bulk-clear').addEventListener('input', updateBulkClear);
  $('#form-bulk-clear').addEventListener('change', updateBulkClear);
  $('#btn-bulk-undo').addEventListener('click', undoBulk);
  $('#btn-bulk-undo-close').addEventListener('click', () => { lastBulk = null; renderBulkUndo(); });
  $('#form-rules').addEventListener('change', updateRulesDialog);
  $('#form-rules').addEventListener('input', updateRulesDialog);
  $('#plan-days').addEventListener('click', (e) => {
    const row = e.target.closest('[data-plan-date]');
    if (!row) return;
    const date = row.dataset.planDate;
    const d = currentPlan().days.find((x) => x.date === date);
    const timeEl = e.target.closest('[data-edit-time]');
    if (timeEl && editTime(d, timeEl.dataset.editTime)) return;
    if (canEditOverride(d, todayStr())) openOverrideDialog(date);
    else ctx.openDayDialog(date);
  });
  swipeable($('[data-swipe-month]'), (dir) => shiftPlanMonth(dir === 'next' ? 1 : -1));

  // Méně používané akce měsíce jsou v nabídce „⋯“ (méně voleb na očích)
  const moreBtn = $('#btn-month-more');
  const menu = $('#month-menu');
  const setMenu = (open) => {
    menu.hidden = !open;
    moreBtn.setAttribute('aria-expanded', String(open));
  };
  moreBtn.addEventListener('click', (e) => { e.stopPropagation(); setMenu(menu.hidden); });
  menu.addEventListener('click', () => setMenu(false));
  document.addEventListener('click', (e) => { if (!e.target.closest('#month-menu')) setMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setMenu(false); });
  $('#btn-legend').addEventListener('click', () => $('#dlg-legend').showModal());

  initRangeDialog();

  const ovForm = $('#form-override');
  ovForm.addEventListener('input', updateOverrideDialog);
  ovForm.addEventListener('change', updateOverrideDialog);
  ovForm.addEventListener('submit', (e) => {
    if (e.submitter?.value !== 'save') return;
    const ov = overrideFromForm();
    if (validateOverride(ov, ctx.getState().settings).error) {
      e.preventDefault();
      return;
    }
    if (isEmptyOverride(ov)) {
      ctx.deleteOverride(overrideDate);
      toast(t('ov.deleted'));
      return;
    }
    ctx.saveOverride(ov);
    toast(t(validateOverride(ov, ctx.getState().settings).warnings.length ? 'ov.savedWarnings' : 'ov.saved'));
  });
  $('#ov-delete').addEventListener('click', async () => {
    const date = overrideDate;
    $('#dlg-override').close();
    if (!(await confirmDialog(t('ov.confirmDelete', { date: formatDateShort(date) }), t('ov.delete')))) return;
    ctx.deleteOverride(date);
    toast(t('ov.deleted'));
  });
}

export function renderPlanView() {
  const { settings } = ctx.getState();
  $('#plan-week').innerHTML = weekBadgeHtml(settings);
  // průměr běžného dne aktuálního měsíce pro rozvrh
  const d = new Date();
  const { records, overrides } = ctx.getState();
  const cur = buildMonthPlan({ year: d.getFullYear(), month: d.getMonth() + 1, today: todayStr(), settings, records, overrides });
  renderWeeks(settings, cur.summary.averageRegular);
  renderSettingsForm(settings);
  renderMonthPlan();
  renderBulkUndo();
  if ($('#dlg-override').open) updateOverrideDialog();
}
