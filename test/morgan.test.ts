import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import test, { type TestContext } from 'node:test';
import OpenAI from 'openai';
import { createMorganResponder, sickCallFacts, type MorganResult } from '../src/model/morgan.ts';
import type { TextChunk } from '../src/session/contract.ts';

const ref = { runId: 'trial', attemptId: 'A2', replyId: 'R3' };
const turn = { ref, sceneFacts: sickCallFacts, callerText: 'Could you run that by me again?' };
const model = 'gpt-5.4-mini-2026-03-17';
const signal = () => new AbortController().signal;

function event(type: string, fields: Record<string, unknown>) {
  return `event: ${type}\ndata: ${JSON.stringify({ type, ...fields })}\n\n`;
}

function testClient(fetch: typeof globalThis.fetch) {
  return new OpenAI({ apiKey: 'offline-only', baseURL: 'http://model.invalid/v1', fetch, logLevel: 'off' });
}

async function collect(stream: AsyncGenerator<TextChunk, MorganResult>) {
  const chunks: TextChunk[] = [];
  let next = await stream.next();
  while (!next.done) {
    chunks.push(next.value);
    next = await stream.next();
  }
  return { chunks, result: next.value };
}

async function localProvider(t: TestContext, handler: RequestListener) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  }));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  return new OpenAI({
    apiKey: 'offline-only', baseURL: `http://127.0.0.1:${address.port}/v1`, logLevel: 'off',
  });
}

test('only scene and caller enter the Responses request; speech and phrase timing come from live deltas', async (t) => {
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const source = new TransformStream<Uint8Array, Uint8Array>();
  const writer = source.writable.getWriter();
  const client = testClient(async (url, init) => {
    assert.equal(new URL(String(url)).pathname, '/v1/responses');
    assert.equal(init?.method, 'POST');
    const body = JSON.parse(String(init?.body));
    assert.equal(body.input, turn.callerText);
    assert.ok(body.instructions.includes(sickCallFacts));
    assert.doesNotMatch(JSON.stringify(body), /fixture-canary|judgement-canary|recap-canary/);
    assert.equal(body.model, model);
    assert.equal(body.stream, true);
    assert.equal(body.store, false);
    assert.equal(body.max_output_tokens, 128);
    return new Response(source.readable, { headers: {
      'content-type': 'text/event-stream', 'x-ratelimit-limit-requests': '60', 'x-ratelimit-limit-tokens': '5000',
    } });
  });
  const extra = { ...turn, text: 'fixture-canary', expected: 'judgement-canary', recap: 'recap-canary' };
  const stream = createMorganResponder({ client, model })(extra, signal());
  async function receive(wire: string) {
    const pending = stream.next();
    await writer.write(new TextEncoder().encode(wire));
    return pending;
  }
  const first = await receive(event('response.created', { response: { model } }) +
    event('response.output_text.delta', { delta: 'All' }));
  assert.deepEqual(first.value, { ...ref, text: 'All', last: false });
  now = 163;
  const second = await receive(event('response.output_text.delta', { delta: ' right, go ahead.' }));
  assert.deepEqual(second.value, { ...ref, text: ' right, go ahead.', last: false });
  now = 400;
  const usage = { input_tokens: 100, input_tokens_details: { cached_tokens: 20 }, output_tokens: 15, total_tokens: 115 };
  const end = await receive(event('response.output_text.done', { text: 'All right, go ahead.' }) +
    event('response.completed', { response: { model, usage, service_tier: 'default' } }));
  assert.deepEqual(end.value, { ...ref, text: '', last: true });
  const done = await stream.next();
  assert.ok(done.done);
  assert.equal(done.value.status, 'completed');
  assert.equal(done.value.morganText, 'All right, go ahead.');
  assert.deepEqual(done.value.firstSpeakablePhrase, { text: 'All right,', elapsedMs: 63 });
  assert.equal(done.value.returnedModel, model);
  assert.deepEqual(done.value.usage, usage);
  assert.equal(done.value.estimatedCostUsd, 0.000129);
  assert.deepEqual(done.value.rateLimits, { requests: '60', tokens: '5000' });
  assert.equal(done.value.recoveryLine, null);
});

test('unpunctuated text becomes speakable at completion and missing usage stays pending', async () => {
  const client = testClient(async () => new Response(
    event('response.output_text.delta', { delta: 'Understood' }) +
    event('response.completed', { response: { model } }),
  ));
  const { result } = await collect(createMorganResponder({ client })(turn, signal()));
  assert.equal(result.firstSpeakablePhrase?.text, 'Understood');
  assert.equal(result.status, 'completed');
  assert.equal(result.usage, null);
  assert.equal(result.estimatedCostUsd, null);
});

test('caller cancellation closes the HTTP stream and drops buffered deltas and recovery speech', { timeout: 5000 }, async (t) => {
  const closed = Promise.withResolvers<void>();
  let requests = 0;
  const client = await localProvider(t, (_req, res) => {
    requests++;
    res.on('close', () => closed.resolve());
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(event('response.created', { response: { model } }) +
      event('response.output_text.delta', { delta: 'First' }) +
      event('response.output_text.delta', { delta: ' should be dropped.' }));
  });
  const controller = new AbortController();
  const respond = createMorganResponder({ client });
  const stream = respond(turn, controller.signal);
  assert.deepEqual((await stream.next()).value, { ...ref, text: 'First', last: false });
  controller.abort();
  const { chunks, result } = await collect(stream);
  await closed.promise;
  assert.deepEqual(chunks, []);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.morganText, 'First');
  assert.equal(result.returnedModel, model);
  assert.equal(result.recoveryLine, null);
  assert.equal(result.firstSpeakablePhrase, null);
  assert.deepEqual((await collect(respond(turn, controller.signal))).chunks, []);
  assert.equal(requests, 1);
});

test('a deadline covers the stalled response body and emits one recovery line', { timeout: 5000 }, async (t) => {
  const closed = Promise.withResolvers<void>();
  let requests = 0;
  const client = await localProvider(t, (_req, res) => {
    requests++;
    res.on('close', () => closed.resolve());
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(event('response.output_text.delta', { delta: 'Well' }));
  });
  const { chunks, result } = await collect(createMorganResponder({ client, timeoutMs: 250 })(turn, signal()));
  await closed.promise;
  assert.equal(result.status, 'timeout');
  assert.equal(result.morganText, 'Well');
  assert.equal(result.firstSpeakablePhrase, null);
  assert.equal(result.recoveryLine, 'Let’s pause here.');
  assert.deepEqual(chunks, [
    { ...ref, text: 'Well', last: false }, { ...ref, text: '\nLet’s pause here.', last: true },
  ]);
  assert.equal(requests, 1);
});

test('a quota failure returns one recovery line without retrying or echoing provider error text', async () => {
  let requests = 0;
  const client = testClient(async () => {
    requests++;
    return Response.json({ error: { code: 'insufficient_quota', message: 'unpublishable provider detail' } }, { status: 429 });
  });
  const { chunks, result } = await collect(createMorganResponder({ client })(turn, signal()));
  assert.equal(requests, 1);
  assert.equal(result.status, 'quota');
  assert.equal(result.morganText, '');
  assert.equal(result.firstSpeakablePhrase, null);
  assert.deepEqual(chunks, [{ ...ref, text: 'Let’s pause here.', last: true }]);
  assert.doesNotMatch(JSON.stringify(result), /unpublishable/);
});

test('an interrupted stream and an empty completion cannot pass a live check', async () => {
  for (const body of [
    event('response.output_text.delta', { delta: 'Partial' }),
    event('response.completed', { response: { model } }),
    event('response.incomplete', { response: { model, incomplete_details: { reason: 'max_output_tokens' } } }),
  ]) {
    const client = testClient(async () => new Response(body));
    const { result } = await collect(createMorganResponder({ client })(turn, signal()));
    assert.equal(result.status, 'incomplete');
    assert.equal(result.firstSpeakablePhrase, null);
    assert.equal(result.recoveryLine, 'Let’s pause here.');
  }
});
