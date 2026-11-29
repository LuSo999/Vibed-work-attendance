// Adaptéry AI poskytovatelů (Claude, ChatGPT, Gemini) volané přímo z prohlížeče klíčem uživatele.
// Každý adaptér má čisté funkce buildXxx() → {url, init} a parseXxx(json) → data, aby šly
// testovat bez sítě; fetch obstarávají listModels() a extractAttendance().
// Pozn.: projekt nemá build krok ani závislosti, proto raw fetch místo SDK poskytovatelů.
// Klíč se posílá jen v hlavičce (nikdy v URL) a nikam se neloguje.

/** Schéma odpovědi (JSON Schema; společné všem poskytovatelům). */
export const EXTRACT_SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['days', 'warnings'],
  properties: {
    days: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['date', 'type', 'arrival', 'departure', 'absenceHours', 'note', 'confidence'],
        properties: {
          date: { type: 'string', description: 'Day in YYYY-MM-DD format.' },
          type: { type: 'string', enum: ['work', 'vacation', 'sick', 'doctor', 'comp'] },
          arrival: { type: ['string', 'null'], description: 'Arrival time HH:MM (24h) or null when not shown.' },
          departure: { type: ['string', 'null'], description: 'Departure time HH:MM (24h) or null when not shown.' },
          absenceHours: { type: ['number', 'null'], description: 'Hours of partial absence (e.g. doctor 2 h), null for a whole day or a work day.' },
          note: { type: 'string', description: 'Short note from the sheet, empty string if none.' },
          confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
        },
      },
    },
    warnings: {
      type: 'array',
      items: { type: 'string' },
      description: 'Problems worth telling the user (unreadable parts, more people on the sheet, missing year…).',
    },
  },
});

/**
 * Zadání pro model (anglicky – modely ho čtou nejspolehlivěji; texty pro uživatele jsou v i18n).
 * @param {{ year: number, month: number, today: string, language: 'cs'|'en' }} ctx
 */
export function buildPrompt({ year, month, today, language }) {
  const mm = String(month).padStart(2, '0');
  return [
    'You read work attendance records from images (screenshots of an attendance system, photos of a monitor, or paper sheets).',
    'Extract one entry per day that has any attendance data, for ONE person.',
    `Today is ${today}. The user is looking at ${year}-${mm}; when an image shows no year (or no month), assume ${year}-${mm}.`,
    'Rules:',
    '- Times are 24-hour HH:MM. Convert 12-hour times. If a day has several in/out pairs, use the first arrival and the last departure and mention the gap in note.',
    '- Use null for a time that is missing or unreadable. Never guess a time.',
    // české zkratky bez diakritiky (texty s háčky patří jen do slovníků i18n)
    '- type: work = normal working day; vacation (Czech: dovolena, D); sick (nemoc, PN, sick leave); doctor (lekar, navsteva lekare); comp (nahradni volno, NV, time off in lieu).',
    '- A whole-day absence has arrival and departure null and absenceHours null. A partial absence (e.g. 6 h work + 2 h doctor) has the type of the absence, absenceHours, and the arrival/departure of the work part.',
    '- Ignore weekly or monthly totals, balances and rows without any data. Skip public holidays and weekends unless times are recorded.',
    '- If the images contain several people, take the one with the most data and add a warning naming the choice.',
    '- If several images show the same day, return it once.',
    '- confidence: high when clearly readable, medium when partly blurred or inferred, low when uncertain.',
    `- Write warnings and notes in ${language === 'en' ? 'English' : 'Czech'}; keep notes under 100 characters.`,
    'Return only JSON matching the schema.',
  ].join('\n');
}

export class AiError extends Error {
  /**
   * @param {string} code klíč chyby (ai.error.*)
   * @param {object} [params]
   * @param {*} [cause]
   * @param {{ transient?: boolean, status?: number }} [flags] transient = přetížení, limit,
   *   timeout… – vyplatí se zkusit znovu nebo jiný model
   */
  constructor(code, params = {}, cause = undefined, { transient = false, status = null } = {}) {
    super(code);
    this.code = code;
    this.params = params;
    this.cause = cause;
    this.transient = transient;
    this.status = status;
  }
}

/** Obrázek pro požadavek: { mediaType: 'image/jpeg', data: base64 bez prefixu } */
const dataUrl = (img) => `data:${img.mediaType};base64,${img.data}`;

function parseJsonText(text) {
  // prázdná odpověď bývá u přetíženého modelu → zkusit znovu
  if (typeof text !== 'string' || !text.trim()) throw new AiError('ai.error.empty', {}, undefined, { transient: true });
  // tolerance: některé modely obalí JSON do ```json … ```
  const clean = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(clean);
  } catch (err) {
    throw new AiError('ai.error.badJson', {}, err);
  }
}

const first = (ids, test) => ids.find(test) ?? null;

// ---------------------------------------------------------------------------
// Claude (Anthropic)
// ---------------------------------------------------------------------------
const ANTHROPIC = 'https://api.anthropic.com/v1';
// Modely se serverovou zálohou při odmítnutí bezpečnostním klasifikátorem (fallbacks: 'default').
const ANTHROPIC_SERVER_FALLBACK = /^claude-(fable-5-[12]|opus-5|opus-5-5|sonnet-5-5)$/;
const anthropicHeaders = (key, beta = null) => ({
  'x-api-key': key,
  'anthropic-version': '2026-10-21',
  // povolí CORS volání z prohlížeče; klíč patří uživateli, ne aplikaci
  'anthropic-dangerous-direct-browser-access': 'true',
  ...(beta ? { 'anthropic-beta': beta } : {}),
  'content-type': 'application/json',
});

const anthropic = {
  id: 'anthropic',
  label: 'Claude',
  keyUrl: 'https://platform.claude.com/settings/keys',
  defaultModel: 'claude-opus-5-5',
  buildListModels(key, afterId = null) {
    const q = new URLSearchParams({ limit: '1000' });
    if (afterId) q.set('after_id', afterId);
    return { url: `${ANTHROPIC}/models?${q}`, init: { headers: anthropicHeaders(key) } };
  },
  parseListModels(json) {
    const models = (json?.data ?? [])
      .filter((m) => m?.capabilities?.image_input?.supported !== false)
      .filter((m) => m?.capabilities?.structured_outputs?.supported !== false)
      .map((m) => ({ id: m.id, label: m.display_name || m.id, effort: m?.capabilities?.effort?.low?.supported === true }));
    return { models, next: json?.has_more ? json.last_id : null };
  },
  /** Seznam je od nejnovějšího; výchozí Opus, jinak Sonnet. */
  recommended(ids) {
    if (ids.includes(this.defaultModel)) return this.defaultModel;
    return first(ids, (i) => i.includes('opus')) ?? first(ids, (i) => i.includes('sonnet')) ?? ids[0] ?? null;
  },
  /** Zálohy při přetížení: nejnovější Haiku, Sonnet, Opus (jiné modely mají jinou kapacitu). */
  fallbacks(primary, ids) {
    return ['haiku', 'sonnet', 'opus'].map((f) => first(ids, (i) => i.includes(f))).filter((i) => i && i !== primary).slice(0, 2);
  },
  /**
   * @param {{ effort?: boolean }} [options] effort = model umí output_config.effort (čtení je
   *   jednoduchý úkol – nízké úsilí je rychlé a levné)
   */
  buildExtract({
    key, model, images, prompt, options = {},
  }) {
    const content = [
      ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
      { type: 'text', text: prompt },
    ];
    const serverFallback = ANTHROPIC_SERVER_FALLBACK.test(model);
    // bez thinking/temperature: model vybírá uživatel a tyto parametry se mezi modely liší
    const body = {
      model,
      max_tokens: 16000,
      messages: [{ role: 'user', content }],
      output_config: {
        ...(options.effort ? { effort: 'low' } : {}),
        format: { type: 'json_schema', schema: EXTRACT_SCHEMA },
      },
      // odmítnutí klasifikátorem se na serveru zopakuje na doporučeném záložním modelu
      ...(serverFallback ? { fallbacks: 'default' } : {}),
    };
    const headers = anthropicHeaders(key, serverFallback ? 'server-side-fallback-2026-07-01' : null);
    return { url: `${ANTHROPIC}/messages`, init: { method: 'POST', headers, body: JSON.stringify(body) } };
  },
  /** Model neumí effort → znovu bez něj. */
  relax(err, options) {
    if (err.status === 400 && options.effort && /effort/i.test(err.params?.message ?? '')) return { ...options, effort: false };
    return null;
  },
  parseExtract(json) {
    if (json?.stop_reason === 'refusal') throw new AiError('ai.error.refusal');
    if (json?.stop_reason === 'max_tokens') throw new AiError('ai.error.truncated');
    const text = (json?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return parseJsonText(text);
  },
  errorMessage: (json) => json?.error?.message,
};

// ---------------------------------------------------------------------------
// ChatGPT (OpenAI, Responses API)
// ---------------------------------------------------------------------------
const OPENAI = 'https://api.openai.com/v1';
const openaiHeaders = (key) => ({ authorization: `Bearer ${key}`, 'content-type': 'application/json' });
// Seznam modelů OpenAI neuvádí schopnosti – vyřadí se zjevně nevhodné (zvuk, obrázky, embeddingy…).
const OPENAI_SKIP = /(embedding|whisper|tts|audio|realtime|transcribe|dall-e|image|moderation|search|davinci|babbage|codex|computer-use|instruct|sora)/i;
const OPENAI_KEEP = /^(gpt-|o\d|chatgpt-)/i;
// Uvažující modely: nízké úsilí výrazně zrychlí čtení
const OPENAI_REASONING = /^(o\d|gpt-[5-9])/i;

const openai = {
  id: 'openai',
  label: 'ChatGPT',
  keyUrl: 'https://platform.openai.com/api-keys',
  defaultModel: 'gpt-5-mini',
  buildListModels(key) {
    return { url: `${OPENAI}/models`, init: { headers: openaiHeaders(key) } };
  },
  parseListModels(json) {
    const models = (json?.data ?? [])
      .filter((m) => OPENAI_KEEP.test(m.id) && !OPENAI_SKIP.test(m.id))
      .sort((a, b) => (b.created ?? 0) - (a.created ?? 0))
      .map((m) => ({ id: m.id, label: m.id }));
    return { models, next: null };
  },
  /** Seznam je od nejnovějšího; na čtení stačí rychlý „-mini“. */
  recommended(ids) {
    return first(ids, (i) => /^gpt-/.test(i) && i.endsWith('-mini')) ?? ids[0] ?? null;
  },
  fallbacks(primary, ids) {
    const mini = first(ids, (i) => /^gpt-/.test(i) && i.endsWith('-mini'));
    const full = first(ids, (i) => /^gpt-/.test(i) && !/mini|nano|chat/.test(i));
    return [mini, full].filter((i) => i && i !== primary);
  },
  /** @param {{ noReasoning?: boolean }} [options] */
  buildExtract({
    key, model, images, prompt, options = {},
  }) {
    const body = {
      model,
      input: [{
        role: 'user',
        content: [
          { type: 'input_text', text: prompt },
          ...images.map((img) => ({ type: 'input_image', image_url: dataUrl(img), detail: 'high' })),
        ],
      }],
      text: { format: { type: 'json_schema', name: 'attendance', strict: true, schema: EXTRACT_SCHEMA } },
      ...(OPENAI_REASONING.test(model) && !/chat/i.test(model) && !options.noReasoning ? { reasoning: { effort: 'low' } } : {}),
    };
    return { url: `${OPENAI}/responses`, init: { method: 'POST', headers: openaiHeaders(key), body: JSON.stringify(body) } };
  },
  /** Model neumí reasoning.effort → znovu bez něj. */
  relax(err, options) {
    if (err.status === 400 && !options.noReasoning && /reasoning/i.test(err.params?.message ?? '')) return { ...options, noReasoning: true };
    return null;
  },
  parseExtract(json) {
    const parts = (json?.output ?? []).filter((o) => o.type === 'message').flatMap((o) => o.content ?? []);
    if (parts.some((p) => p.type === 'refusal')) throw new AiError('ai.error.refusal');
    if (json?.status === 'incomplete') throw new AiError('ai.error.truncated');
    return parseJsonText(parts.filter((p) => p.type === 'output_text').map((p) => p.text).join(''));
  },
  errorMessage: (json) => json?.error?.message,
};

// ---------------------------------------------------------------------------
// Gemini (Google, generateContent)
// ---------------------------------------------------------------------------
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const geminiHeaders = (key) => ({ 'x-goog-api-key': key, 'content-type': 'application/json' });
const GEMINI_SKIP = /(embedding|aqa|imagen|veo|tts|audio|live|image-generation|robotics)/i;
const geminiVersion = (id) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(id)?.[1] ?? 0);

const gemini = {
  id: 'gemini',
  label: 'Gemini',
  keyUrl: 'https://aistudio.google.com/apikey',
  defaultModel: 'gemini-flash-latest',
  buildListModels(key, pageToken = null) {
    const q = new URLSearchParams({ pageSize: '1000' });
    if (pageToken) q.set('pageToken', pageToken);
    return { url: `${GEMINI}/models?${q}`, init: { headers: geminiHeaders(key) } };
  },
  parseListModels(json) {
    const models = (json?.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? ['generateContent']).includes('generateContent'))
      .map((m) => ({ id: String(m.name ?? '').replace(/^models\//, ''), label: m.displayName || m.name }))
      .filter((m) => m.id.startsWith('gemini') && !GEMINI_SKIP.test(m.id));
    return { models, next: json?.nextPageToken || null };
  },
  /** Flash-Lite čte docházku/účtenky stejně přesně jako Flash, rychleji a bývá nejčastěji volný. */
  recommended(ids) {
    return ['gemini-flash-lite-latest', 'gemini-flash-latest'].find((a) => ids.includes(a))
      ?? [...ids].filter((i) => geminiVersion(i) > 0 && !/pro|preview|exp/.test(i)).sort((a, b) => geminiVersion(b) - geminiVersion(a))[0]
      ?? ids[0] ?? null;
  },
  /** „High demand“ zasahuje modely náhodně – nabídne se jich víc (aliasy -latest nemusí být v seznamu). */
  fallbacks(primary, ids) {
    const numbered = ids.filter((i) => geminiVersion(i) > 0 && !/preview|exp|image|tts|live|transcribe|robotics|computer|customtools/.test(i))
      .sort((a, b) => geminiVersion(b) - geminiVersion(a));
    const candidates = [
      'gemini-flash-lite-latest',
      ...numbered.filter((i) => i.endsWith('flash-lite')).slice(0, 2),
      'gemini-flash-latest',
      ...numbered.filter((i) => i.endsWith('-flash')).slice(0, 1),
      ...numbered.filter((i) => geminiVersion(i) >= 4 && !/pro|ultra/.test(i)).slice(0, 1),
    ];
    const out = [];
    for (const c of candidates) {
      if (c === primary || out.includes(c)) continue;
      if (ids.length && !ids.includes(c) && !c.endsWith('-latest')) continue;
      out.push(c);
    }
    return out.slice(0, 4);
  },
  /** @param {{ noSchema?: boolean }} [options] */
  buildExtract({
    key, model, images, prompt, options = {},
  }) {
    const body = {
      contents: [{
        role: 'user',
        parts: [
          ...images.map((img) => ({ inline_data: { mime_type: img.mediaType, data: img.data } })), // tvar z REST příkladu dokumentace
          { text: prompt },
        ],
      }],
      generationConfig: {
        responseMimeType: 'application/json',
        ...(options.noSchema ? {} : { responseJsonSchema: EXTRACT_SCHEMA }),
      },
    };
    const url = `${GEMINI}/models/${encodeURIComponent(model)}:generateContent`;
    return { url, init: { method: 'POST', headers: geminiHeaders(key), body: JSON.stringify(body) } };
  },
  /** Starší modely neberou JSON schéma (400) → znovu bez něj, JSON hlídá zadání. */
  relax(err, options) {
    if (err.status === 400 && !options.noSchema && err.code !== 'ai.error.auth') return { ...options, noSchema: true };
    return null;
  },
  parseExtract(json) {
    if (json?.promptFeedback?.blockReason) throw new AiError('ai.error.refusal');
    const cand = json?.candidates?.[0];
    if (cand?.finishReason === 'MAX_TOKENS') throw new AiError('ai.error.truncated');
    if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT'].includes(cand?.finishReason)) throw new AiError('ai.error.refusal');
    // shrnutí přemýšlení (thought) nejsou součástí odpovědi
    return parseJsonText((cand?.content?.parts ?? []).filter((p) => p.thought !== true).map((p) => p.text ?? '').join(''));
  },
  errorMessage: (json) => json?.error?.message,
};

export const PROVIDERS = Object.freeze({ anthropic, openai, gemini });
export const PROVIDER_IDS = Object.keys(PROVIDERS);

// ---------------------------------------------------------------------------
// Síť
// ---------------------------------------------------------------------------
export const LIST_TIMEOUT_MS = 20_000;
export const EXTRACT_TIMEOUT_MS = 120_000;
const TRANSIENT_STATUS = new Set([408, 429, 500, 502, 503, 504, 529]);
const TRANSIENT_TEXT = /overloaded|high demand|unavailable|try again|capacity/i;

/** Chyba HTTP odpovědi → AiError (přechodná = vyplatí se opakovat nebo jiný model). */
export function httpError(status, message) {
  const flags = { status, transient: TRANSIENT_STATUS.has(status) || TRANSIENT_TEXT.test(message) };
  // Gemini vrací u neplatného klíče 400 s textem „API key not valid“
  if (status === 401 || status === 403 || (status === 400 && /api key/i.test(message))) {
    return new AiError('ai.error.auth', { message }, undefined, { status });
  }
  if (status === 429) return new AiError('ai.error.rateLimit', { message }, undefined, flags);
  if (status === 529 || status === 503 || TRANSIENT_TEXT.test(message)) return new AiError('ai.error.overloaded', { message }, undefined, flags);
  return new AiError('ai.error.http', { status, message }, undefined, flags);
}

/** Signál, který skončí zrušením uživatelem nebo po `ms` (timeout). */
function withTimeout(parent, ms) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, ms);
  const onAbort = () => ctrl.abort();
  if (parent?.aborted) ctrl.abort();
  else parent?.addEventListener('abort', onAbort, { once: true });
  return {
    signal: ctrl.signal,
    timedOut: () => timedOut,
    done() {
      clearTimeout(timer);
      parent?.removeEventListener('abort', onAbort);
    },
  };
}

async function request(provider, { url, init }, { signal, timeout = EXTRACT_TIMEOUT_MS } = {}) {
  const t = withTimeout(signal, timeout);
  let res;
  let json = null;
  try {
    res = await fetch(url, { ...init, signal: t.signal });
    try {
      json = await res.json();
    } catch { /* prázdné nebo ne-JSON tělo */ }
  } catch (err) {
    if (t.timedOut()) throw new AiError('ai.error.timeout', { seconds: Math.round(timeout / 1000) }, err, { transient: true });
    if (err?.name === 'AbortError') throw new AiError('ai.error.aborted', {}, err);
    throw new AiError('ai.error.network', {}, err, { transient: true });
  } finally {
    t.done();
  }
  if (!res.ok) throw httpError(res.status, String(provider.errorMessage(json) ?? res.statusText ?? '').slice(0, 300));
  return json;
}

/** Modely dostupné pod klíčem (jen ty, které umí obrázky, pokud to poskytovatel uvádí). */
export async function listModels(providerId, key, { signal } = {}) {
  const p = PROVIDERS[providerId];
  if (!p) throw new AiError('ai.error.provider');
  const all = [];
  let cursor = null;
  for (let page = 0; page < 10; page++) {
    const { models, next } = p.parseListModels(await request(p, p.buildListModels(key, cursor), { signal, timeout: LIST_TIMEOUT_MS }));
    all.push(...models);
    if (!next) break;
    cursor = next;
  }
  return all;
}

/** Doporučený model poskytovatele z načteného seznamu (nebo výchozí, když seznam není). */
export function recommendedModel(providerId, models) {
  const p = PROVIDERS[providerId];
  const ids = (models ?? []).map((m) => m.id);
  return (ids.length ? p.recommended(ids) : null) ?? p.defaultModel;
}

/**
 * Pořadí pokusů: zvolený model, další modely téhož poskytovatele, pak ostatní poskytovatelé
 * s klíčem (jejich zapamatovaný nebo doporučený model).
 * @param {{ provider: string, model: string, keys: object, models: object, remembered?: object }} opts
 *   models = { provider: [{id, effort?}] } (načtené seznamy; chybějící = neznámé)
 * @returns {Array<{ provider: string, model: string, options: object }>}
 */
export function buildAttempts({
  provider, model, keys, models = {}, remembered = {},
}) {
  const out = [];
  const add = (p, m) => {
    if (!m || out.some((a) => a.provider === p && a.model === m)) return;
    const info = (models[p] ?? []).find((x) => x.id === m);
    // effort: u neznámého modelu se zkusí, při 400 se požadavek zopakuje bez něj (relax)
    out.push({ provider: p, model: m, options: p === 'anthropic' ? { effort: info?.effort ?? true } : {} });
  };
  add(provider, model);
  for (const m of PROVIDERS[provider].fallbacks(model, (models[provider] ?? []).map((x) => x.id))) add(provider, m);
  for (const other of PROVIDER_IDS) {
    if (other === provider || !keys?.[other]) continue;
    add(other, remembered?.[other] || recommendedModel(other, models[other]));
  }
  return out;
}

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(new AiError('ai.error.aborted')); }, { once: true });
});

/**
 * Zkouší pokusy po řadě. Přechodná chyba (přetížení, limit, timeout, prázdná odpověď) se po
 * pauze zopakuje, pak se jde na další model; jiná chyba (odmítnutí, rozbitý JSON…) rovnou na
 * další. Neplatný klíč přeskočí zbylé modely téhož poskytovatele. Zrušení uživatelem končí
 * hned. Když selžou všechny, vyhodí první chybu.
 * @returns {Promise<{ result: *, attempt: object }>}
 */
export async function runWithFallback(attempts, call, {
  onRetry, signal, sleep = defaultSleep, backoff = [2000],
} = {}) {
  let firstError = null;
  let lastError = null;
  const badKey = new Set();
  let tried = 0;
  for (const attempt of attempts) {
    if (badKey.has(attempt.provider)) continue;
    for (let retry = 0; ; retry++) {
      if (tried > 0) onRetry?.({ attempt, retry, previous: lastError });
      tried++;
      try {
        return { result: await call(attempt), attempt };
      } catch (err) {
        if (err?.code === 'ai.error.aborted' || signal?.aborted) throw err instanceof AiError ? err : new AiError('ai.error.aborted', {}, err);
        firstError ??= err;
        lastError = err;
        if (err?.code === 'ai.error.auth') { badKey.add(attempt.provider); break; }
        if (!err?.transient || retry >= backoff.length) break;
        await sleep(backoff[retry], signal);
      }
    }
  }
  throw firstError ?? new AiError('ai.error.provider');
}

/**
 * Pošle obrázky modelům podle `attempts` (viz buildAttempts) a vrátí surovou odpověď podle
 * EXTRACT_SCHEMA (k normalizaci v ai-diff.js) a pokus, který odpověděl.
 * @param {{ attempts: Array, keys: object, images: Array<{mediaType, data}>, context: object, signal?: AbortSignal, onRetry?: Function }} opts
 */
export async function extractAttendance({
  attempts, keys, images, context, signal, onRetry,
}) {
  const prompt = buildPrompt(context);
  const { result, attempt } = await runWithFallback(attempts, async (a) => {
    const p = PROVIDERS[a.provider];
    if (!p) throw new AiError('ai.error.provider');
    let options = { ...a.options };
    for (let i = 0; ; i++) {
      const req = p.buildExtract({
        key: keys[a.provider], model: a.model, images, prompt, options,
      });
      try {
        return p.parseExtract(await request(p, req, { signal }));
      } catch (err) {
        const relaxed = i < 2 && err instanceof AiError ? p.relax?.(err, options) : null;
        if (!relaxed) throw err;
        options = relaxed;
      }
    }
  }, { onRetry, signal });
  return { raw: result, attempt };
}
