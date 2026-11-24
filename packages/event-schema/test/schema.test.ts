import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { canonicalJson, createEnvelope, sha256 } from '@beacongrid/mesh-core';
import type { EventType } from '@beacongrid/mesh-core';
import Ajv2020 from 'ajv/dist/2020.js';

const load = (rel: string) => JSON.parse(readFileSync(new URL(rel, import.meta.url), 'utf8'));
const envelopeSchema = load('../schema/envelope.schema.json');
const aiSchema = load('../schema/ai-observation.schema.json');
const taxonomy = load('../taxonomy.json');
const samples = load('../fixtures/sample-events.json');
const vectors = load('../fixtures/canonical-vectors.json');

// Formats are documentation here; timestamps are produced by Date.toISOString().
const ajv = new Ajv2020({ strict: false, validateFormats: false });

test('sealed sample events satisfy the envelope schema', async () => {
  const validate = ajv.compile(envelopeSchema);
  for (const s of samples.events) {
    const env = await createEnvelope({
      incidentId: samples.incidentId,
      authorDeviceId: s.authorDeviceId,
      eventType: s.eventType as EventType,
      payload: s.payload,
    });
    assert.ok(validate(env), `${s.eventType}: ${JSON.stringify(validate.errors)}`);
  }
});

test('the AI output schema accepts the sample and rejects anything a model must not say', () => {
  const validate = ajv.compile(aiSchema);
  const good = samples.events.find((e: { eventType: string }) => e.eventType === 'ai.suggestion').payload.output;
  assert.ok(validate(good), JSON.stringify(validate.errors));

  assert.equal(validate({ ...good, category: 'person_last_seen' }), false, 'human-only category');
  assert.equal(validate({ ...good, casualties: 3 }), false, 'no extra fields such as counts');
  assert.equal(validate({ ...good, tags: ['debris', 'water', 'vehicle', 'signage', 'equipment'] }), false, 'max 4 tags');
  assert.equal(validate({ ...good, summary: 'x'.repeat(121) }), false, 'summary cap');
});

test('schema enums stay in step with taxonomy.json', () => {
  const aiCategories = taxonomy.categories.filter((c: string) => !taxonomy.humanOnlyCategories.includes(c));
  assert.deepEqual(aiSchema.properties.category.enum, aiCategories);
  assert.deepEqual(aiSchema.properties.tags.items.enum, taxonomy.tags);
  assert.deepEqual(aiSchema.properties.accessState.enum, taxonomy.accessStates);
  assert.equal(aiSchema.properties.tags.maxItems, taxonomy.limits.maxTags);
  assert.equal(aiSchema.properties.summary.maxLength, taxonomy.limits.maxSummaryChars);
});

test('canonical JSON vectors: the contract Kotlin and Swift must reproduce byte for byte', async () => {
  assert.ok(vectors.vectors.length >= 5);
  for (const v of vectors.vectors) {
    assert.equal(canonicalJson(v.input), v.canonical, v.name);
    assert.equal(await sha256(v.canonical), v.sha256, v.name);
  }
});

test('signed fixture events satisfy the envelope schema, including the signature format', async () => {
  const validate = ajv.compile(envelopeSchema);
  const signed = JSON.parse(readFileSync(new URL('../fixtures/signed-events.json', import.meta.url), 'utf8'));
  for (const e of signed.events) assert.ok(validate(e), JSON.stringify(validate.errors));
  assert.equal(validate({ ...signed.events[0], signature: 'ed25519:whatever' }), false);
});
