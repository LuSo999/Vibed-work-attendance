// Adaptéry AI: tvar požadavků a čtení odpovědí (bez sítě, na ukázkových odpovědích).
// Skutečná volání API testy nepokrývají – potřebují klíč uživatele.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PROVIDERS, EXTRACT_SCHEMA, buildPrompt, AiError,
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
  assert.deepEqual(r.models, [{ id: 'a', label: 'A' }]);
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
