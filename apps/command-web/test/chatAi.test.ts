import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BroadcastView, MessageView } from '@beacongrid/mesh-core';
import { catchUpInput, catchUpPrompt, threadInput, threadPrompt, validateCatchUp, validateShortened } from '../src/ai/chatAi.ts';

const NOW = new Date('2026-11-24T12:00:00.000Z');
const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const msg = (id: string, min: number, text: string, extra: Partial<MessageView> = {}): MessageView => ({
  messageId: id,
  eventId: `e-${id}`,
  authorDeviceId: 'android-1',
  authorLabel: '',
  to: null,
  text,
  evidenceHashes: [],
  replyTo: null,
  privacyClass: 'general',
  location: null,
  at: at(min),
  ...extra,
});
const bc = (id: string, min: number, text: string): BroadcastView => ({
  broadcastId: id,
  eventId: `e-${id}`,
  authorDeviceId: 'web-2',
  issuedBy: 'Sam',
  text,
  priority: 'urgent',
  expiresAt: at(-60),
  at: at(min),
});

test('catch-up covers others\' general messages and broadcasts since the last look, newest first; person-related only counted', () => {
  const input = catchUpInput(
    [
      msg('old', 90, 'old news'),
      msg('a', 20, 'Need a chainsaw at the north road'),
      msg('mine', 10, 'from this station', { authorDeviceId: 'web-1' }),
      msg('p', 5, 'Mrs X needs insulin', { privacyClass: 'person_related' }),
    ],
    [bc('b', 15, 'Avoid Elm St: mudslide')],
    { since: at(60), stationId: 'web-1', now: NOW },
  );
  assert.deepEqual(input.ids, ['b', 'a']);
  assert.deepEqual(input.items.map((i) => [i.n, i.kind, i.minutesAgo]), [[1, 'broadcast', 15], [2, 'message', 20]]);
  assert.equal(input.personRelated, 1);
  const prompt = catchUpPrompt(input);
  assert.doesNotMatch(prompt, /insulin/);
  assert.match(prompt, /1 person-related messages/);
});

test('catch-up keeps only points citing a real item', () => {
  const ok = validateCatchUp(JSON.stringify({ points: [{ text: 'Chainsaw needed on the north road', item: 2 }, { text: 'x', item: 9 }], needsReply: 'Chainsaw request' }), 2);
  assert.deepEqual(ok, { points: [{ text: 'Chainsaw needed on the north road', item: 2 }], needsReply: 'Chainsaw request' });
  assert.equal(validateCatchUp('nope', 2), null);
});

test('thread summary never embeds a person-related subject the caller forgot to redact', () => {
  const input = threadInput(
    [
      { commentId: 'c1', authorDeviceId: 'a', authorLabel: 'A', text: 'Still there', privacyClass: 'general', at: at(10) },
      { commentId: 'c2', authorDeviceId: 'b', authorLabel: 'B', text: 'Going now', privacyClass: 'general', at: at(5) },
    ],
    NOW,
  );
  const safe = threadPrompt('a person-related report', input);
  assert.match(safe, /person-related report/);
  assert.doesNotMatch(safe, /Mrs X needs insulin|415.?555/);
  assert.equal(input.items.length, 2);
});

test('a shortened broadcast may not add numbers or place names', () => {
  const original = 'All teams: Elm Street is blocked by a mudslide near the reservoir, use the north road instead until 14:00';
  assert.equal(validateShortened(JSON.stringify({ text: 'Elm blocked (mudslide). Use the north road until 14:00.' }), original), 'Elm blocked (mudslide). Use the north road until 14:00.');
  assert.equal(validateShortened(JSON.stringify({ text: 'Elm blocked. Use north road until 15:00.' }), original), null, 'changed time');
  assert.equal(validateShortened(JSON.stringify({ text: 'Elm blocked. Use Pine Avenue instead.' }), original), null, 'invented place');
  assert.equal(validateShortened(JSON.stringify({ text: 'x'.repeat(141) }), original), null, 'too long');
});
