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
  /** @param {string} code klíč chyby (ai.error.*) @param {object} [params] */
  constructor(code, params = {}, cause = undefined) {
    super(code);
    this.code = code;
    this.params = params;
    this.cause = cause;
  }
}

/** Obrázek pro požadavek: { mediaType: 'image/jpeg', data: base64 bez prefixu } */
const dataUrl = (img) => `data:${img.mediaType};base64,${img.data}`;

function parseJsonText(text) {
  if (typeof text !== 'string' || !text.trim()) throw new AiError('ai.error.empty');
  // tolerance: některé modely obalí JSON do ```json … ```
  const clean = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try {
    return JSON.parse(clean);
  } catch (err) {
    throw new AiError('ai.error.badJson', {}, err);
  }
}

// ---------------------------------------------------------------------------
// Claude (Anthropic)
// ---------------------------------------------------------------------------
const ANTHROPIC = 'https://api.anthropic.com/v1';
const anthropicHeaders = (key) => ({
  'x-api-key': key,
  'anthropic-version': '2026-10-21',
  // povolí CORS volání z prohlížeče; klíč patří uživateli, ne aplikaci
  'anthropic-dangerous-direct-browser-access': 'true',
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
      .map((m) => ({ id: m.id, label: m.display_name || m.id }));
    return { models, next: json?.has_more ? json.last_id : null };
  },
  buildExtract({ key, model, images, prompt }) {
    const content = [
      ...images.map((img) => ({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } })),
      { type: 'text', text: prompt },
    ];
    // bez thinking/temperature: model vybírá uživatel a tyto parametry se mezi modely liší
    const body = {
      model,
      max_tokens: 16000,
      messages: [{ role: 'user', content }],
      output_config: { format: { type: 'json_schema', schema: EXTRACT_SCHEMA } },
    };
    return { url: `${ANTHROPIC}/messages`, init: { method: 'POST', headers: anthropicHeaders(key), body: JSON.stringify(body) } };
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

const openai = {
  id: 'openai',
  label: 'ChatGPT',
  keyUrl: 'https://platform.openai.com/api-keys',
  defaultModel: null,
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
  buildExtract({ key, model, images, prompt }) {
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
    };
    return { url: `${OPENAI}/responses`, init: { method: 'POST', headers: openaiHeaders(key), body: JSON.stringify(body) } };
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

const gemini = {
  id: 'gemini',
  label: 'Gemini',
  keyUrl: 'https://aistudio.google.com/apikey',
  defaultModel: null,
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
  buildExtract({ key, model, images, prompt }) {
    const body = {
      contents: [{
        role: 'user',
        parts: [
          ...images.map((img) => ({ inline_data: { mime_type: img.mediaType, data: img.data } })), // tvar z REST příkladu dokumentace
          { text: prompt },
        ],
      }],
      generationConfig: { responseMimeType: 'application/json', responseJsonSchema: EXTRACT_SCHEMA },
    };
    const url = `${GEMINI}/models/${encodeURIComponent(model)}:generateContent`;
    return { url, init: { method: 'POST', headers: geminiHeaders(key), body: JSON.stringify(body) } };
  },
  parseExtract(json) {
    if (json?.promptFeedback?.blockReason) throw new AiError('ai.error.refusal');
    const cand = json?.candidates?.[0];
    if (cand?.finishReason === 'MAX_TOKENS') throw new AiError('ai.error.truncated');
    if (['SAFETY', 'RECITATION', 'PROHIBITED_CONTENT'].includes(cand?.finishReason)) throw new AiError('ai.error.refusal');
    return parseJsonText((cand?.content?.parts ?? []).map((p) => p.text ?? '').join(''));
  },
  errorMessage: (json) => json?.error?.message,
};

export const PROVIDERS = Object.freeze({ anthropic, openai, gemini });
export const PROVIDER_IDS = Object.keys(PROVIDERS);

// ---------------------------------------------------------------------------
// Síť
// ---------------------------------------------------------------------------
async function request(provider, { url, init }, { signal } = {}) {
  let res;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw new AiError('ai.error.aborted', {}, err);
    throw new AiError('ai.error.network', {}, err);
  }
  let json = null;
  try {
    json = await res.json();
  } catch { /* prázdné nebo ne-JSON tělo */ }
  if (!res.ok) {
    const message = String(provider.errorMessage(json) ?? res.statusText ?? '').slice(0, 300);
    // Gemini vrací u neplatného klíče 400 s textem „API key not valid“
    if (res.status === 401 || res.status === 403 || (res.status === 400 && /api key/i.test(message))) throw new AiError('ai.error.auth', { message });
    if (res.status === 429) throw new AiError('ai.error.rateLimit', { message });
    throw new AiError('ai.error.http', { status: res.status, message });
  }
  return json;
}

/** Modely dostupné pod klíčem (jen ty, které umí obrázky, pokud to poskytovatel uvádí). */
export async function listModels(providerId, key, { signal } = {}) {
  const p = PROVIDERS[providerId];
  if (!p) throw new AiError('ai.error.provider');
  const all = [];
  let cursor = null;
  for (let page = 0; page < 10; page++) {
    const { models, next } = p.parseListModels(await request(p, p.buildListModels(key, cursor), { signal }));
    all.push(...models);
    if (!next) break;
    cursor = next;
  }
  return all;
}

/**
 * Pošle obrázky modelu a vrátí surovou odpověď podle EXTRACT_SCHEMA (k normalizaci v ai-diff.js).
 * @param {{ provider: string, key: string, model: string, images: Array<{mediaType, data}>, context: object, signal?: AbortSignal }} opts
 */
export async function extractAttendance({
  provider: providerId, key, model, images, context, signal,
}) {
  const p = PROVIDERS[providerId];
  if (!p) throw new AiError('ai.error.provider');
  const req = p.buildExtract({ key, model, images, prompt: buildPrompt(context) });
  return p.parseExtract(await request(p, req, { signal }));
}
