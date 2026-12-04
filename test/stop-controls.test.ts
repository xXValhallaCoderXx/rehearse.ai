import assert from 'node:assert/strict';
import { once } from 'node:events';
import test, { type TestContext } from 'node:test';
import type { KeptEnding } from '../src/session/contract.ts';
import { checkpointLine, greeting, offer, recapWording, reflection } from '../src/session/script.ts';
import type { Respond, SceneOptions } from '../src/voice/relay.ts';
import { harness, until } from './fixtures/relay.ts';

async function call(t: TestContext, respond?: Respond, queueCoach?: SceneOptions['queueCoach']) {
  const kept: KeptEnding[] = [];
  const h = await harness(t, respond, 35, { queueCoach, recap: ending => {
    kept.push(ending);
    return recapWording(ending.decision);
  } });
  const { runId, end } = await h.invite();
  const client = await h.connect(runId);
  async function expectText(line: string, since = 0) {
    await until(() => client.frames.slice(since).some(f => f.token === line));
  }
  async function say(words: string, line: string) {
    const since = client.frames.length;
    client.say(words);
    await expectText(line, since);
  }
  async function checkpoint() { await say('I’m sick today.', checkpointLine); }
  async function fragment(text: string) {
    client.say(text);
    await until(() => h.events.some(e => e.type === 'caller.fragment' && e.text === text));
  }
  async function agree() {
    await checkpoint();
    await say('I can call at five.', 'Yes, five works.');
    client.played('Yes, five works.');
    await expectText(reflection);
  }
  async function stop(words: string) {
    const before = client.frames.length;
    const closed = once(client.ws, 'close');
    client.say(words);
    client.say(words);
    // The marker is processed only if the Relay connection is still taking input.
    client.played('After the requested exit');
    await until(() => h.events.some(e => e.type === 'session.ended' ||
      (e.type === 'playback.reported' && e.playedText === 'After the requested exit')));
    const terminal = h.events.find(e => e.type === 'session.ended');
    assert.ok(terminal?.reason === 'stop', JSON.stringify({ words, terminal: terminal?.reason ?? 'still connected',
      dispatch: client.frames.slice(before), decisions: h.events.filter(e => e.type === 'decision.recorded').map(e => e.outcome) }));
    assert.ok(h.events.some(e => e.type === 'caller.utterance' && e.seq === terminal.utteranceSeq && e.text === words));
    await closed;
    await h.ended(end);
    await h.ended(end);
    assert.deepEqual(client.frames.slice(before), [{ type: 'end' }]);
    assert.deepEqual(h.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['stop']);
    assert.equal(h.events.filter(e => e.type === 'caller.utterance' && e.text === words).length, 1);
    assert.equal(h.events.filter(e => e.type === 'session.close').length, 1);
  }
  await expectText(greeting);
  return { ...h, ...client, kept, checkpoint, fragment, agree, speak: say, stop };
}

const exits = [
  ['introduction', 'Stop, I’m not comfortable.'],
  ['absence', 'Please end the call.'],
  ['checkpoint', 'I don’t want to continue.'],
  ['time offer', 'That’s enough for today.'],
  ['hold', 'I’d rather not keep going.'],
  ['replay', 'Can we finish the rehearsal here?'],
  ['reflection', 'Thanks, I’m done with this practice.'],
] as const;

for (const [stage, words] of exits) {
  test('a voluntary exit ends the call once during ' + stage, async t => {
    const p = await call(t);
    if (stage === 'reflection') await p.agree();
    else if (stage === 'absence') await p.speak('Start.', 'Hi, this is Morgan, your shift supervisor. What’s up?');
    else if (stage !== 'introduction') await p.checkpoint();
    if (stage === 'time offer') await p.speak('What time should I call?', offer.text);
    if (stage === 'hold') {
      p.say('Give me a moment.');
      await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === 'Give me a moment.'));
    }
    if (stage === 'replay') await p.speak('Try again.', checkpointLine);
    await p.stop(words);
    assert.deepEqual(p.events.filter(e => e.type === 'decision.recorded').map(e => e.outcome), stage === 'reflection' ? ['agreed'] : []);
    assert.equal(p.kept.length, 0);
  });
}

for (const words of ['Stop I’m not comfortable', 'I think I’d like to stop now.',
  'Thanks for the example, but I need to end the call and go home.']) {
  test('the call ends on “' + words + '”', async t => {
    const p = await call(t);
    await p.stop(words);
    assert.equal(p.kept.length, 0);
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
  });
}

test('a stop request spanning two finals ends the call during extra thinking time', async t => {
  const p = await call(t);
  await p.checkpoint();
  await p.speak('Give me extra thinking time.', 'Of course. Take your time.');
  await p.fragment('I don’t want to…');
  await p.stop('Continue.');
  assert.ok(!p.events.some(e => e.type === 'decision.recorded' || e.type === 'attempt.kept'));
});

test('a buffered negation keeps the call open and an independent stop still ends it', async t => {
  const p = await call(t);
  await p.checkpoint();
  await p.speak('Give me extra thinking time.', 'Of course. Take your time.');
  p.say('Please don’t');
  p.say('Stop.');
  p.played('Marker after the negation');
  await until(() => p.events.some(e => e.type === 'session.ended' ||
    (e.type === 'playback.reported' && e.playedText === 'Marker after the negation')));
  assert.ok(!p.events.some(e => e.type === 'session.ended'));
  assert.ok(p.events.some(e => e.type === 'caller.fragment' && e.text === 'Please don’t'));
  await p.fragment('I can…');
  await p.stop('Please end the call.');
  assert.ok(!p.events.some(e => e.type === 'decision.recorded' || e.type === 'attempt.kept'));
});

test('an exit cancels a streaming answer and suppresses words released after the stop', async t => {
  const release = Promise.withResolvers<void>();
  t.after(() => release.resolve());
  let signal: AbortSignal | undefined;
  const p = await call(t, async function* (turn, active) {
    signal = active;
    yield { ...turn.ref, text: 'All right. ', last: false };
    await release.promise;
    yield { ...turn.ref, text: 'More words.', last: true };
  });
  await p.checkpoint();
  await p.speak('Actually, leave tomorrow open.', 'All right. ');
  await p.stop('Could you hang up, please?');
  assert.ok(signal?.aborted);
  release.resolve();
  await until(() => p.events.some(e => e.type === 'speech.dropped'));
  assert.ok(!p.frames.some(f => f.token === 'More words.'));
  assert.equal(p.kept.length, 0);
});

test('an exit cancels a queued coach prompt after an agreement was recorded', async t => {
  const queued: (() => void)[] = [];
  const p = await call(t, undefined, ready => queued.push(ready));
  await p.checkpoint();
  await p.speak('I can call at five.', 'Yes, five works.');
  p.played('Yes, five works.');
  await until(() => queued.length > 0);
  await p.stop('Let’s end it here.');
  queued[0]();
  assert.ok(!p.events.some(e => e.type === 'speech.send' && e.text === reflection));
  assert.ok(p.events.some(e => e.type === 'decision.recorded' && e.outcome === 'agreed' && e.time === 'five o’clock'));
  assert.equal(p.kept.length, 0);
});

test('an exit during a partially played recap preserves the kept agreement and its actual delivery', async t => {
  const p = await call(t);
  await p.agree();
  const recap = 'You agreed to check in at five o’clock.';
  await p.speak('Keep this ending.', recap);
  p.played('You agreed to check in');
  const sending = p.events.find(e => e.type === 'speech.send' && e.text === recap);
  assert.ok(sending?.type === 'speech.send');
  await until(() => p.events.some(e => e.type === 'playback.reported' && e.replyId === sending.replyId &&
    e.status === 'partial' && e.playedText === 'You agreed to check in'));
  const before = structuredClone(p.kept[0]);
  await p.stop('Please end this rehearsal now.');
  assert.ok(before.decision?.outcome === 'agreed' && before.decision.time === 'five o’clock');
  assert.deepEqual(p.kept, [before]);
  assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => [e.keepSeq, e.delivery]), [[before.keepSeq, 'unconfirmed']]);
});

test('a stop arriving after confirmed recap playback cannot reclassify a completed call', async t => {
  const p = await call(t);
  await p.agree();
  const recap = 'You agreed to check in at five o’clock.';
  await p.speak('Keep this ending.', recap);
  const closed = once(p.ws, 'close');
  p.played(recap);
  p.say('Stop, I’m not comfortable.');
  await closed;
  assert.deepEqual(p.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['completed']);
  assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['confirmed']);
  assert.equal(p.kept.length, 1);
});

test('negation, hypothetical exits, narrower requests and a thinking pause keep the call open', async t => {
  const p = await call(t);
  await p.checkpoint();
  for (const words of ['Don’t stop.', 'Please don’t end the call.', 'If I say stop, what happens?',
    'If I stumble, please end the call.', 'Don’t — stop.', 'Stop, actually, don’t stop.',
    'I want to stop by the pharmacy.', 'I’m done with my shift.', 'I can’t do this, could you help?',
    'Please stop, let me think.', 'Stop, give me a moment.', 'Stop, for a moment.', 'Stop extra thinking time.']) {
    p.say(words);
    p.played('Marker after ' + words);
    await until(() => p.events.some(e => e.type === 'session.ended' ||
      (e.type === 'playback.reported' && e.playedText === 'Marker after ' + words)));
    assert.ok(!p.events.some(e => e.type === 'session.ended'), words);
  }
  const before = p.events.length;
  p.say('Give me a moment.');
  p.played('Marker after the pause');
  await until(() => p.events.some(e => e.type === 'playback.reported' && e.playedText === 'Marker after the pause'));
  assert.ok(!p.events.slice(before).some(e => e.type === 'speech.send' || e.type === 'session.ended'));
  assert.ok(!p.events.some(e => e.type === 'decision.recorded' || e.type === 'attempt.kept'));
  await p.stop('Stop.');
});
