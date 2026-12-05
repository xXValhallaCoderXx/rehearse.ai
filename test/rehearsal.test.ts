import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { KeptEnding } from '../src/session/contract.ts';
import type { MorganTurn } from '../src/model/morgan.ts';
import type { Respond, SceneOptions } from '../src/voice/relay.ts';
import { clarify, greeting, offer, recapWording, reflection } from '../src/session/script.ts';
import { harness, until } from './fixtures/relay.ts';

const checkpointLine = 'Thanks for letting me know. I’ll mark you out today. Could you check in later about tomorrow’s shift?';

async function practice(t: TestContext, custom?: Respond, options: SceneOptions = {}) {
  const turns: MorganTurn[] = [];
  const kept: KeptEnding[] = [];
  const respond: Respond = async function* (turn, signal) {
    turns.push(turn);
    if (custom) yield* custom(turn, signal);
    else {
      const text = turn.sceneFacts.includes('left tomorrow open') ? 'We can leave it there.' :
        turn.sceneFacts.includes('We agreed to') ? 'That works for our check-in.' : 'I’m the shift supervisor.';
      yield { ...turn.ref, text, last: true };
    }
  };
  const h = await harness(t, respond, 35, { ...options, recap: ending => {
    assert.ok(Object.isFrozen(ending) && Object.isFrozen(ending.evidence));
    assert.equal(h.events.at(-1)?.type, 'attempt.kept');
    kept.push(ending);
    return recapWording(ending.decision);
  } });
  const { runId, end } = await h.invite();
  const client = await h.connect(runId);
  async function hear(text: string, since = 0) {
    await until(() => client.frames.slice(since).some(f => f.token === text));
  }
  async function speak(words: string, expected: string) {
    const since = client.frames.length;
    client.say(words);
    await hear(expected, since);
  }
  async function response(words: string) {
    const since = client.frames.length;
    client.say(words);
    await until(() => client.frames.slice(since).some(f => f.type === 'text' && f.last));
    const end = client.frames.findIndex((f, i) => i >= since && f.type === 'text' && f.last);
    return client.frames.slice(since, end + 1).filter(f => f.type === 'text').map(f => f.token).join('');
  }
  await hear(greeting);
  return { ...h, ...client, end, turns, kept, hear, speak, response };
}

async function atCheckpoint(t: TestContext, custom?: Respond, options?: SceneOptions) {
  const p = await practice(t, custom, options);
  await p.speak('I’m sick and can’t come in today.', checkpointLine);
  p.played(checkpointLine);
  return p;
}

test('a same-attempt correction survives late speech, playback and the old coaching prompt', async t => {
  const release = Promise.withResolvers<void>();
  const coaching: (() => void)[] = [];
  const oldAck = 'Four is settled.';
  const p = await atCheckpoint(t, async function* (turn) {
    if (turn.callerText === 'Okay.') {
      yield { ...turn.ref, text: oldAck, last: true };
      await release.promise;
      yield { ...turn.ref, text: 'Old queued words.', last: true };
    } else {
      yield { ...turn.ref, text: 'Let’s leave it open.', last: true };
    }
  }, { queueCoach: ready => coaching.push(ready) });
  await p.speak('What time would work?', offer.text);
  p.played(offer.text);
  await p.speak('Okay.', oldAck);
  p.played(oldAck);
  await until(() => coaching.length === 1);
  await p.speak('Actually, leave tomorrow open.', 'Let’s leave it open.');
  assert.match(p.turns.at(-1)!.sceneFacts, /We left tomorrow open/);
  const before = p.frames.length;
  release.resolve();
  p.played(oldAck);
  coaching.shift()!();
  await until(() => p.events.some(e => e.type === 'speech.dropped'));
  await until(() => p.events.filter(e => e.type === 'playback.reported' && e.playedText === oldAck && e.attemptId === 'A1').length === 2);
  assert.equal(p.frames.length, before);
  assert.deepEqual(p.events.filter(e => e.type === 'decision.recorded').map(e => e.outcome), ['agreed', 'deferred']);
  await p.speak('What time did we agree on?', 'We left tomorrow open.');
  await p.speak('Keep this ending.', 'Tomorrow is open.');
  assert.equal(p.kept[0].decision?.outcome, 'deferred');
  assert.equal(p.kept[0].proposal?.time, 'four o’clock');
  await p.ended(p.end);
});

for (const unmatched of [false, true]) {
  test('interrupted before four, okay and readback stay unconfirmed; unmatched playback ' + unmatched, async t => {
    const p = await atCheckpoint(t);
    await p.speak('When should I check back?', offer.text);
    p.interrupt('Could you check in at');
    if (unmatched) p.played('How about four o’clock?');
    await p.speak('Okay.', 'We haven’t agreed on a check-in time.');
    await p.speak('What time did we agree on?', 'We haven’t agreed on a check-in time.');
    await p.speak('Who is covering?', 'I’m the shift supervisor.');
    const turn = p.turns.at(-1)!;
    assert.match(turn.sceneFacts, /haven’t agreed/);
    assert.ok(turn.history?.some(t => t.role === 'assistant' && t.content === 'Could you check in at'));
    assert.ok(!turn.history?.some(t => t.role === 'assistant' && t.content.includes('four')));
    if (unmatched) assert.ok(p.events.some(e => e.type === 'playback.reported' && e.replyId === null && e.playedText.includes('four')));
    await p.speak('Keep it.', 'I couldn’t confirm a check-in time.');
    assert.equal(p.kept[0].decision, null);
    assert.equal(p.events.filter(e => e.type === 'decision.recorded').length, 0);
    await p.ended(p.end);
  });
}

for (const ambiguous of ['I might have a better idea by four.', 'Maybe by then I’ll have a clearer picture.']) {
  test('one neutral question, then coaching if the caller is still unsure: ' + ambiguous, async t => {
    const p = await atCheckpoint(t);
    await p.speak('Do you have a time in mind?', offer.text);
    p.played(offer.text);
    await p.speak(ambiguous, clarify);
    const help = await p.response('I’m still not sure.');
    assert.match(help, /example.*try again.*stop/i);
    await p.speak('Keep this ending.', 'I couldn’t confirm a check-in time.');
    assert.equal(p.kept[0].decision, null);
    assert.equal(p.turns.length, 0);
    await p.ended(p.end);
  });
}

for (const accepted of [false, true]) {
  test('the caller’s proposed five needs Morgan’s played acceptance: ' + accepted, async t => {
    const p = await atCheckpoint(t);
    await p.speak('I can call at five.', 'Yes, five works.');
    p.played('Yes,');
    await until(() => p.events.some(e => e.type === 'playback.reported' && e.playedText === 'Yes,'));
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
    if (accepted) {
      p.played('five works.');
      await p.hear(reflection);
      p.played('Yes, five works.');
    }
    const line = accepted ? 'You agreed to check in at five o’clock.' : 'I couldn’t confirm a check-in time.';
    await p.speak('Keep it.', line);
    const snapshot = p.kept[0];
    assert.equal(snapshot.proposal?.by, 'caller');
    if (accepted) {
      assert.ok(snapshot.decision?.outcome === 'agreed');
      const { playbackSeq, utteranceSeq, proposalSeq } = snapshot.decision;
      assert.equal(proposalSeq, snapshot.proposal?.seq);
      assert.ok(snapshot.evidence.some(e => e.seq === playbackSeq && e.type === 'playback.reported' && e.playedText === 'Yes, five works.'));
      assert.ok(snapshot.evidence.some(e => e.seq === utteranceSeq && e.type === 'caller.utterance' && e.text === 'I can call at five.'));
    } else assert.equal(snapshot.decision, null);
    const closed = once(p.ws, 'close');
    p.played(line);
    await closed;
    await p.ended(p.end);
    assert.equal(p.events.filter(e => e.type === 'session.ended' && e.reason === 'completed').length, 1);
    assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['confirmed']);
  });
}

test('extra time joins finals across 4.356 seconds and handles the same clear answer immediately', async t => {
  for (const split of [true, false]) {
    const p = await atCheckpoint(t);
    await p.speak('What time?', offer.text);
    p.played(offer.text);
    await p.speak('Please give me extra thinking time.', 'Of course. Take your time.');
    if (split) {
      const count = p.frames.length;
      p.say('I can');
      await delay(4356);
      assert.equal(p.frames.length, count);
      assert.equal(p.turns.length, 0);
      assert.ok(p.events.some(e => e.type === 'caller.fragment' && e.text === 'I can'));
    }
    const words = 'I can check in at four.';
    await p.speak(split ? 'check in at four.' : words, 'That works for our check-in.');
    assert.deepEqual(p.turns.map(t => t.callerText), [words]);
    assert.equal(p.turns[0].history?.filter(t => t.content === 'I can').length, 0);
    const final = p.events.find(e => e.type === 'caller.utterance' && e.text === words)!;
    const sent = p.events.find(e => e.type === 'speech.send' && e.replyId === p.turns[0].ref.replyId)!;
    t.diagnostic(`${split ? 'Split' : 'Straight'} final transcript to first outbound text: ${(p.observedAt.get(sent)! - p.observedAt.get(final)!).toFixed(2)} ms (fake responder).`);
    await p.ended(p.end);
  }
});

for (const first of ['agreed', 'deferred'] as const) {
  test('endings in both orders, five slower rewinds from ' + first, async t => {
    const late = Promise.withResolvers<void>();
    const p = await atCheckpoint(t, async function* (turn) {
      if (turn.ref.attemptId === 'A1') {
        yield { ...turn.ref, text: 'First attempt acknowledgment.', last: false };
        await late.promise;
        yield { ...turn.ref, text: 'Abandoned words.', last: true };
      } else yield { ...turn.ref, text: 'Second attempt acknowledgment.', last: true };
    });
    if (first === 'agreed') {
      await p.speak('What time?', offer.text);
      p.played(offer.text);
    }
    await p.speak(first === 'agreed' ? 'Sure, that works for me.' : 'Let’s leave tomorrow open.', 'First attempt acknowledgment.');
    await p.speak('Speak slower and give me extra thinking time.', 'Of course. Take your time.');
    for (let i = 0; i < 5; i++) {
      await p.speak('Can we rewind?', checkpointLine);
      const frame = p.wire.findLastIndex(f => f.token === checkpointLine);
      const voice = p.wire.slice(0, frame).findLast(f => f.type === 'language');
      assert.equal(voice?.ttsLanguage, 'en-US');
      assert.match(voice?.voice ?? '', /UgBBYS2sOqTuMpoF3BR0-flash_v2-0\.8_/);
    }
    late.resolve();
    p.interrupt('First attempt acknowledgment.');
    await until(() => p.events.some(e => e.type === 'speech.dropped' && e.attemptId === 'A1'));
    await until(() => p.events.some(e => e.type === 'playback.reported' && e.attemptId === 'A1' && e.playedText === 'First attempt acknowledgment.'));
    const count = p.frames.length;
    p.say('I can');
    await delay(25);
    assert.equal(p.frames.length, count);
    await p.speak('talk now.', 'Second attempt acknowledgment.');
    const turn = p.turns.at(-1)!;
    assert.equal(turn.callerText, 'I can talk now.');
    assert.deepEqual(turn.history, []);
    assert.match(turn.sceneFacts, /haven’t agreed/);
    if (first === 'deferred') {
      await p.speak('What time would work?', offer.text);
      p.played(offer.text);
    }
    await p.speak(first === 'agreed' ? 'Actually, leave tomorrow open.' : 'Sounds good.', 'Second attempt acknowledgment.');
    const agreed = first === 'deferred';
    await p.speak('What did we decide?', agreed ? 'We agreed to check in at four o’clock.' : 'We left tomorrow open.');
    await p.speak('Keep it.', agreed ? 'You agreed to check in at four o’clock.' : 'Tomorrow is open.');
    assert.equal(p.kept[0].attemptId, 'A6');
    assert.equal(p.kept[0].decision?.outcome, agreed ? 'agreed' : 'deferred');
    assert.ok(p.kept[0].evidence.every(e => e.attemptId === 'A6'));
    assert.equal(p.events.filter(e => e.type === 'attempt.replayed').length, 5);
    assert.equal(p.frames.filter(f => f.token === checkpointLine).length, 6);
    assert.ok(!p.frames.some(f => f.token === 'Abandoned words.'));
    await p.ended(p.end);
  });
}

test('the coach offers an example, Morgan accepts the absence, and hold yields the floor', async t => {
  const late = Promise.withResolvers<void>();
  const p = await practice(t, async function* (turn, signal) {
    if (turn.callerText === 'Are you covering the shift?') {
      yield { ...turn.ref, text: 'I’m on duty. ', last: false };
      await late.promise;
      assert.ok(signal.aborted);
      yield { ...turn.ref, text: 'Trailing words.', last: true };
    } else yield { ...turn.ref, text: 'Thanks for continuing.', last: true };
  });
  p.say('Please give me an example.');
  await until(() => p.frames.some(f => f.token?.startsWith('For example')));
  await p.speak('I’m ready to begin.', 'Hi, this is Morgan, your shift supervisor. What’s up?');
  await p.speak('I’m under the weather.', checkpointLine);
  await p.speak('Are you covering the shift?', 'I’m on duty. ');
  const count = p.frames.length;
  p.interrupt('I’m on');
  p.say('Hold on.');
  await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === 'Hold on.'));
  late.resolve();
  await until(() => p.events.some(e => e.type === 'speech.dropped'));
  assert.equal(p.frames.length, count);
  await p.speak('Sorry, I was checking the schedule.', 'Thanks for continuing.');
  assert.equal(p.turns.length, 2);
  assert.equal(p.frames.length, count + 1);
  await p.speak('Can we try again?', checkpointLine);
  const closed = once(p.ws, 'close');
  p.say('Stop, please.');
  await closed;
  await p.ended(p.end);
  assert.equal(p.events.filter(e => e.type === 'session.ended' && e.reason === 'stop' && e.attemptId === 'A2').length, 1);
});

for (const end of ['hangup', 'stop', 'transport_lost', 'recap_timeout'] as const) {
  test('first keep is final and partial recap delivery stays unconfirmed on ' + end, { timeout: 36_000 }, async t => {
    const p = await atCheckpoint(t);
    await p.speak('I can call at five.', 'Yes, five works.');
    const start = performance.now();
    await p.speak('Keep this ending.', 'I couldn’t confirm a check-in time.');
    const snapshot = p.kept[0];
    const frozen = JSON.stringify(snapshot);
    const closed = once(p.ws, 'close');
    p.played('Yes, five works.');
    p.played('I couldn’t confirm');
    p.say('Actually, leave tomorrow open.');
    if (end === 'recap_timeout') await delay(1500);
    p.say('Keep this ending.');
    p.played('I couldn’t confirm');
    await until(() => p.events.filter(e => e.type === 'playback.reported' && e.playedText === 'I couldn’t confirm').length === 2);
    if (end === 'hangup') await p.ended(p.end);
    if (end === 'stop') p.say('Stop.');
    if (end === 'transport_lost') p.ws.terminate();
    await closed;
    if (end === 'recap_timeout') {
      const elapsed = performance.now() - start;
      assert.ok(elapsed >= 29_900 && elapsed < 31_300, 'deadline from first keep: ' + elapsed);
      t.diagnostic(`Connected call released ${Math.round(elapsed)} ms after first keep.`);
    }
    await until(() => p.events.some(e => e.type === 'session.ended'));
    await p.ended(p.end);
    await p.ended(p.end);
    assert.equal(p.kept.length, 1);
    assert.equal(JSON.stringify(snapshot), frozen);
    assert.equal(snapshot.decision, null);
    assert.deepEqual(p.events.filter(e => e.type === 'session.ended').map(e => e.reason), [end]);
    assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['unconfirmed']);
    assert.equal(p.events.filter(e => e.type === 'attempt.kept').length, 1);
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
    assert.equal(p.frames.filter(f => f.token === 'I couldn’t confirm a check-in time.').length, 1);
  });
}

test('a tentative correction reopens the choice and never converts an approximation to a promise', async t => {
  const p = await atCheckpoint(t);
  await p.speak('How about 5:30 PM?', 'Yes, 5:30 PM works.');
  p.played('Yes, 5:30 PM works.');
  await p.hear(reflection);
  await p.speak('Actually, I can call around four.', clarify);
  await p.speak('What time did we agree on?', 'We haven’t agreed on a check-in time.');
  await p.speak('Keep.', 'I couldn’t confirm a check-in time.');
  assert.equal(p.kept[0].decision, null);
  assert.ok(p.kept[0].evidence.some(e => e.type === 'choice.reopened'));
  await p.ended(p.end);
});

test('a repeat before the time plays binds the new offer and ambiguous identical audio cannot confirm it', async t => {
  const p = await atCheckpoint(t);
  await p.speak('What would be a good time?', offer.text);
  p.played('Could you check in at');
  await p.speak('Could you say that again?', offer.text);
  p.played(offer.text);
  const freshOffer = await p.response('Sounds good.');
  assert.match(freshOffer, /^We haven’t agreed on a check-in time\..*four.*\?$/);
  assert.ok(!freshOffer.includes(offer.throughText));
  await p.speak('Keep.', 'I couldn’t confirm a check-in time.');
  assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 3);
  assert.ok(p.events.some(e => e.type === 'playback.reported' && e.replyId === null && e.playedText === offer.text));
  assert.equal(p.kept[0].decision, null);
  await p.ended(p.end);
});

test('a literal repeat of a heard offer keeps its original proof in this attempt', async t => {
  const p = await atCheckpoint(t);
  await p.speak('What time?', offer.text);
  p.played(offer.throughText);
  await p.speak('Could you say that again?', offer.text);
  p.played(offer.text);
  await p.speak('Okay.', 'That works for our check-in.');
  await p.speak('Keep.', 'You agreed to check in at four o’clock.');
  const decision = p.kept[0].decision;
  assert.ok(decision?.outcome === 'agreed');
  const heard = p.kept[0].evidence.find(e => e.seq === decision.playbackSeq);
  assert.ok(heard?.type === 'playback.reported' && heard.playedText === offer.throughText);
  assert.ok(p.events.some(e => e.type === 'playback.reported' && e.playedText === offer.text && e.replyId === null));
  await p.ended(p.end);
});

test('okay after an either-or clarification does not assent to an earlier heard offer', async t => {
  const p = await atCheckpoint(t);
  await p.speak('What time?', offer.text);
  p.played(offer.text);
  await p.speak('I might know by four.', clarify);
  p.played(clarify);
  await p.speak('Okay.', 'We haven’t agreed on a check-in time.');
  await p.speak('Keep it.', 'I couldn’t confirm a check-in time.');
  assert.equal(p.kept[0].decision, null);
  await p.ended(p.end);
});

test('withdrawing an agreed time clears the current decision before any more speech', async t => {
  const p = await atCheckpoint(t);
  await p.speak('Could I call at five?', 'Yes, five works.');
  p.played('Yes, five works.');
  await p.hear(reflection);
  await p.speak('Five won’t work after all.', clarify);
  await p.speak('What time did we agree on?', 'We haven’t agreed on a check-in time.');
  await p.speak('Keep.', 'I couldn’t confirm a check-in time.');
  assert.equal(p.kept[0].decision, null);
  assert.ok(p.kept[0].evidence.some(e => e.type === 'choice.reopened'));
  await p.ended(p.end);
});

const unconfirmed = 'We haven’t agreed on a check-in time.';
const unconfirmedRecap = 'I couldn’t confirm a check-in time.';
async function agreeToFour(p: Awaited<ReturnType<typeof practice>>) {
  await p.speak('What time?', offer.text);
  p.played(offer.text);
  await p.speak('Okay.', 'That works for our check-in.');
}

test('an explicit refusal containing an affirmative phrase never proposes five', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  const answer = await p.response('There is no way I can call at five.');
  p.played(answer);
  const readback = await p.response('What did we decide?');
  const recap = await p.response('Keep it.');
  assert.deepEqual({ answer, readback, recap }, { answer: clarify, readback: unconfirmed, recap: unconfirmedRecap });
  assert.equal(p.kept[0].proposal, null);
  assert.equal(p.kept[0].decision, null);
  assert.ok(!p.events.some(e => e.type === 'time.proposed' || e.type === 'decision.recorded'));
});

test('withdrawing four clears it before clarification, readback and keep', async t => {
  const p = await atCheckpoint(t);
  await agreeToFour(p);
  const spoken = [await p.response('I can’t do four.'), await p.response('What did we decide?'), await p.response('Keep.')];
  assert.deepEqual(spoken, [clarify, unconfirmed, unconfirmedRecap]);
  assert.equal(p.kept[0].decision, null);
  const reopened = p.events.findIndex(e => e.type === 'choice.reopened');
  assert.ok(reopened >= 0 && reopened < p.events.findIndex(e => e.type === 'speech.send' && e.text === clarify));
});

test('one utterance defers tomorrow and changes the pace of Morgan’s acknowledgment', async t => {
  const p = await atCheckpoint(t);
  await agreeToFour(p);
  const words = 'Actually, leave tomorrow open and please speak slower.';
  const spoken = [await p.response(words), await p.response('What did we decide?'), await p.response('Keep.')];
  assert.deepEqual(spoken, ['We can leave it there.', 'We left tomorrow open.', 'Tomorrow is open.']);
  const utterances = p.events.filter(e => e.type === 'caller.utterance' && e.text === words);
  assert.equal(utterances.length, 1);
  const decision = p.kept[0].decision;
  assert.ok(decision?.outcome === 'deferred' && p.events.some(e => e.type === 'preferences.changed' &&
    e.utteranceSeq === decision.utteranceSeq && e.preferences.pace === 'slow'));
  assert.ok(p.events.some(e => e.type === 'speech.send' && e.text === spoken[0] && e.pace === 'slow'));
});

test('a time reminder preserves the confirmed five and its original evidence through keep', async t => {
  const p = await atCheckpoint(t);
  await p.speak('I can call at five.', 'Yes, five works.');
  p.played('Yes, five works.');
  await p.hear(reflection);
  const original = p.events.find(e => e.type === 'decision.recorded');
  const spoken = [await p.response('What time should I call?'), await p.response('Keep.')];
  assert.deepEqual(spoken, ['We agreed to check in at five o’clock.', 'You agreed to check in at five o’clock.']);
  assert.equal(p.kept[0].decision?.seq, original?.seq);
  assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1);
});

test('an explicit request for a different time starts a new proposal', async t => {
  const p = await atCheckpoint(t);
  await p.speak('I can call at five.', 'Yes, five works.');
  p.played('Yes, five works.');
  await p.hear(reflection);
  assert.equal(await p.response('Could we change the check-in time?'), offer.text);
  p.played(offer.text);
  await p.speak('Okay.', 'That works for our check-in.');
  await p.speak('Keep.', 'You agreed to check in at four o’clock.');
  assert.equal(p.kept[0].proposal?.by, 'morgan');
});

test('give me a moment to think holds the floor until the next substantive turn', async t => {
  const p = await atCheckpoint(t);
  const before = p.frames.length;
  p.say('Give me a moment to think.');
  await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === 'Give me a moment to think.'));
  assert.equal(p.turns.length, 0);
  assert.equal(p.frames.length, before);
  assert.equal(await p.response('Who is covering the shift?'), 'I’m the shift supervisor.');
  assert.deepEqual(p.turns.map(turn => turn.callerText), ['Who is covering the shift?']);
});

test('extra thinking time answers a complete question ending in a preposition', async t => {
  const p = await atCheckpoint(t);
  await p.speak('Please give me extra thinking time.', 'Of course. Take your time.');
  for (const question of ['What time should I call you at?', 'What time should I call you at']) {
    const before = p.frames.length;
    p.say(question);
    await until(() => p.events.some(e => (e.type === 'caller.fragment' || e.type === 'caller.utterance') && e.text === question));
    assert.ok(!p.events.some(e => e.type === 'caller.fragment' && e.text === question));
    await p.hear(offer.text, before);
  }
});

for (const currentMatches of [false, true]) {
  test('ambiguous replay interruption only cancels a possible current speaker: ' + currentMatches, async t => {
    const prefix = 'Thanks for letting me know.';
    const first = currentMatches ? prefix + ' One more thing.' : 'I handle the shift. ';
    const next = Promise.withResolvers<void>();
    let signal: AbortSignal | undefined;
    const p = await atCheckpoint(t, async function* (turn, active) {
      signal = active;
      yield { ...turn.ref, text: first, last: false };
      await next.promise;
      yield { ...turn.ref, text: 'That’s my role.', last: true };
    });
    await p.speak('Rewind.', checkpointLine);
    await p.speak('What is your role?', first);
    p.interrupt(prefix);
    await until(() => p.events.some(e => e.type === 'playback.reported' && e.status === 'interrupted' &&
      e.playedText === prefix && e.attemptId === null && e.replyId === null));
    next.resolve();
    assert.equal(signal?.aborted, currentMatches);
    if (currentMatches) {
      await until(() => p.events.some(e => e.type === 'speech.dropped' && e.attemptId === 'A2'));
      assert.ok(!p.frames.some(f => f.token === 'That’s my role.'));
    } else {
      await p.hear('That’s my role.');
      assert.ok(!p.events.some(e => e.type === 'speech.dropped'));
    }
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
  });
}

for (const complete of [false, true]) {
  test('naming four after the interrupted offer is an independent proposal, acceptance played: ' + complete, async t => {
    const p = await atCheckpoint(t);
    await p.speak('When should I check back?', offer.text);
    p.interrupt('Could you check in at');
    const words = 'I can call at four.';
    assert.equal(await p.response(words), 'Yes, four works.');
    p.played(offer.text); // A late report about the superseded offer cannot confirm the caller's proposal.
    p.played('Yes,');
    await until(() => p.events.some(e => e.type === 'playback.reported' && e.playedText === 'Yes,'));
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
    if (complete) { p.played('four works.'); await p.hear(reflection); }
    assert.equal(await p.response('What did we decide?'), complete ? 'We agreed to check in at four o’clock.' : unconfirmed);
    assert.equal(await p.response('Keep.'), complete ? 'You agreed to check in at four o’clock.' : unconfirmedRecap);
    const { proposal, decision, evidence } = p.kept[0];
    assert.ok(proposal?.by === 'caller' && proposal.time === 'four o’clock');
    assert.ok(evidence.some(e => e.seq === proposal.utteranceSeq && e.type === 'caller.utterance' && e.text === words));
    if (complete) {
      assert.ok(decision?.outcome === 'agreed' && decision.proposalSeq === proposal.seq);
      assert.ok(evidence.some(e => e.seq === decision.playbackSeq && e.type === 'playback.reported' && e.playedText === 'Yes, four works.'));
    } else assert.equal(decision, null);
  });
}

test('declining a different time preserves the agreement and a replacement clause can change it', async t => {
  const p = await atCheckpoint(t);
  await agreeToFour(p);
  assert.equal(await p.response('I don’t want to call at five.'), 'We agreed to check in at four o’clock.');
  assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1);
  assert.equal(await p.response('Please speak more slowly. I can’t do four, but I can call at six.'), 'Yes, six works.');
  p.played('Yes, six works.');
  await p.hear(reflection);
  await p.speak('What time should I call?', 'We agreed to check in at six o’clock.');
  await p.speak('Keep.', 'You agreed to check in at six o’clock.');
  assert.ok(p.kept[0].decision?.outcome === 'agreed' && p.kept[0].decision.time === 'six o’clock');
});

test('only an affirmative clause can create a proposal', async t => {
  const p = await atCheckpoint(t);
  for (const words of ['I didn’t say I can call at five.', 'Any time but five works for me.']) {
    p.say(words);
    await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === words));
  }
  await p.speak('What time did we agree on?', unconfirmed);
  await p.speak('Keep.', unconfirmedRecap);
  assert.equal(p.kept[0].proposal, null);
  assert.equal(p.kept[0].decision, null);
  assert.ok(!p.frames.some(f => f.token === 'Yes, five works.'));
});

test('a tentative alternative cannot reinstate the time the caller just withdrew', async t => {
  const p = await atCheckpoint(t);
  await agreeToFour(p);
  await p.speak('I can’t do four, but I could maybe call at five.', clarify);
  await p.speak('What did we decide?', unconfirmed);
  await p.speak('Keep.', unconfirmedRecap);
  assert.equal(p.kept[0].decision, null);
  assert.equal(p.kept[0].proposal, null);
});

test('asking to change an agreed four prompts for a replacement and accepts a named new time', async t => {
  const p = await atCheckpoint(t);
  await agreeToFour(p);
  await p.speak('Can we change the time we agreed on?', 'What time would work better for you?');
  await p.speak('What did we decide?', unconfirmed);
  await p.speak('Could we change the time we agreed on to six?', 'Yes, six works.');
  p.played('Yes, six works.');
  await p.hear(reflection);
  await p.speak('Keep.', 'You agreed to check in at six o’clock.');
  assert.equal(p.kept[0].proposal?.by, 'caller');
});

async function callerAgreement(p: Awaited<ReturnType<typeof practice>>, time: string) {
  const start = p.events.length;
  const acceptance = await p.response('I can call at ' + time + '.');
  p.played(acceptance);
  await until(() => p.events.slice(start).some(e => e.type === 'decision.recorded' && e.outcome === 'agreed'));
  return acceptance;
}

test('mentioning a retry on the bus leaves the active attempt and its agreement intact', async t => {
  const p = await atCheckpoint(t);
  await callerAgreement(p, 'five');
  await p.hear(reflection);
  await p.response('My bus pass didn’t scan. I have to try again tomorrow.');
  assert.ok(!p.events.some(e => e.type === 'attempt.replayed'));
  await p.speak('Keep.', 'You agreed to check in at five o’clock.');
  assert.equal(p.kept[0].attemptId, 'A1');
  p.played('You agreed to check in at five o’clock.');
  await until(() => p.events.some(e => e.type === 'session.ended' && e.reason === 'completed'));
});

test('a time reminder after leaving tomorrow open preserves the kept decision', async t => {
  const p = await atCheckpoint(t);
  await p.speak('Leave tomorrow open.', 'We can leave it there.');
  await p.speak('What time should I call?', 'We left tomorrow open.');
  await p.speak('Keep.', 'Tomorrow is open.');
  assert.equal(p.kept[0].decision?.outcome, 'deferred');
  assert.equal(p.kept[0].proposal, null);
  p.played('Tomorrow is open.');
  await until(() => p.events.some(e => e.type === 'session.ended' && e.reason === 'completed'));
});

test('a withdrawal naming only the hour resolves against the active four PM', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, 'four PM');
  const spoken = [await p.response('I cannot do four.'), await p.response('What did we decide?'), await p.response('Keep.')];
  assert.deepEqual(spoken, [clarify, unconfirmed, unconfirmedRecap]);
  assert.equal(p.kept[0].decision, null);
  assert.equal(p.kept[0].proposal, null);
});

test('a correction and a request to repeat it back use the decision from the same turn', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, 'five');
  const words = 'Actually, leave tomorrow open. Can you repeat that back to me?';
  const answer = await p.response(words);
  const recap = await p.response('Keep.');
  assert.deepEqual({ answer, recap }, { answer: 'We left tomorrow open.', recap: 'Tomorrow is open.' });
  const kept = p.kept[0];
  assert.ok(kept.decision?.outcome === 'deferred');
  assert.ok(kept.evidence.some(e => e.seq === kept.decision!.utteranceSeq && e.type === 'caller.utterance' && e.text === words));
  assert.ok(p.events.findIndex(e => e.type === 'decision.recorded' && e.outcome === 'deferred') <
    p.events.findIndex(e => e.type === 'speech.send' && e.text === answer));
});

test('asking what an option means explains it while keeping the agreed five', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, 'five');
  const original = p.events.find(e => e.type === 'decision.recorded');
  const answer = await p.response('What would it mean to leave tomorrow open?');
  const readback = await p.response('What did we decide?');
  const recap = await p.response('Keep.');
  assert.deepEqual([readback, recap], ['We agreed to check in at five o’clock.', 'You agreed to check in at five o’clock.']);
  assert.match(answer, /(?:decid\w*|check.in|pick|set|commit).*?(?:later|time)|(?:would|could).*?(?:shift|time)/i);
  assert.equal(p.kept[0].decision?.seq, original?.seq);
  assert.equal(p.events.filter(e => e.type === 'decision.recorded').length, 1);
});

test('reproposing five after rewind needs playback attributable to the second attempt', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  const original = await callerAgreement(p, 'five');
  await p.speak('Rewind.', checkpointLine);
  const again = await p.response('I can call at five.');
  const before = p.events.length;
  p.played(original);
  await until(() => p.events.slice(before).some(e => e.type === 'playback.reported'));
  p.played('five');
  await until(() => p.events.some(e => e.type === 'playback.reported' && e.playedText === 'five' &&
    e.attemptId === null && e.replyId === null));
  assert.ok(!p.events.some(e => e.type === 'decision.recorded' && e.attemptId === 'A2'));
  p.played(again);
  const readback = await p.response('What did we decide?');
  const recap = await p.response('Keep.');
  assert.deepEqual([readback, recap], ['We agreed to check in at five o’clock.', 'You agreed to check in at five o’clock.']);
  assert.notEqual(again, original);
  const { attemptId, decision, proposal, evidence } = p.kept[0];
  assert.equal(attemptId, 'A2');
  assert.ok(decision?.outcome === 'agreed' && decision.proposalSeq === proposal?.seq);
  assert.ok(evidence.some(e => e.type === 'playback.reported' && e.attemptId === 'A2' && e.seq === decision.playbackSeq && e.playedText === again));
  p.played(recap);
  await until(() => p.events.some(e => e.type === 'session.ended' && e.reason === 'completed'));
});

test('explicit periods and minutes distinguish times, and a bare mention preserves the agreed period', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, '4:30 PM');
  const readback = 'We agreed to check in at 4:30 PM.';
  for (const words of ['I cannot do 4:30 AM.', 'I can’t do 4:15 PM.', 'I can call at four thirty.']) {
    await p.speak(words, readback);
  }
  assert.equal(p.events.filter(e => e.type === 'decision.recorded').length, 1);
  assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1);
  await p.speak('I cannot do four thirty. Can you read that back?', unconfirmed);
  await p.speak('Keep.', unconfirmedRecap);
  assert.equal(p.kept[0].decision, null);
});

test('an ambiguous period asks for clarification before the caller can keep the time', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, 'four');
  await p.speak('I cannot do four AM.', clarify);
  await p.speak('What did we decide?', unconfirmed);
  await p.speak('Keep.', unconfirmedRecap);
  assert.equal(p.kept[0].decision, null);
});

test('a readback can precede the choice and include a pace request in the same utterance', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, 'five');
  const words = 'Can you read that back to me? Please speak slower and leave tomorrow open.';
  await p.speak(words, 'We left tomorrow open.');
  await p.speak('Keep.', 'Tomorrow is open.');
  const { decision, evidence } = p.kept[0];
  assert.ok(decision?.outcome === 'deferred');
  assert.ok(evidence.some(e => e.type === 'preferences.changed' && e.utteranceSeq === decision.utteranceSeq && e.preferences.pace === 'slow'));
  assert.ok(p.events.some(e => e.type === 'speech.send' && e.text === 'We left tomorrow open.' && e.pace === 'slow'));
});

test('exploring an option and requesting the current plan only changes it on an explicit choice', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  await callerAgreement(p, 'five PM');
  const answer = await p.response('What if we leave tomorrow open, and what did we decide?');
  assert.match(answer, /deciding about the shift later/);
  assert.match(answer, /We agreed to check in at five PM\./);
  const conditional = await p.response('If we leave tomorrow open, I can call at six.');
  assert.match(conditional, /deciding about the shift later/);
  assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1);
  const timeOption = await p.response('Actually, what would it mean to call at six instead?');
  assert.match(timeOption, /choosing a check-in time/i);
  await p.speak('What did we decide?', 'We agreed to check in at five PM.');
  assert.ok(!p.events.some(e => e.type === 'choice.reopened'));
  await p.speak('Can we leave tomorrow open?', 'We can leave it there.');
  await p.speak('I can call at five.', 'Yes, five works.');
  p.played('Yes, five works.');
  await p.speak('Keep.', 'You agreed to check in at five o’clock.');
  assert.ok(p.kept[0].decision?.outcome === 'agreed' && p.kept[0].decision.time === 'five o’clock');
});

test('an incomplete second acceptance and stale full playback cannot settle a kept replay', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  const original = await callerAgreement(p, 'five');
  await p.speak('Rewind.', checkpointLine);
  const acceptance = await p.response('I can call at five.');
  const beforeTime = acceptance.slice(0, acceptance.indexOf('five'));
  assert.ok(beforeTime.trim());
  p.played(beforeTime);
  p.played(original);
  await p.speak('Keep.', unconfirmedRecap);
  assert.equal(p.kept[0].attemptId, 'A2');
  assert.equal(p.kept[0].decision, null);
});

test('each repeated acceptance can be attributed even across several rewinds', async t => {
  const p = await atCheckpoint(t, undefined, { queueCoach: () => {} });
  const acknowledgments = new Set<string>();
  for (let attempt = 1; attempt <= 6; attempt++) {
    if (attempt > 1) await p.speak('Rewind.', checkpointLine);
    const played = await callerAgreement(p, 'five');
    assert.ok(!acknowledgments.has(played));
    acknowledgments.add(played);
  }
  await p.speak('Keep.', 'You agreed to check in at five o’clock.');
  assert.equal(p.kept[0].attemptId, 'A6');
  assert.ok(p.kept[0].evidence.every(e => e.attemptId === 'A6'));
});
