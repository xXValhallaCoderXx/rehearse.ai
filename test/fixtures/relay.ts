import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:http';
import { parse } from 'node:querystring';
import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import twilio from 'twilio';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.ts';
import { createCoachDriver } from '../../src/session/coach.ts';
import { fakeResponder } from '../../src/session/fake-responder.ts';
import { greeting } from '../../src/session/script.ts';
import type { Arm } from '../../src/voice/calls.ts';
import type { Respond, VoiceRecord, SceneOptions } from '../../src/voice/relay.ts';

export const origin = 'https://rehearsal.example.test';
export const relayOrigin = origin.replace('https:', 'wss:');
export const path = '/twilio/voice';
export const relayPath = '/twilio/relay/';
const token = 'offline-test-fixture';
export const callSid = 'CA' + '1'.repeat(32);
export const form = () => new URLSearchParams({ CallSid: callSid, From: '+12025550123', To: '+12025550124' });
export const fake: Respond = ({ ref }, signal) => fakeResponder({ ...ref, speaker: 'morgan', pace: 'normal',
  text: 'Tomorrow stays open.' }, signal);

/**
 * REHEARSE_TEST_ARM=student-led re-runs the signed suites against the opt-in coach. Two texts are held by arm so the
 * same tests can drive both: the greeting keeps the scripted wording, and the model’s coach turns are answered by
 * a stand-in that carries the scripted help’s content. Every control, record and playback path is the candidate’s.
 */
export const testArm = process.env.REHEARSE_TEST_ARM === 'student-led';
const coachStandIn = '[coach] For example, you could say “I can check in at five.” You can ask for another example, try again, or stop.';
function withArm(respond: Respond, options: SceneOptions): [Respond, SceneOptions] {
  if (!testArm || 'coach' in options) return [respond, options];
  const answer: Respond = (turn, signal) => turn.instructions
    ? fakeResponder({ ...turn.ref, speaker: 'coach', pace: 'normal', text: coachStandIn }, signal) : respond(turn, signal);
  return [answer, { coach: { ...createCoachDriver(), greeting }, ...options }];
}

export async function until(predicate: () => boolean) {
  const deadline = performance.now() + 3000;
  while (!predicate()) {
    assert.ok(performance.now() < deadline, 'expected Relay observation');
    await delay(3);
  }
}

export async function harness(t: TestContext, scripted = fake, grace = 1000, scene: SceneOptions & { assignArm?: () => Arm } = {}) {
  const [respond, options] = withArm(scripted, scene);
  const events: VoiceRecord[] = [];
  const observedAt = new Map<VoiceRecord, number>();
  const clients = new Set<WebSocket>();
  const app = createApp({ publicBaseUrl: origin, authToken: token, respond, observe: e => { events.push(e); observedAt.set(e, performance.now()); }, ...options, callbackGraceMs: grace });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const address = app.address();
  assert.ok(address && typeof address !== 'string');
  const local = 'http://127.0.0.1:' + address.port;
  t.after(async () => {
    for (const ws of clients) ws.terminate();
    await new Promise<void>(resolve => app.close(() => resolve()));
  });
  const signature = (url: string, body?: URLSearchParams) => twilio.getExpectedTwilioSignature(token, url,
    body ? parse(body.toString()) : {});
  function post(route: string, body: URLSearchParams, signed: string | null = signature(origin + route, body)) {
    return fetch(local + route, { method: 'POST', body, headers: { 'x-forwarded-host': 'ignored.example.test',
      ...(signed !== null ? { 'x-twilio-signature': signed } : {}) } });
  }
  async function invite(body = form()) {
    const response = await post(path, body);
    assert.equal(response.status, 200);
    const xml = await response.text();
    const match = xml.match(/name="runId" value="([0-9a-f-]+)"/u);
    assert.ok(match);
    const end = '/twilio/voice/end?run=' + match[1];
    assert.ok(xml.includes('action="' + origin + end + '"'));
    assert.ok(xml.includes('url="' + relayOrigin + relayPath + '"'));
    assert.ok(xml.includes('interruptible="speech"'));
    assert.ok(xml.includes('reportInputDuringAgentSpeech="speech"'));
    return { runId: match[1], end };
  }
  async function connect(runId: string, sid = callSid) {
    const route = relayPath + '?edge=%2Fsg';
    const ws = new WebSocket(local.replace('http:', 'ws:') + route, {
      headers: { 'x-twilio-signature': signature(relayOrigin + route), 'x-forwarded-proto': 'http' },
    });
    clients.add(ws);
    const wire: { type: string; token?: string; last?: boolean; voice?: string; ttsLanguage?: string }[] = [];
    const frames: typeof wire = [];
    ws.on('message', data => {
      const frame = JSON.parse(data.toString());
      wire.push(frame);
      if (frame.type !== 'language') frames.push(frame);
    });
    await once(ws, 'open');
    const send = (frame: object) => ws.send(JSON.stringify(frame));
    send({ type: 'setup', callSid: sid, customParameters: { runId }, from: form().get('From') });
    const say = (voicePrompt: string) => send({ type: 'prompt', last: true, voicePrompt });
    const played = (value: string) => send({ type: 'info', name: 'tokensPlayed', value });
    const interrupt = (utteranceUntilInterrupt: string) => send({ type: 'interrupt', utteranceUntilInterrupt });
    return { ws, frames, wire, send, say, played, interrupt };
  }
  function ended(end: string, sid = callSid) {
    return post(end, new URLSearchParams({ CallSid: sid, CallStatus: 'completed', SessionStatus: 'completed', SessionDuration: '17' }));
  }
  function probe(route: string, signed?: string) {
    return new Promise<number | undefined>((resolve, reject) => {
      const req = request(local + route, { headers: { upgrade: 'websocket', connection: 'Upgrade',
        'sec-websocket-version': '13', 'sec-websocket-key': randomBytes(16).toString('base64'),
        ...(signed ? { 'x-twilio-signature': signed } : {}) } });
      req.on('response', res => { res.resume(); resolve(res.statusCode); });
      req.on('upgrade', (res, socket) => { socket.destroy(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end();
    });
  }
  return { events, observedAt, signature, post, invite, connect, ended, probe, local };
}
