import assert from 'node:assert/strict';
import { once } from 'node:events';
import type { TestContext } from 'node:test';
import type { MorganResult, MorganTurn } from '../../src/model/morgan.ts';
import { createCoachDriver } from '../../src/session/coach.ts';
import type { Respond, SceneOptions } from '../../src/voice/relay.ts';
import { fake, harness, until } from './relay.ts';

/** Signed Relay calls on the opt-in student-led coach, with scripted coach turns in place of the model. */
export const driver = createCoachDriver();
export const morganVoice = /^UgBBYS2sOqTuMpoF3BR0-flash_v2-/;
export const coachVoice = /^21m00Tcm4TlvDq8ikWAM-flash_v2-/;
export type Line = string | { parts: string[]; gate?: Promise<void> };

/** Morgan’s turns use the offline fake. Coach turns, which carry instructions, take the next scripted line. */
export function scripted(script: Line[], turns: MorganTurn[]): Respond {
  const lines = [...script];
  return async function* (turn, signal) {
    turns.push(turn);
    if (!turn.instructions) return yield* fake(turn, signal);
    const line = lines.shift() ?? '[coach] What would you like to try?';
    const parts = typeof line === 'string' ? line.split(/(?<= )/) : line.parts;
    for (const [i, text] of parts.entries()) {
      if (typeof line !== 'string' && line.gate && i === 1) await line.gate;
      yield { ...turn.ref, text, last: i === parts.length - 1 };
    }
    return { status: 'completed', requestedModel: 'fake', returnedModel: 'fake', morganText: parts.join(''),
      firstSpeakablePhrase: null, usage: { input_tokens: 400, output_tokens: 30 } as MorganResult['usage'],
      estimatedCostUsd: 0.0004, rateLimits: null, recoveryLine: null };
  };
}

export async function candidate(t: TestContext, lines: Line[] = [], options: SceneOptions = {}) {
  const turns: MorganTurn[] = [];
  const h = await harness(t, scripted(lines, turns), 35, { coach: driver, ...options });
  const { runId, end } = await h.invite();
  const client = await h.connect(runId);
  const textSince = (since: number) => client.frames.slice(since).filter(f => f.type === 'text');
  async function reply(words: string) {
    const since = client.frames.length;
    client.say(words);
    await until(() => textSince(since).some(f => f.last));
    const texts = textSince(since);
    return texts.slice(0, texts.findIndex(f => f.last) + 1).map(f => f.token).join('');
  }
  /** The voice in force for the most recent text frame. */
  const voice = () => client.wire.slice(0, client.wire.findLastIndex(f => f.type === 'text')).findLast(f => f.type === 'language')?.voice;
  const replies = () => h.events.filter(e => 'v' in e && e.type === 'reply.planned');
  const lastPlanned = () => replies().at(-1) as Extract<(typeof h.events)[number], { type: 'reply.planned' }>;
  async function stop(words: string) {
    const before = client.frames.length;
    const closed = once(client.ws, 'close');
    client.say(words);
    client.say(words);
    client.played('After the requested exit');
    await until(() => h.events.some(e => e.type === 'session.ended'));
    await closed;
    await h.ended(end);
    assert.deepEqual(client.frames.slice(before), [{ type: 'end' }]);
    assert.deepEqual(h.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['stop']);
    assert.equal(h.events.filter(e => e.type === 'session.close').length, 1);
  }
  await until(() => client.frames.some(f => f.token === driver.greeting));
  client.played(driver.greeting);
  return { ...h, ...client, runId, end, turns, reply, voice, lastPlanned, stop,
    decisions: () => h.events.filter(e => e.type === 'decision.recorded') };
}

/** Bring the student’s own practice to its checkpoint: the first complete line of a named role. */
export async function roleplay(p: Awaited<ReturnType<typeof candidate>>) {
  const first = await p.reply('Um. The library. I need more time on a book.');
  assert.equal(first, 'I’ll be the librarian. Hi there, how can I help you today?');
  assert.match(p.voice() ?? '', morganVoice);
  assert.equal(p.lastPlanned().speaker, 'role');
  p.played(first);
  return first;
}
export const librarian = ['[role: librarian] Hi there, how can I help you today?'];
