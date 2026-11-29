// Adaptéry AI: tvar požadavků a čtení odpovědí (bez sítě, na ukázkových odpovědích).
// Skutečná volání API testy nepokrývají – potřebují klíč uživatele.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDERS, EXTRACT_SCHEMA, buildPrompt, AiError, httpError, runWithFallback, buildAttempts, recommendedModel, extractAttendance,
} from '../js/ai-providers.js';

const KEY = 'test-key';
const IMG = { mediaType: 'image/jpeg', data: 'QUJD' };
const ANSWER = { days: [{ date: '2027-02-01', type: 'work', arrival: '07:00', departure: '15:30', absenceHours: null, note: '', confidence: 'high' }], warnings: [] };
const args = { key: KEY, model: 'm1', images: [IMG, IMG], prompt: 'P' };

const code = (fn) => {
  try { fn(); } catch (e) { assert.ok(e instanceof AiError); return e.code; }
  return null;
};

/** Každý objekt ve schématu má additionalProperties: false a všechny vlastnosti v required. */
function checkStrict(schema) {
  if (schema.type === 'object') {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual([...schema.required].sort(), Object.keys(schema.properties).sort());
    Object.values(schema.properties).forEach(checkStrict);
  }
  if (schema.items) checkStrict(schema.items);
}

test('schéma odpovědi splňuje požadavky strict režimu (OpenAI, Claude)', () => {
  checkStrict(EXTRACT_SCHEMA);
  // číselné meze (minimum/maximum) strukturované výstupy nepodporují
  assert.ok(!JSON.stringify(EXTRACT_SCHEMA).includes('minimum'));
});

test('zadání obsahuje měsíc, dnešek a jazyk poznámek', () => {
  const p = buildPrompt({ year: 2027, month: 2, today: '2027-02-15', language: 'cs' });
  assert.match(p, /2027-02/);
  assert.match(p, /Today is 2027-02-15/);
  assert.match(p, /in Czech/);
  assert.match(buildPrompt({ year: 2027, month: 2, today: '2027-02-15', language: 'en' }), /in English/);
});

test('klíč je jen v hlavičce, nikdy v URL', () => {
  for (const p of Object.values(PROVIDERS)) {
    for (const req of [p.buildListModels(KEY), p.buildExtract(args)]) {
      assert.ok(!req.url.includes(KEY), `${p.id}: ${req.url}`);
      assert.ok(JSON.stringify(req.init.headers).includes(KEY), p.id);
    }
  }
});

test('Claude: obrázky jako base64 bloky, JSON schéma v output_config, CORS hlavička', () => {
  const { url, init } = PROVIDERS.anthropic.buildExtract(args);
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.headers['anthropic-dangerous-direct-browser-access'], 'true');
  const body = JSON.parse(init.body);
  assert.equal(body.messages[0].content.filter((b) => b.type === 'image').length, 2);
  assert.deepEqual(body.output_config.format, { type: 'json_schema', schema: EXTRACT_SCHEMA });
  assert.equal(body.thinking, undefined);
  assert.equal(body.temperature, undefined);

  const ok = { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(ANSWER) }] };
  assert.deepEqual(PROVIDERS.anthropic.parseExtract(ok), ANSWER);
  assert.equal(code(() => PROVIDERS.anthropic.parseExtract({ stop_reason: 'refusal', content: [] })), 'ai.error.refusal');
  assert.equal(code(() => PROVIDERS.anthropic.parseExtract({ stop_reason: 'max_tokens', content: [] })), 'ai.error.truncated');
});

test('Claude: seznam modelů jen s obrázky a strukturovaným výstupem, stránkování', () => {
  const r = PROVIDERS.anthropic.parseListModels({
    data: [
      { id: 'a', display_name: 'A', capabilities: { image_input: { supported: true }, structured_outputs: { supported: true } } },
      { id: 'b', display_name: 'B', capabilities: { image_input: { supported: false }, structured_outputs: { supported: true } } },
      { id: 'c', display_name: 'C', capabilities: { image_input: { supported: true }, structured_outputs: { supported: false } } },
    ],
    has_more: true,
    last_id: 'c',
  });
  assert.deepEqual(r.models, [{ id: 'a', label: 'A', effort: false }]);
  assert.equal(r.next, 'c');
  assert.match(PROVIDERS.anthropic.buildListModels(KEY, 'c').url, /after_id=c/);
});

test('ChatGPT: Responses API s input_image a text.format', () => {
  const body = JSON.parse(PROVIDERS.openai.buildExtract(args).init.body);
  const parts = body.input[0].content;
  assert.equal(parts.filter((p) => p.type === 'input_image').length, 2);
  assert.equal(parts.find((p) => p.type === 'input_image').image_url, 'data:image/jpeg;base64,QUJD');
  assert.equal(body.text.format.type, 'json_schema');
  assert.equal(body.text.format.strict, true);

  const ok = { status: 'completed', output: [{ type: 'reasoning' }, { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(ANSWER) }] }] };
  assert.deepEqual(PROVIDERS.openai.parseExtract(ok), ANSWER);
  assert.equal(code(() => PROVIDERS.openai.parseExtract({ output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] })), 'ai.error.refusal');

  const models = PROVIDERS.openai.parseListModels({
    data: [{ id: 'gpt-x', created: 1 }, { id: 'text-embedding-3', created: 3 }, { id: 'gpt-y', created: 2 }, { id: 'whisper-1' }],
  }).models.map((m) => m.id);
  assert.deepEqual(models, ['gpt-y', 'gpt-x']);
});

test('Gemini: inline_data, responseJsonSchema, název modelu bez prefixu models/', () => {
  const { url, init } = PROVIDERS.gemini.buildExtract({ ...args, model: 'gemini-x' });
  assert.equal(url, 'https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent');
  const body = JSON.parse(init.body);
  assert.equal(body.contents[0].parts.filter((p) => p.inline_data?.mime_type === 'image/jpeg').length, 2);
  assert.equal(body.generationConfig.responseMimeType, 'application/json');

  const ok = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '```json\n' + JSON.stringify(ANSWER) + '\n```' }] } }] };
  assert.deepEqual(PROVIDERS.gemini.parseExtract(ok), ANSWER);
  assert.equal(code(() => PROVIDERS.gemini.parseExtract({ candidates: [{ finishReason: 'SAFETY' }] })), 'ai.error.refusal');
  assert.equal(code(() => PROVIDERS.gemini.parseExtract({ candidates: [{ content: { parts: [{ text: 'nope' }] } }] })), 'ai.error.badJson');

  const r = PROVIDERS.gemini.parseListModels({
    models: [
      { name: 'models/gemini-x', displayName: 'Gemini X', supportedGenerationMethods: ['generateContent'] },
      { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
      { name: 'models/gemini-embedding-001', supportedGenerationMethods: ['embedContent'] },
    ],
    nextPageToken: 't',
  });
  assert.deepEqual(r.models, [{ id: 'gemini-x', label: 'Gemini X' }]);
  assert.equal(r.next, 't');
});

// ---------------------------------------------------------------------------
// Přetížení, opakování a záložní modely (podle aplikace Gleba)
// ---------------------------------------------------------------------------
test('httpError: přetížení, limit a 5xx jsou přechodné, klíč a 400 ne', () => {
  assert.equal(httpError(529, 'Overloaded').code, 'ai.error.overloaded');
  assert.equal(httpError(529, 'Overloaded').transient, true);
  assert.equal(httpError(503, 'The model is overloaded. Please try again later.').transient, true);
  assert.equal(httpError(500, 'boom').transient, true);
  assert.equal(httpError(429, 'quota').code, 'ai.error.rateLimit');
  assert.equal(httpError(429, 'quota').transient, true);
  assert.equal(httpError(400, 'This model is currently experiencing high demand').code, 'ai.error.overloaded');
  assert.equal(httpError(401, 'bad').code, 'ai.error.auth');
  assert.equal(httpError(401, 'bad').transient, false);
  assert.equal(httpError(400, 'API key not valid').code, 'ai.error.auth');
  assert.equal(httpError(400, 'bad field').transient, false);
});

const busy = () => new AiError('ai.error.overloaded', {}, undefined, { transient: true });
const noSleep = async () => {};

test('runWithFallback: přetížený model jednou zopakuje, pak jde na další', async () => {
  const calls = [];
  const notes = [];
  const attempts = [{ provider: 'gemini', model: 'a' }, { provider: 'gemini', model: 'b' }];
  const { result, attempt } = await runWithFallback(attempts, async (a) => {
    calls.push(a.model);
    if (a.model === 'a') throw busy();
    return 'ok';
  }, { sleep: noSleep, onRetry: (n) => notes.push(`${n.attempt.model}:${n.retry}`) });
  assert.equal(result, 'ok');
  assert.equal(attempt.model, 'b');
  assert.deepEqual(calls, ['a', 'a', 'b']);
  assert.deepEqual(notes, ['a:1', 'b:0']);
});

test('runWithFallback: trvalá chyba jde rovnou dál, špatný klíč přeskočí poskytovatele, vyhodí první chybu', async () => {
  const calls = [];
  const attempts = [
    { provider: 'anthropic', model: 'x' }, { provider: 'anthropic', model: 'y' },
    { provider: 'openai', model: 'z' }, { provider: 'gemini', model: 'w' },
  ];
  await assert.rejects(runWithFallback(attempts, async (a) => {
    calls.push(a.model);
    if (a.provider === 'anthropic') throw new AiError('ai.error.auth');
    throw new AiError('ai.error.badJson');
  }, { sleep: noSleep }), (e) => e.code === 'ai.error.auth');
  assert.deepEqual(calls, ['x', 'z', 'w']);
});

test('runWithFallback: zrušení uživatelem nezkouší další modely', async () => {
  const calls = [];
  await assert.rejects(runWithFallback([{ provider: 'gemini', model: 'a' }, { provider: 'gemini', model: 'b' }], async (a) => {
    calls.push(a.model);
    throw new AiError('ai.error.aborted');
  }, { sleep: noSleep }), (e) => e.code === 'ai.error.aborted');
  assert.deepEqual(calls, ['a']);
});

test('záložní modely: Gemini Flash-Lite/Flash, Claude Haiku/Sonnet, OpenAI mini', () => {
  const g = ['gemini-4-pro', 'gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-3.1-flash-lite', 'gemini-3.5-flash-preview', 'gemini-flash-latest'];
  assert.deepEqual(PROVIDERS.gemini.fallbacks('gemini-3.5-flash', g),
    ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-latest']);
  assert.equal(PROVIDERS.gemini.recommended(g), 'gemini-flash-latest');
  const c = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5'];
  assert.deepEqual(PROVIDERS.anthropic.fallbacks('claude-opus-5-5', c), ['claude-haiku-5-5', 'claude-sonnet-5-5']);
  assert.equal(PROVIDERS.anthropic.recommended(c), 'claude-opus-5-5');
  assert.deepEqual(PROVIDERS.openai.fallbacks('gpt-5-mini', ['gpt-5-mini', 'gpt-5', 'gpt-5-nano']), ['gpt-5']);
  assert.equal(recommendedModel('openai', undefined), 'gpt-5-mini');
});

test('buildAttempts: zvolený model, zálohy téhož poskytovatele, pak ostatní s klíčem', () => {
  const attempts = buildAttempts({
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    keys: { anthropic: 'k', gemini: 'k', openai: '' },
    models: { anthropic: [{ id: 'claude-opus-5-5', effort: true }, { id: 'claude-haiku-4-5', effort: false }] },
    remembered: { gemini: 'gemini-x' },
  });
  assert.deepEqual(attempts.map((a) => `${a.provider}/${a.model}`), ['anthropic/claude-opus-5-5', 'anthropic/claude-haiku-4-5', 'gemini/gemini-x']);
  assert.deepEqual(attempts[0].options, { effort: true });
  assert.deepEqual(attempts[1].options, { effort: false });
});

test('Claude: nízké úsilí a serverová záloha při odmítnutí jen u modelů, které je umí', () => {
  const fast = PROVIDERS.anthropic.buildExtract({ ...args, model: 'claude-opus-5-5', options: { effort: true } });
  const body = JSON.parse(fast.init.body);
  assert.equal(body.output_config.effort, 'low');
  assert.equal(body.fallbacks, 'default');
  assert.equal(fast.init.headers['anthropic-beta'], 'server-side-fallback-2026-07-01');
  const old = PROVIDERS.anthropic.buildExtract({ ...args, model: 'claude-haiku-4-5', options: { effort: false } });
  assert.equal(JSON.parse(old.init.body).output_config.effort, undefined);
  assert.equal(JSON.parse(old.init.body).fallbacks, undefined);
  assert.equal(old.init.headers['anthropic-beta'], undefined);
  // model, který effort odmítne, se zkusí znovu bez něj
  const err = httpError(400, 'effort: Extra inputs are not permitted');
  assert.deepEqual(PROVIDERS.anthropic.relax(err, { effort: true }), { effort: false });
});

test('OpenAI: uvažující modely s nízkým úsilím; Gemini bez schématu u starších modelů a bez myšlenek', () => {
  assert.deepEqual(JSON.parse(PROVIDERS.openai.buildExtract({ ...args, model: 'gpt-5-mini' }).init.body).reasoning, { effort: 'low' });
  assert.equal(JSON.parse(PROVIDERS.openai.buildExtract({ ...args, model: 'gpt-4.1' }).init.body).reasoning, undefined);
  assert.deepEqual(PROVIDERS.openai.relax(httpError(400, "Unsupported parameter: 'reasoning.effort'"), {}), { noReasoning: true });
  assert.deepEqual(PROVIDERS.gemini.relax(httpError(400, 'Invalid JSON payload'), {}), { noSchema: true });
  assert.equal(PROVIDERS.gemini.relax(httpError(400, 'API key not valid'), {}), null);
  assert.equal(JSON.parse(PROVIDERS.gemini.buildExtract({ ...args, options: { noSchema: true } }).init.body).generationConfig.responseJsonSchema, undefined);
  const withThought = { candidates: [{ content: { parts: [{ text: 'hmm', thought: true }, { text: JSON.stringify(ANSWER) }] } }] };
  assert.deepEqual(PROVIDERS.gemini.parseExtract(withThought), ANSWER);
  assert.equal(code(() => PROVIDERS.gemini.parseExtract({ candidates: [{ content: { parts: [] } }] })), 'ai.error.empty');
});

test('extractAttendance: přetížený Claude → záložní model, odpověď se vrátí s pokusem', async () => {
  const seen = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const { model } = JSON.parse(init.body);
    seen.push(model);
    if (model === 'claude-opus-5-5') return new Response(JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }), { status: 529 });
    return new Response(JSON.stringify({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(ANSWER) }] }), { status: 200 });
  };
  try {
    const attempts = [{ provider: 'anthropic', model: 'claude-opus-5-5', options: {} }, { provider: 'anthropic', model: 'claude-haiku-5-5', options: {} }];
    const { raw, attempt } = await extractAttendance({
      attempts, keys: { anthropic: KEY }, images: [IMG], context: { year: 2027, month: 2, today: '2027-02-15', language: 'cs' },
    });
    assert.deepEqual(raw, ANSWER);
    assert.equal(attempt.model, 'claude-haiku-5-5');
    // opus: první pokus + 1 opakování po pauze, pak haiku
    assert.deepEqual(seen, ['claude-opus-5-5', 'claude-opus-5-5', 'claude-haiku-5-5']);
  } finally {
    globalThis.fetch = real;
  }
});
