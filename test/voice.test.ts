import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import OpenAI from 'openai';
import { WebSocket } from 'ws';
import { createMorganResponder } from '../src/model/morgan.ts';
import { greeting, redactedRecord } from '../src/voice/relay.ts';
import type { Respond } from '../src/voice/relay.ts';
import { harness, until, fake, form, origin, path, relayPath, relayOrigin } from './fixtures/relay.ts';
import { checkpointLine } from '../src/session/script.ts';

const correction = 'Four might work. Actually, can I leave tomorrow open?';
test('HTTP and upgrade signatures cover the public URL, query and all form values', async t => {
  const h = await harness(t);
  const route = path + '?where=a%2Fb';
  const body = form();
  body.append('Extra', 'two');
  body.append('Extra', 'one');
  const signed = h.signature(origin + route, body);
  assert.equal((await h.post(route, body, signed)).status, 200);
  for (const bad of [null, h.signature(h.local + route, body), h.signature(origin + path, body)]) {
    assert.equal((await h.post(route, body, bad)).status, 403);
  }
  body.append('Extra', 'changed');
  assert.equal((await h.post(route, body, signed)).status, 403);
  assert.equal((await h.post('/twilio/voice/end?run=unknown', body, signed)).status, 403);
  assert.equal(await h.probe(relayPath), 403);
  assert.equal(await h.probe(relayPath, h.signature(origin + relayPath)), 403);
  assert.equal(await h.probe(relayPath + '?edge=sg', h.signature(relayOrigin + relayPath)), 403);
  assert.equal(await h.probe(relayPath, h.signature(relayOrigin + relayPath)), 101);
  assert.ok(h.events.every(e => e.type === 'signature.checked'));
});

test('signed Relay turn streams a reply, drops a queued interrupted chunk and releases on hang-up', async t => {
  const gate = Promise.withResolvers<void>();
  const queued = Promise.withResolvers<void>();
  const turns: string[] = [];
  let signalDuringReply: AbortSignal | undefined;
  let generatingId = '';
  const respond: Respond = async function* (turn, signal) {
    assert.match(turn.sceneFacts, /accepted today’s absence/);
    turns.push(turn.callerText);
    if (turns.length === 1) {
      yield* fake(turn, signal);
    } else {
      signalDuringReply = signal;
      generatingId = turn.ref.replyId;
      yield { ...turn.ref, text: 'I manage the shift. ', last: false };
      queued.resolve();
      await gate.promise;
      yield { ...turn.ref, text: 'Late words.', last: true };
    }
  };
  const h = await harness(t, respond);
  const { runId, end } = await h.invite();
  assert.equal((await h.invite()).runId, runId);
  const { ws, frames, send } = await h.connect(runId);
  await until(() => frames.length === 1);
  assert.deepEqual(frames[0], { type: 'text', token: greeting, last: true });
  send({ type: 'info', name: 'tokensPlayed', value: greeting });
  send({ type: 'prompt', last: true, voicePrompt: 'I’m sick today.' });
  await until(() => frames.length === 2);
  send({ type: 'info', name: 'tokensPlayed', value: checkpointLine });
  send({ type: 'prompt', last: false, voicePrompt: 'Four' });
  send({ type: 'prompt', last: true, voicePrompt: '  ' });
  send({ type: 'prompt', last: true, voicePrompt: correction });
  await until(() => frames.slice(2).some(f => f.last));
  assert.deepEqual(turns, [correction]);
  assert.equal(frames.slice(2).map(f => f.token).join(''), 'Tomorrow stays open.');
  assert.ok(frames.slice(2).length > 1);
  assert.ok(!h.events.some(e => e.type === 'playback.reported' && e.replyId === 'R3'));
  send({ type: 'info', name: 'tokensPlayed', value: 'Tomorrow stays open.' });
  send({ type: 'prompt', last: true, voicePrompt: 'What is your role?' });
  await queued.promise;
  await until(() => frames.some(f => f.token === 'I manage the shift. '));
  send({ type: 'interrupt', utteranceUntilInterrupt: 'I manage', durationUntilInterruptMs: 310 });
  await until(() => signalDuringReply?.aborted === true);
  gate.resolve();
  await until(() => h.events.some(e => e.type === 'speech.dropped' && e.replyId === generatingId));
  assert.ok(!frames.some(f => f.token === 'Late words.'));
  const closed = once(ws, 'close');
  ws.close();
  await closed;
  const result = await h.ended(end);
  assert.equal(result.status, 200);
  assert.match(await result.text(), /<Hangup\s*\/>/);
  await h.ended(end);
  assert.equal(h.events.filter(e => e.type === 'session.close').length, 1);
  assert.ok(h.events.some(e => e.type === 'session.ended' && e.reason === 'hangup' && e.endedBy === 'unknown'));
  assert.ok(h.events.some(e => e.type === 'playback.reported' && e.replyId === generatingId &&
    e.attemptId === 'A1' && e.status === 'interrupted' && e.playedText === 'I manage'));
  const trace = h.events.map(redactedRecord);
  assert.doesNotMatch(JSON.stringify(trace), /Four might work|CA1111|12025550|Late words|I manage|Tomorrow stays/);
  if (process.env.REH_TRACE === '1') for (const event of trace) console.log(JSON.stringify(event));
});

test('ambiguous playback stays unattributed; late interrupts keep their original reply', async t => {
  const gate = Promise.withResolvers<void>();
  const first = 'What is your role?';
  const second = 'Who is covering the shift?';
  let activeSignal: AbortSignal | undefined;
  const h = await harness(t, async function* (turn, signal) {
    const text = turn.callerText === first ? 'Of course. First answer.' : 'Of course. Second answer.';
    yield { ...turn.ref, text, last: turn.callerText === first };
    if (turn.callerText === second) {
      activeSignal = signal;
      await gate.promise;
      yield { ...turn.ref, attemptId: 'A0', text: 'Wrong attempt.', last: true };
      yield { ...turn.ref, replyId: 'R2', text: 'Wrong reply.', last: true };
      yield { ...turn.ref, text: '', last: true };
    }
  });
  const { runId, end } = await h.invite();
  const { frames, send } = await h.connect(runId);
  send({ type: 'prompt', last: true, voicePrompt: 'I’m sick.' });
  send({ type: 'prompt', last: true, voicePrompt: first });
  await until(() => frames.length === 3);
  send({ type: 'prompt', last: true, voicePrompt: second });
  await until(() => !!activeSignal);
  send({ type: 'info', name: 'tokensPlayed', value: 'Of course.' });
  send({ type: 'interrupt', utteranceUntilInterrupt: 'Of course. First', durationUntilInterruptMs: 420 });
  await until(() => h.events.some(e => e.type === 'playback.reported' && e.replyId === 'R3' && e.status === 'interrupted'));
  assert.equal(activeSignal?.aborted, false);
  assert.ok(h.events.some(e => e.type === 'playback.reported' && e.replyId === null && e.attemptId === null));
  gate.resolve();
  await until(() => frames.some(f => f.token === '' && f.last));
  assert.ok(!frames.some(f => f.token?.startsWith('Wrong')));
  await h.ended(end);
});

for (const ending of ['stop', 'hangup', 'transport_lost'] as const) {
  test(ending + ' aborts a generating responder, suppresses late output and closes once', async t => {
    const gate = Promise.withResolvers<void>();
    const waiting = Promise.withResolvers<void>();
    let signal: AbortSignal | undefined;
    const h = await harness(t, async function* (turn, current) {
      signal = current;
      yield { ...turn.ref, text: 'Thinking. ', last: false };
      waiting.resolve();
      await gate.promise;
      yield { ...turn.ref, text: 'Stale.', last: true };
    }, 35);
    const { runId, end } = await h.invite();
    const { ws, frames, send } = await h.connect(runId);
    send({ type: 'prompt', voicePrompt: 'I’m sick today.', last: true });
    send({ type: 'prompt', voicePrompt: 'Hello?', last: true });
    await waiting.promise;
    const closed = once(ws, 'close');
    if (ending === 'stop') send({ type: 'prompt', last: true, voicePrompt: 'Stop, please.' });
    if (ending === 'hangup') await h.ended(end);
    if (ending === 'transport_lost') ws.terminate();
    await closed;
    await until(() => signal?.aborted === true);
    gate.resolve();
    await until(() => h.events.some(e => e.type === 'session.ended' && e.reason === ending));
    await h.ended(end);
    assert.equal(h.events.filter(e => e.type === 'session.close').length, 1);
    assert.equal(frames.filter(f => f.type === 'end').length, ending === 'stop' ? 1 : 0);
    assert.ok(!h.events.some(e => e.type === 'speech.send' && e.text === 'Stale.'));
    const replay = await h.connect(runId);
    await once(replay.ws, 'close');
    assert.deepEqual(replay.frames, []);
  });
}

test('the Morgan adapter streams its deltas and terminal marker through the signed Relay socket', async t => {
  const model = 'gpt-5.4-mini-2026-03-17';
  const client = new OpenAI({ apiKey: 'offline-only', baseURL: 'http://model.invalid/v1', logLevel: 'off',
    fetch: async (_url, init) => {
      assert.deepEqual(JSON.parse(String(init?.body)).input, [
        { role: 'user', content: 'I’m sick today.' }, { role: 'assistant', content: checkpointLine },
        { role: 'user', content: correction },
      ]);
      const events = [
        { type: 'response.output_text.delta', delta: 'Of course.' },
        { type: 'response.output_text.delta', delta: ' Tomorrow stays open.' },
        { type: 'response.completed', response: { model } },
      ];
      return new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join(''),
        { headers: { 'content-type': 'text/event-stream' } });
    } });
  const h = await harness(t, createMorganResponder({ client }));
  const { runId, end } = await h.invite();
  const { send, frames } = await h.connect(runId);
  send({ type: 'prompt', last: true, voicePrompt: 'I’m sick today.' });
  await until(() => frames.length === 2);
  send({ type: 'info', name: 'tokensPlayed', value: checkpointLine });
  send({ type: 'prompt', last: true, voicePrompt: correction });
  await until(() => frames.length === 5);
  assert.deepEqual(frames.slice(2), [
    { type: 'text', token: 'Of course.', last: false },
    { type: 'text', token: ' Tomorrow stays open.', last: false },
    { type: 'text', token: '', last: true },
  ]);
  send({ type: 'info', name: 'tokensPlayed', value: 'Of course.' });
  send({ type: 'info', name: 'tokensPlayed', value: 'Tomorrow stays open.' });
  await until(() => h.events.some(e => e.type === 'playback.reported' && e.status === 'complete' &&
    e.replyId === 'R3' && e.playedText === 'Of course. Tomorrow stays open.'));
  assert.ok(h.events.some(e => e.type === 'model.finished' && e.model === model && e.status === 'completed'));
  await h.ended(end);
});

test('setup and callbacks stay bound to the invited call, and a Relay error is redacted', async t => {
  const h = await harness(t, fake, 35);
  const { runId, end } = await h.invite();
  const wrong = await h.connect(runId, 'CA' + '2'.repeat(32));
  assert.equal((await once(wrong.ws, 'close'))[0], 1008);
  const { ws, frames, send } = await h.connect(runId);
  await until(() => frames.length === 1);
  const duplicate = await h.connect(runId);
  assert.equal((await once(duplicate.ws, 'close'))[0], 1008);
  await h.ended(end, 'CA' + '2'.repeat(32));
  assert.equal((await h.post(end, form())).status, 400);
  assert.equal(ws.readyState, WebSocket.OPEN);
  const closed = once(ws, 'close');
  send({ type: 'error', code: 64107, description: 'private caller words' });
  await closed;
  await until(() => h.events.some(e => e.type === 'session.ended' && e.reason === 'transport_lost'));
  assert.ok(h.events.some(e => e.type === 'relay.error' && e.code === 64107));
  assert.ok(!JSON.stringify(h.events).includes('private caller words'));
});
