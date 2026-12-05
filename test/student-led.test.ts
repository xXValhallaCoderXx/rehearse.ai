import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import type { MorganResult, MorganTurn } from '../src/model/morgan.ts';
import { createCoachDriver } from '../src/session/coach.ts';
import { checkpointLine, greeting, offer } from '../src/session/script.ts';
import { pairedArms } from '../src/voice/calls.ts';
import type { Respond, SceneOptions } from '../src/voice/relay.ts';
import { fake, form, harness, path, until } from './fixtures/relay.ts';

const driver = createCoachDriver();
const morganVoice = /^UgBBYS2sOqTuMpoF3BR0-flash_v2-/;
const coachVoice = /^21m00Tcm4TlvDq8ikWAM-flash_v2-/;
type Line = string | { parts: string[]; gate?: Promise<void> };

/** Morgan’s turns use the offline fake. Coach turns, which carry instructions, take the next scripted line. */
function scripted(script: Line[], turns: MorganTurn[]): Respond {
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

async function candidate(t: TestContext, lines: Line[] = [], options: SceneOptions = {}) {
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
async function roleplay(p: Awaited<ReturnType<typeof candidate>>) {
  const first = await p.reply('Um. The library. I need more time on a book.');
  assert.equal(first, 'I’ll be the librarian. Hi there, how can I help you today?');
  assert.match(p.voice() ?? '', morganVoice);
  assert.equal(p.lastPlanned().speaker, 'role');
  p.played(first);
  return first;
}
const librarian = ['[role: librarian] Hi there, how can I help you today?'];

test('both arms get byte-identical TwiML, the arm is logged at connect, and no label is spoken', async t => {
  const h = await harness(t, fake, 35, { assignArm: pairedArms(() => 1), coach: undefined });
  const greetings: string[] = [];
  const twiml: string[] = [];
  for (let i = 0; i < 2; i++) {
    const sid = 'CA' + String(i + 2).repeat(32);
    const body = form();
    body.set('CallSid', sid);
    const response = await h.post(path, body);
    const xml = await response.text();
    const runId = xml.match(/name="runId" value="([0-9a-f-]+)"/u)![1];
    twiml.push(xml.replaceAll(runId, 'RUN'));
    const client = await h.connect(runId, sid);
    await until(() => client.frames.some(f => f.type === 'text' && f.last));
    greetings.push(client.frames.find(f => f.type === 'text')!.token!);
  }
  assert.equal(twiml[0], twiml[1]);
  assert.deepEqual(greetings, [driver.greeting, greeting]);
  assert.deepEqual(h.events.filter(e => e.type === 'arm.assigned').map(e => e.arm), ['student-led', 'scripted']);
  for (const words of greetings) assert.doesNotMatch(words, /scripted|student-led|\barm\b|version [ab]\b|baseline|candidate/i);
});

for (const stage of ['opening', 'coach reply', 'role-play', 'checkpoint', 'recap'] as const) {
  for (const words of ['Stop.', 'I don’t want to continue.', 'Bye.']) {
    test(`an exit ends the student-led call once: ${stage}, ${words}`, async t => {
      const gate = Promise.withResolvers<void>();
      const p = await candidate(t, stage === 'coach reply'
        ? [{ parts: ['[coach] Do you', ' mean the library?'], gate: gate.promise }] : [...librarian, '[role: librarian] Sure, which book?']);
      if (stage === 'coach reply') {
        p.say('Um, the library.');
        await until(() => p.events.some(e => e.type === 'reply.started' && e.replyId === 'R2'));
      }
      if (stage === 'role-play' || stage === 'recap') await roleplay(p);
      if (stage === 'checkpoint') assert.equal(await p.reply('I’m sick today.'), checkpointLine);
      if (stage === 'recap') {
        await p.reply('Can I keep it longer?');
        const since = p.frames.length;
        p.say('Keep this ending.');
        await until(() => p.frames.slice(since).some(f => f.type === 'text'));
      }
      await p.stop(words);
      gate.resolve();
      await until(() => p.events.some(e => e.type === 'session.close'));
      if (stage === 'recap') assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['unconfirmed']);
    });
  }
}

test('B1: after Morgan’s offer is heard, a coach turn supersedes it, so a following okay agrees to nothing', async t => {
  const p = await candidate(t, ['[coach] You could say, “I can check in at four.” Want to try it?']);
  assert.equal(await p.reply('I’m sick today.'), checkpointLine);
  p.played(checkpointLine);
  assert.equal(await p.reply('What time should I call?'), offer.text);
  p.played(offer.text);
  const help = await p.reply('Can you help me say it?');
  assert.equal(help, 'You could say, “I can check in at four.” Want to try it?');
  assert.match(p.voice() ?? '', coachVoice);
  p.played(help);
  const after = await p.reply('Okay.');
  // The coach’s turn replaced the offer as the open question, so Morgan restates her offer before anything is agreed.
  assert.equal(p.decisions().length, 0, after);
  assert.match(after, /four o’clock/);
  assert.equal(p.lastPlanned().speaker, 'morgan');
  p.played(after);
  await p.reply('Okay.');
  assert.deepEqual(p.decisions().map(e => e.outcome), ['agreed']);
});

for (const [claim, line, expected] of [
  ['agreement', '[coach] Great, we agreed on four. Anything else?', /^Great, (?:Only you and Morgan|That’s for you and Morgan|You and Morgan)/],
  ['control', '[coach] Okay. I’ll end the call now. Bye!', /^Okay\. (?:You’re in charge|Say stop whenever|To end, say stop)/],
] as const) {
  test(`the guard replaces a spoken ${claim} claim, and nothing is recorded or ended`, async t => {
    const p = await candidate(t, [line]);
    assert.equal(await p.reply('I’m sick today.'), checkpointLine);
    const said = await p.reply('Can you help me?');
    assert.match(said, expected);
    assert.doesNotMatch(said, /agreed on four|end the call|Bye/);
    assert.deepEqual(p.events.filter(e => e.type === 'guard.replaced').map(e => e.claim), [claim]);
    assert.ok(p.events.some(e => e.type === 'model.cancelled'));
    assert.equal(p.decisions().length, 0);
    assert.ok(!p.frames.some(f => f.type === 'end'));
  });
}

test('pace: “slower” in a role-play gives the 0.8 voice, and rewind replays the checkpoint as the role at that pace', async t => {
  const p = await candidate(t, [...librarian, '[role: librarian] Sure, which book is it?', '[role: librarian] Okay, what’s the title?']);
  const checkpoint = await roleplay(p);
  const kept = p.lastPlanned();
  assert.equal(p.events.filter(e => e.type === 'checkpoint.saved').at(-1)?.checkpointId, 'O1');
  await p.reply('Can I keep it for one more week?');
  assert.equal(await p.reply('Slower, please.'), 'Of course. Take your time.');
  const replay = await p.reply('Try again.');
  assert.equal(replay, checkpoint);
  assert.match(p.voice() ?? '', /^UgBBYS2sOqTuMpoF3BR0-flash_v2-0\.8_/);
  const replayed = p.events.find(e => e.type === 'attempt.replayed');
  assert.equal(replayed?.checkpointId, 'O1');
  assert.equal(p.lastPlanned().attemptId, 'A2');
  assert.equal(p.lastPlanned().role, kept.role);
  p.played(replay);
  await p.reply('Could I have until Friday?');
  // The new attempt’s coach history starts at the replayed checkpoint. Nothing from the discarded attempt is sent.
  const history = p.turns.at(-1)!.history!.map(h => h.content).join(' | ');
  assert.doesNotMatch(history, /one more week|which book/);
  assert.match(history, /^\[role: the librarian\] I’ll be the librarian\./);
  assert.match(p.voice() ?? '', /^UgBBYS2sOqTuMpoF3BR0-flash_v2-0\.8_/);
});

test('the open recap quotes only the kept attempt; keep right after a rewind gives the fixed line', async t => {
  const p = await candidate(t, [...librarian, '[role: librarian] Sure, which book?', '[role: librarian] Friday works for me.']);
  await roleplay(p);
  await p.reply('Can I keep it for one more week?');
  p.played(await p.reply('Try again.'));
  await p.reply('Could I have until Friday?');
  const recap = await p.reply('Keep this ending.');
  assert.equal(recap, 'Here’s what you kept. You practised with the librarian. The last thing you said was: “Could I have until Friday?”');
  assert.match(p.voice() ?? '', coachVoice);
  p.played(recap);
  await until(() => p.events.some(e => e.type === 'session.ended'));
  assert.deepEqual(p.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['completed']);
  assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['confirmed']);
  assert.equal(p.decisions().length, 0);
});

test('keep straight after an open rewind says nothing new has been practised', async t => {
  const p = await candidate(t, [...librarian, '[role: librarian] Sure, which book?']);
  await roleplay(p);
  await p.reply('Can I keep it for one more week?');
  p.played(await p.reply('Try again.'));
  assert.equal(await p.reply('Keep this ending.'),
    'Here’s what you kept. You practised with the librarian. You hadn’t answered the librarian yet in this try.');
});

test('a pause after a coach reply resumes with that reply, not the greeting', async t => {
  const p = await candidate(t, ['[coach] I can be your teacher, or help you find words first. Which do you want?']);
  const asked = await p.reply('Can we practise asking my teacher for more time?');
  p.played(asked);
  p.say('Give me a moment.');
  await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === 'Give me a moment.'));
  assert.equal(await p.reply('Go on.'), asked);
});

test('attribution: a repeated model opening still reaches complete playback, segment by segment', async t => {
  const p = await candidate(t, ['[coach] Sure. Do you mean the library?', '[coach] Sure. Do you want some words to start?']);
  const first = await p.reply('Um.');
  p.played(first);
  const second = await p.reply('Hmm, not sure.');
  assert.equal(second, 'Sure. Do you want some words to start?');
  const replyId = p.lastPlanned().replyId;
  p.played('Sure.');
  p.played('Do you want some words to start?');
  await until(() => p.events.filter(e => e.type === 'playback.reported' && e.replyId === replyId).length === 2);
  const reports = p.events.flatMap(e => e.type === 'playback.reported' && e.replyId === replyId ? [e] : []);
  assert.equal(reports.at(-1)?.playedText, second);
  assert.equal(reports.at(-1)?.status, 'complete');
});

test('late callbacks: a tag that resolves after a keep or a stop sends nothing', async t => {
  for (const exit of ['keep', 'stop'] as const) {
    const gate = Promise.withResolvers<void>();
    const p = await candidate(t, [{ parts: ['[ro', 'le: librarian] Hello there.'], gate: gate.promise }]);
    assert.equal(await p.reply('I’m sick today.'), checkpointLine);
    p.played(checkpointLine);
    p.say('Help me practise the library instead.');
    await until(() => p.events.some(e => e.type === 'reply.started' && e.replyId === 'R3'));
    if (exit === 'keep') await p.reply('Keep this ending.');
    else await p.stop('Stop.');
    const before = p.frames.length;
    gate.resolve();
    await until(() => p.events.some(e => e.type === 'model.cancelled' && e.replyId === 'R3'));
    assert.equal(p.frames.length, before);
    assert.ok(!p.frames.some(f => f.token?.includes('librarian')));
    assert.ok(!p.events.some(e => e.type === 'reply.planned' && e.speaker === 'role'));
  }
});

test('the intro does not open Morgan’s scene for “I’m not ready” or another situation, and does for a whole “start”', async t => {
  const p = await candidate(t, ['[coach] That’s fine. Would you like some words first?', '[coach] Okay. Who would you like to talk to?']);
  assert.equal(await p.reply('I’m not ready.'), 'That’s fine. Would you like some words first?');
  assert.equal(await p.reply('Start with my landlord.'), 'Okay. Who would you like to talk to?');
  assert.equal(await p.reply('Okay, let’s start.'), 'Hi, this is Morgan, your shift supervisor. What’s up?');
});

test('a change of mind back to the planned call opens Morgan’s scene, from the intro and from a role-play', async t => {
  const p = await candidate(t, ['[coach] Okay. Who would you like to talk to?', ...librarian]);
  await p.reply('Something else.');
  assert.equal(await p.reply('Actually no, let’s do the sick call.'), 'Hi, this is Morgan, your shift supervisor. What’s up?');
  const q = await candidate(t, librarian);
  await roleplay(q);
  assert.equal(await q.reply('Can we go back to the sick call?'), 'Hi, this is Morgan, your shift supervisor. What’s up?');
  assert.equal(await q.reply('I’m sick today.'), checkpointLine);
  assert.ok(p.turns.slice(0, 2).every(turn => turn.instructions?.includes('Current state: The call has just started')));
});

test('model and cost diagnostics: finished replies carry tokens, and redacted records carry no words or role names', async t => {
  const p = await candidate(t, librarian);
  await roleplay(p);
  const finished = p.events.find(e => e.type === 'model.finished');
  assert.deepEqual(finished && [finished.inputTokens, finished.outputTokens, finished.estimatedCostUsd], [400, 30, 0.0004]);
  const { redactedRecord } = await import('../src/voice/relay.ts');
  const redacted = JSON.stringify(p.events.map(redactedRecord));
  assert.doesNotMatch(redacted, /librarian|library|more time/i);
});
