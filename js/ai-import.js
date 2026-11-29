// UI importu docházky z obrázků přes AI (dialog #dlg-ai). Načítá se dynamicky až po klepnutí,
// aby úsporné pohledy (?view=compact|quick) zůstaly lehké.
// Tok: obrázky (vyfotit / nahrát, výřez u každého) → poskytovatel a model → zpracování →
// náhled s porovnáním proti tabulce → uložení zaškrtnutých dnů (s „Zpět“).
import {
  t, tr, onLanguageChange, applyTranslations, formatDayMonth, weekdayShort, getLanguage,
} from './i18n.js';
import {
  $, escapeHtml, todayStr, toast, setError,
} from './ui.js';
import { DAY_TYPES } from './calc.js';
import {
  normalizeExtracted, buildImportRows, updateRow, importOps, summarizeRows, IMPORT_STATUS,
} from './ai-diff.js';
import {
  PROVIDERS, PROVIDER_IDS, listModels, extractAttendance, buildAttempts, recommendedModel, AiError,
} from './ai-providers.js';
import {
  loadImage, renderForAi, thumbnail, previewUrl, clampCrop, isFullCrop, FULL_CROP, MAX_IMAGES,
} from './ai-images.js';
import { enhanceTimeInputs } from './time24.js';

let ctx; // { uid(), records(): Map, rules(), balanceWithout(date), planMonth(): {y, m}, saveDays(ops), loadAi(), saveAi(patch) }
let ai = { keys: {}, provider: null, models: {} }; // users/{uid}/settings/ai
let aiUid = null; // pro koho je `ai` načtené (jiný uživatel → načíst znovu)
const modelCache = new Map(); // provider → [{id, label}] (jen v paměti relace)
let images = []; // [{ id, source, crop, thumb }]
let rows = [];
let warnings = [];
let busy = null; // AbortController běžícího požadavku
let cropping = null; // { img, crop, url }
let nextId = 1;

const errorText = (err) => (err instanceof AiError
  ? t(err.code, { status: '', message: '', ...err.params })
  : t('ai.error.generic', { message: err?.message ?? String(err) }));

// ---------------------------------------------------------------------------
// Nastavení AI (klíče, poskytovatel, model)
// ---------------------------------------------------------------------------
const configured = () => PROVIDER_IDS.filter((id) => ai.keys?.[id]);

async function ensureAiLoaded() {
  const uid = ctx.uid();
  if (aiUid === uid) return;
  modelCache.clear();
  ai = { keys: {}, models: {} };
  try {
    ai = { keys: {}, models: {}, ...(await ctx.loadAi()) };
    aiUid = uid;
  } catch (err) {
    console.error(err);
    setError($('#ai-error'), t('ai.error.loadSettings', { message: err.message }));
  }
}

function renderKeys() {
  const f = $('#form-ai-keys');
  for (const id of PROVIDER_IDS) {
    f.elements[id].value = ai.keys?.[id] ?? '';
    $(`[data-ai-key-link="${id}"]`).href = PROVIDERS[id].keyUrl;
  }
  $('#ai-keys').open = configured().length === 0;
}

async function saveKeys() {
  // bez načteného nastavení by prázdná pole přepsala klíče uložené ve Firestore
  if (aiUid !== ctx.uid()) {
    await ensureAiLoaded();
    if (aiUid !== ctx.uid()) return;
  }
  const f = $('#form-ai-keys');
  // zapíší se jen změněné klíče (merge), ostatní uložené zůstanou beze změny
  const changed = {};
  for (const id of PROVIDER_IDS) {
    const value = f.elements[id].value.trim();
    if (value !== (ai.keys?.[id] ?? '')) changed[id] = value;
  }
  if (!Object.keys(changed).length) { $('#ai-keys').open = false; return; }
  for (const id of Object.keys(changed)) modelCache.delete(id);
  ai.keys = { ...ai.keys, ...changed };
  if (!ai.keys[ai.provider]) ai.provider = configured()[0] ?? null;
  try {
    await ctx.saveAi({ keys: changed, provider: ai.provider });
    toast(t('ai.keysSaved'));
  } catch (err) {
    toast(t('ai.error.saveSettings', { message: err.message }), 'error');
  }
  $('#ai-keys').open = configured().length === 0;
  renderProviders();
}

function renderProviders() {
  const sel = $('#ai-provider');
  const list = configured();
  sel.innerHTML = list.length
    ? list.map((id) => `<option value="${id}">${escapeHtml(PROVIDERS[id].label)}</option>`).join('')
    : `<option value="">${escapeHtml(t('ai.noKey'))}</option>`;
  sel.disabled = !list.length;
  if (!list.includes(ai.provider)) ai.provider = list[0] ?? null;
  sel.value = ai.provider ?? '';
  renderModels();
}

async function renderModels({ reload = false } = {}) {
  const sel = $('#ai-model');
  const provider = ai.provider;
  setError($('#ai-model-error'), null);
  if (!provider) {
    sel.innerHTML = '';
    sel.disabled = true;
    updateRunButton();
    return;
  }
  if (reload) modelCache.delete(provider);
  if (!modelCache.has(provider)) {
    sel.innerHTML = `<option value="">${escapeHtml(t('ai.loadingModels'))}</option>`;
    sel.disabled = true;
    updateRunButton();
    try {
      modelCache.set(provider, await listModels(provider, ai.keys[provider]));
    } catch (err) {
      if (ai.provider !== provider) return;
      sel.innerHTML = '';
      setError($('#ai-model-error'), errorText(err));
      updateRunButton();
      return;
    }
    if (ai.provider !== provider) return; // mezitím přepnuto
  }
  const models = modelCache.get(provider);
  sel.innerHTML = models.map((m) => `<option value="${escapeHtml(m.id)}">${escapeHtml(m.label)}</option>`).join('');
  sel.disabled = !models.length;
  if (!models.length) setError($('#ai-model-error'), t('ai.noModels'));
  const remembered = ai.models?.[provider];
  const pick = [remembered, recommendedModel(provider, models)].find((id) => id && models.some((m) => m.id === id)) ?? models[0]?.id ?? '';
  sel.value = pick;
  updateRunButton();
}

function onModelChange() {
  const model = $('#ai-model').value;
  if (!ai.provider || !model) return;
  ai.models = { ...ai.models, [ai.provider]: model };
  ctx.saveAi({ provider: ai.provider, models: { [ai.provider]: model } }).catch(() => {});
}

// ---------------------------------------------------------------------------
// Obrázky a výřez
// ---------------------------------------------------------------------------
async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/'));
  setError($('#ai-error'), null);
  for (const file of files) {
    if (images.length >= MAX_IMAGES) {
      setError($('#ai-error'), t('ai.tooManyImages', { max: MAX_IMAGES }));
      break;
    }
    try {
      const source = await loadImage(file);
      images.push({ id: nextId++, source, crop: { ...FULL_CROP }, thumb: await thumbnail(source) });
    } catch (err) {
      console.error(err);
      setError($('#ai-error'), t('ai.error.image', { name: file.name }));
    }
  }
  renderThumbs();
}

function renderThumbs() {
  const box = $('#ai-thumbs');
  box.innerHTML = images.map((img, i) => `
    <li class="relative overflow-hidden rounded-2xl bg-slate-100 ring-1 ring-slate-900/[.06] dark:bg-slate-800 dark:ring-white/10">
      <button type="button" data-ai-crop="${img.id}" class="block aspect-[4/3] w-full" title="${escapeHtml(t('ai.cropTitle'))}">
        <img src="${img.thumb}" alt="${escapeHtml(t('ai.imageAlt', { n: i + 1 }))}" class="h-full w-full object-contain">
      </button>
      <span class="chip pointer-events-none absolute bottom-1.5 left-1.5 bg-white/90 text-slate-700 dark:bg-slate-900/90 dark:text-slate-200">${isFullCrop(img.crop) ? escapeHtml(t('ai.wholeImage')) : `✂ ${escapeHtml(t('ai.cropped'))}`}</span>
      <button type="button" data-ai-remove="${img.id}" class="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-slate-900/70 text-sm text-white hover:bg-slate-900" aria-label="${escapeHtml(t('ai.removeImage'))}">✕</button>
    </li>`).join('');
  $('#ai-thumbs-empty').hidden = images.length > 0;
  updateRunButton();
}

async function openCrop(id) {
  const img = images.find((x) => x.id === id);
  if (!img) return;
  cropping = { img, crop: { ...img.crop }, url: await previewUrl(img.source) };
  $('#ai-crop-img').src = cropping.url;
  $('#ai-main').hidden = true;
  $('#ai-crop').hidden = false;
  $('#dlg-ai').scrollTop = 0; // editor začíná nahoře, tlačítka jsou v lepivé liště dole
  renderCropBox();
}

function closeCrop(apply) {
  if (!cropping) return;
  const { img, crop, url } = cropping;
  cropping = null;
  URL.revokeObjectURL(url);
  $('#ai-crop').hidden = true;
  $('#ai-main').hidden = false;
  if (apply) {
    img.crop = clampCrop(crop);
    thumbnail(img.source, img.crop).then((thumb) => { img.thumb = thumb; renderThumbs(); });
  }
}

function renderCropBox() {
  if (!cropping) return;
  const { x, y, w, h } = cropping.crop;
  const box = $('#ai-crop-box');
  Object.assign(box.style, {
    left: `${x * 100}%`, top: `${y * 100}%`, width: `${w * 100}%`, height: `${h * 100}%`,
  });
}

/** Tažení výřezu: uvnitř = posun, roh = změna velikosti, mimo = nový obdélník. */
function initCropDrag() {
  const stage = $('#ai-crop-stage');
  // iOS Safari nerespektuje CSS touch-action: none – bez zrušení touch událostí prst posouvá
  // stránku/dialog a pointer události skončí pointercancel. Listener musí být non-passive.
  const blockScroll = (e) => { if (cropping) e.preventDefault(); };
  stage.addEventListener('touchstart', blockScroll, { passive: false });
  stage.addEventListener('touchmove', blockScroll, { passive: false });
  stage.addEventListener('pointerdown', (e) => {
    if (!cropping) return;
    e.preventDefault();
    const rect = $('#ai-crop-img').getBoundingClientRect();
    const pos = (ev) => ({
      x: Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width)),
      y: Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height)),
    });
    const start = pos(e);
    const startCrop = { ...cropping.crop };
    const handle = e.target.closest('[data-crop-handle]')?.dataset.cropHandle;
    const inside = e.target.closest('#ai-crop-box');
    const mode = handle ?? (inside ? 'move' : 'new');
    stage.setPointerCapture(e.pointerId);
    const move = (ev) => {
      const p = pos(ev);
      const dx = p.x - start.x;
      const dy = p.y - start.y;
      let c;
      if (mode === 'move') {
        c = { ...startCrop, x: startCrop.x + dx, y: startCrop.y + dy };
      } else if (mode === 'new') {
        c = {
          x: Math.min(start.x, p.x), y: Math.min(start.y, p.y), w: Math.abs(dx), h: Math.abs(dy),
        };
      } else {
        // roh: nw / ne / sw / se – protilehlý roh zůstává na místě
        const left = mode.includes('w') ? startCrop.x + dx : startCrop.x;
        const right = mode.includes('e') ? startCrop.x + startCrop.w + dx : startCrop.x + startCrop.w;
        const top = mode.includes('n') ? startCrop.y + dy : startCrop.y;
        const bottom = mode.includes('s') ? startCrop.y + startCrop.h + dy : startCrop.y + startCrop.h;
        c = {
          x: Math.min(left, right), y: Math.min(top, bottom), w: Math.abs(right - left), h: Math.abs(bottom - top),
        };
      }
      cropping.crop = clampCrop(c);
      renderCropBox();
    };
    const up = () => {
      stage.removeEventListener('pointermove', move);
      stage.removeEventListener('pointerup', up);
      stage.removeEventListener('pointercancel', up);
    };
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
  });
}

// ---------------------------------------------------------------------------
// Zpracování a náhled
// ---------------------------------------------------------------------------
function updateRunButton() {
  $('#ai-run').disabled = Boolean(busy) || !images.length || !ai.provider || !$('#ai-model').value;
}

let answeredBy = null; // pokus, který odpověděl (když to nebyl zvolený model)

const attemptLabel = (a) => `${PROVIDERS[a.provider].label} · ${a.model}`;

async function run() {
  const provider = ai.provider;
  const model = $('#ai-model').value;
  if (!provider || !model || !images.length) return;
  busy = new AbortController();
  updateRunButton();
  setError($('#ai-error'), null);
  $('#ai-preview').hidden = true; // starý náhled by se pletl s novým během
  $('#ai-status').hidden = false;
  $('#ai-status-text').textContent = t('ai.processing', { count: images.length, provider: PROVIDERS[provider].label });
  $('#ai-status-note').textContent = '';
  const started = Date.now();
  const tick = () => { $('#ai-status-time').textContent = t('ai.elapsed', { seconds: Math.round((Date.now() - started) / 1000) }); };
  tick();
  const timer = setInterval(tick, 1000);
  try {
    const payload = [];
    for (const img of images) payload.push(await renderForAi(img.source, img.crop));
    const { y, m } = ctx.planMonth();
    // zvolený model, další modely téhož poskytovatele, pak ostatní poskytovatelé s klíčem
    const attempts = buildAttempts({
      provider, model, keys: ai.keys, models: Object.fromEntries(modelCache), remembered: ai.models,
    });
    const { raw, attempt } = await extractAttendance({
      attempts,
      keys: ai.keys,
      images: payload,
      context: { year: y, month: m, today: todayStr(), language: getLanguage() },
      signal: busy.signal,
      onRetry({ attempt: a, retry, previous }) {
        const why = t(previous?.transient ? 'ai.reason.busy' : 'ai.reason.failed');
        $('#ai-status-note').textContent = retry > 0
          ? t('ai.retryingSame', { model: attemptLabel(a), reason: why })
          : t('ai.retrying', { model: attemptLabel(a), reason: why });
      },
    });
    answeredBy = attempt.provider === provider && attempt.model === model ? null : attempt;
    const result = normalizeExtracted(raw);
    warnings = result.warnings;
    if (result.dropped) warnings.push(t('ai.dropped', { count: result.dropped }));
    rows = buildImportRows(result.days, ctx.records(), ctx.rules(), ctx.balanceWithout);
    renderPreview();
    $('#ai-preview').scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    if (!(err instanceof AiError && err.code === 'ai.error.aborted')) {
      console.error(err);
      setError($('#ai-error'), errorText(err));
    }
  } finally {
    clearInterval(timer);
    busy = null;
    $('#ai-status').hidden = true;
    updateRunButton();
  }
}

const STATUS_CHIP = {
  new: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-200',
  same: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300',
  conflict: 'bg-amber-100 text-amber-800 dark:bg-amber-900/60 dark:text-amber-200',
  invalid: 'bg-rose-100 text-rose-800 dark:bg-rose-900/60 dark:text-rose-200',
};

function describe(r) {
  if (!r) return t('ai.empty');
  const type = r.type ?? DAY_TYPES.WORK;
  const times = r.arrival || r.departure ? `${r.arrival ?? '–'}–${r.departure ?? '–'}` : '';
  if (type === DAY_TYPES.WORK) return times || t('ai.empty');
  const label = t(`type.${type}`);
  const hours = r.absenceHours ? ` ${r.absenceHours} h` : '';
  return [`${label}${hours}`, times].filter(Boolean).join(', ');
}

function rowHtml(r, i) {
  const typeOptions = Object.values(DAY_TYPES)
    .map((type) => `<option value="${type}" ${type === r.after.type ? 'selected' : ''}>${escapeHtml(t(`type.${type}`))}</option>`).join('');
  const timed = r.after.type === DAY_TYPES.WORK || r.after.absenceHours != null;
  const selectable = r.status !== IMPORT_STATUS.SAME && r.status !== IMPORT_STATUS.INVALID;
  const flags = [
    r.confidence === 'low' ? `<span class="chip bg-orange-100 text-orange-800 dark:bg-orange-900/60 dark:text-orange-200">${escapeHtml(t('ai.lowConfidence'))}</span>` : '',
    r.ambiguous ? `<span class="chip bg-orange-100 text-orange-800 dark:bg-orange-900/60 dark:text-orange-200">${escapeHtml(t('ai.ambiguous'))}</span>` : '',
  ].join('');
  return `
    <li class="px-3 py-3 sm:px-4 ${r.status === IMPORT_STATUS.SAME ? 'opacity-60' : ''}" data-ai-row="${i}">
      <div class="flex items-start gap-3">
        <input type="checkbox" data-ai-check class="mt-1 h-5 w-5 shrink-0 rounded border-slate-300 text-indigo-600 dark:border-slate-600" ${r.checked ? 'checked' : ''} ${selectable ? '' : 'disabled'} aria-label="${escapeHtml(t('ai.include', { date: formatDayMonth(r.date) }))}">
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="font-semibold tabular">${escapeHtml(weekdayShort(r.date))} ${escapeHtml(formatDayMonth(r.date))}</span>
            <span class="chip ${STATUS_CHIP[r.status]}">${escapeHtml(t(`ai.status.${r.status}`))}</span>${flags}
          </div>
          ${r.before && r.status !== IMPORT_STATUS.NEW ? `<p class="mt-0.5 text-xs text-slate-500 dark:text-slate-400">${escapeHtml(t('ai.inTable', { value: describe(r.before) }))}</p>` : ''}
          <div class="mt-2 flex flex-wrap items-center gap-2">
            <select data-ai-field="type" class="rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800" aria-label="${escapeHtml(t('field.dayType'))}">${typeOptions}</select>
            ${timed ? `
            <input type="time" data-time24 data-ai-field="arrival" value="${escapeHtml(r.after.arrival ?? '')}" class="tabular w-28 rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800" aria-label="${escapeHtml(t('field.arrival'))}">
            <span aria-hidden="true">–</span>
            <input type="time" data-time24 data-ai-field="departure" value="${escapeHtml(r.after.departure ?? '')}" class="tabular w-28 rounded-xl border border-slate-300 bg-white px-2 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800" aria-label="${escapeHtml(t('field.departure'))}">` : ''}
          </div>
          ${r.error ? `<p class="mt-1 text-xs text-rose-600 dark:text-rose-400">${escapeHtml(tr(r.error))}</p>` : ''}
          ${r.found.note ? `<p class="mt-1 text-xs text-slate-500 dark:text-slate-400">${escapeHtml(t('ai.noteFound', { note: r.found.note }))}</p>` : ''}
        </div>
      </div>
    </li>`;
}

function renderPreview() {
  const box = $('#ai-preview');
  box.hidden = false;
  renderSummary();
  const w = $('#ai-warnings');
  w.innerHTML = warnings.map((x) => `<li>${escapeHtml(x)}</li>`).join('');
  w.hidden = !warnings.length;
  $('#ai-rows').innerHTML = rows.map(rowHtml).join('');
  $('#ai-rows-card').hidden = !rows.length;
  enhanceTimeInputs($('#ai-rows'));
  renderSaveButton();
}

function renderSummary() {
  const c = summarizeRows(rows);
  const text = rows.length
    ? t('ai.summary', { count: rows.length, new: c.new, conflict: c.conflict, same: c.same, invalid: c.invalid })
    : t('ai.nothingFound');
  $('#ai-summary').textContent = answeredBy ? `${text} ${t('ai.answeredBy', { model: attemptLabel(answeredBy) })}` : text;
}

function renderSaveButton() {
  const count = importOps(rows).length;
  const btn = $('#ai-save');
  btn.disabled = !count;
  btn.textContent = t('ai.save', { count });
}

function onRowsChange(e) {
  const li = e.target.closest('[data-ai-row]');
  if (!li) return;
  const i = Number(li.dataset.aiRow);
  if (e.target.matches('[data-ai-check]')) {
    rows[i].checked = e.target.checked;
    renderSaveButton();
    return;
  }
  const field = e.target.dataset.aiField;
  if (!field) return;
  const value = e.target.value || null;
  rows[i] = updateRow(rows[i], { [field]: value }, ctx.rules(), ctx.balanceWithout);
  const tmp = document.createElement('ul');
  tmp.innerHTML = rowHtml(rows[i], i);
  li.replaceWith(tmp.firstElementChild);
  enhanceTimeInputs($('#ai-rows'));
  renderSummary();
  renderSaveButton();
}

function save() {
  const ops = importOps(rows);
  if (!ops.length) return;
  ctx.saveDays(ops.map((o) => ({ date: o.date, record: o.after })));
  toast(t('ai.saved', { count: ops.length }), 'success', {
    action: {
      label: t('entry.undo'),
      onClick() {
        ctx.saveDays(ops.map((o) => ({ date: o.date, record: o.before })));
        toast(t('entry.undone'));
      },
    },
  });
  reset();
  $('#dlg-ai').close();
}

function reset() {
  busy?.abort();
  images = [];
  rows = [];
  warnings = [];
  closeCrop(false);
  renderThumbs();
  $('#ai-preview').hidden = true;
  setError($('#ai-error'), null);
}

// ---------------------------------------------------------------------------
// Vstupní body
// ---------------------------------------------------------------------------
let initialized = false;

function init(context) {
  ctx = context;
  initialized = true;
  $('#ai-btn-camera').addEventListener('click', () => $('#ai-input-camera').click());
  $('#ai-btn-files').addEventListener('click', () => $('#ai-input-files').click());
  for (const id of ['#ai-input-camera', '#ai-input-files']) {
    $(id).addEventListener('change', async (e) => {
      await addFiles(e.target.files);
      e.target.value = ''; // stejný soubor půjde vybrat znovu
    });
  }
  $('#ai-thumbs').addEventListener('click', (e) => {
    const remove = e.target.closest('[data-ai-remove]');
    if (remove) {
      images = images.filter((x) => x.id !== Number(remove.dataset.aiRemove));
      renderThumbs();
      return;
    }
    const crop = e.target.closest('[data-ai-crop]');
    if (crop) openCrop(Number(crop.dataset.aiCrop));
  });
  initCropDrag();
  $('#ai-crop-done').addEventListener('click', () => closeCrop(true));
  $('#ai-crop-cancel').addEventListener('click', () => closeCrop(false));
  $('#ai-crop-reset').addEventListener('click', () => { cropping.crop = { ...FULL_CROP }; renderCropBox(); });
  $('#ai-provider').addEventListener('change', (e) => {
    ai.provider = e.target.value || null;
    ctx.saveAi({ provider: ai.provider }).catch(() => {});
    renderModels();
  });
  $('#ai-model').addEventListener('change', () => { onModelChange(); updateRunButton(); });
  $('#ai-models-reload').addEventListener('click', () => renderModels({ reload: true }));
  $('#form-ai-keys').addEventListener('submit', (e) => { e.preventDefault(); saveKeys(); });
  $('#ai-keys-toggle').addEventListener('change', (e) => {
    for (const id of PROVIDER_IDS) $('#form-ai-keys').elements[id].type = e.target.checked ? 'text' : 'password';
  });
  $('#ai-run').addEventListener('click', run);
  $('#ai-cancel').addEventListener('click', () => busy?.abort());
  $('#ai-rows').addEventListener('change', onRowsChange);
  $('#ai-save').addEventListener('click', save);
  $('#ai-close').addEventListener('click', () => $('#dlg-ai').close());
  $('#dlg-ai').addEventListener('close', () => { busy?.abort(); closeCrop(false); });
  onLanguageChange(() => {
    if (!$('#dlg-ai').open) return;
    applyTranslations($('#dlg-ai'));
    renderThumbs();
    if (rows.length) renderPreview();
  });
}

/** Otevře dialog importu (při prvním volání ho inicializuje a načte nastavení AI). */
export async function openAiImport(context) {
  if (!initialized) init(context);
  const dlg = $('#dlg-ai');
  dlg.showModal();
  renderThumbs();
  await ensureAiLoaded();
  renderKeys();
  renderProviders();
}
