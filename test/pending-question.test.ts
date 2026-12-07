import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { KeptEnding } from '../src/session/contract.ts';
import { checkpointLine, greeting, recapWording, reflection } from '../src/session/script.ts';
import type { Respond } from '../src/voice/relay.ts';
import { harness, testArm, until } from './fixtures/relay.ts';

const fourRecap = 'You agreed to check in at four o’clock.';
const fiveRecap = 'You agreed to check in at five o’clock.';
const noTime = 'I couldn’t confirm a check-in time.';

const scripted: Respond = async function* (turn) {
  const answer = turn.callerText.includes('role') ? 'I’m your shift supervisor.' :
    turn.callerText.includes('shift start') ? 'I don’t have tomorrow’s start time.' :
    turn.sceneFacts.includes('left tomorrow open') ? 'We can leave it open.' :
    turn.sceneFacts.includes('We agreed to') ? 'That works for our check-in.' : 'I’m your shift supervisor.';
  yield { ...turn.ref, text: answer, last: true };
};

async function call(t: TestContext, respond = scripted) {
  const kept: KeptEnding[] = [];
  const coachQueue: (() => void)[] = [];
  const h = await harness(t, respond, 35, {
    queueCoach: callback => coachQueue.push(callback),
    recap: ending => { kept.push(ending); return recapWording(ending.decision); },
  });
  const { runId, end } = await h.invite();
  const client = await h.connect(runId);
  async function nextText(since: number) {
    await until(() => client.frames.slice(since).some(f => f.type === 'text' && f.last));
    const last = client.frames.findIndex((f, i) => i >= since && f.type === 'text' && f.last);
    return client.frames.slice(since, last + 1).filter(f => f.type === 'text').map(f => f.token).join('');
  }
  async function turn(words: string) {
    const since = client.frames.length;
    client.say(words);
    return nextText(since);
  }
  async function play(words: string) {
    const since = h.events.length;
    client.played(words);
    await until(() => h.events.slice(since).some(e => e.type === 'playback.reported'));
  }
  async function askCoach() {
    assert.equal(coachQueue.length, 1);
    const since = client.frames.length;
    coachQueue.shift()!();
    assert.equal(await nextText(since), reflection);
    await play(reflection);
  }
  async function keep(expected: string) {
    assert.ok(!h.events.some(e => e.type === 'session.ended'));
    const recap = await turn('Keep this ending.');
    assert.equal(recap, expected);
    assert.equal(kept.length, 1);
    await play(recap);
    await until(() => h.events.some(e => e.type === 'session.ended'));
    assert.equal((await h.ended(end)).status, 200);
    assert.deepEqual(h.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['completed']);
    assert.deepEqual(h.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['confirmed']);
    return kept[0];
  }
  assert.equal(await nextText(0), greeting);
  assert.equal(await turn('I’m sick and can’t come in today.'), checkpointLine);
  await play(checkpointLine);
  return { ...h, ...client, turn, play, askCoach, keep, coachQueue, nextText };
}
type Call = Awaited<ReturnType<typeof call>>;

async function offerFour(p: Call) {
  const text = await p.turn('What time would work for you?');
  assert.match(text, /(?:four|4)\b.*\?/i);
  return text;
}

async function agreeFive(p: Call) {
  const acceptance = await p.turn('I can call at five.');
  assert.match(acceptance, /five/i);
  await p.play(acceptance);
  const decision = p.events.find(e => e.type === 'decision.recorded' && e.outcome === 'agreed');
  assert.ok(decision?.type === 'decision.recorded');
  await p.askCoach();
  return decision.seq;
}

function verifyAgreement(kept: KeptEnding, time: string, words: string, played: string) {
  const { decision, proposal, evidence, attemptId } = kept;
  assert.ok(decision?.outcome === 'agreed' && proposal && decision.time === time);
  assert.equal(decision.proposalSeq, proposal.seq);
  assert.ok(evidence.some(e => e.type === 'playback.reported' && e.seq === decision.playbackSeq &&
    e.attemptId === attemptId && e.replyId !== null && e.playedText === played));
  assert.ok(evidence.some(e => e.type === 'caller.utterance' && e.seq === decision.utteranceSeq && e.text === words));
  if (proposal.by === 'morgan') {
    assert.ok(decision.utteranceSeq > decision.playbackSeq, 'The caller accepted after hearing Morgan’s offer');
    assert.ok(evidence.some(e => e.type === 'question.asked' && e.speaker === 'morgan' && e.expects === 'offer' &&
      e.proposalSeq === proposal.seq && e.replyId === proposal.replyId));
    // The cited playback is of Morgan’s offer, or of her restatement of the same offer after a detour.
    assert.ok(evidence.some(e => e.type === 'question.heard' && e.proposalSeq === proposal.seq &&
      e.playbackSeq === decision.playbackSeq && evidence.some(q => q.type === 'question.asked' && q.speaker === 'morgan' &&
        q.expects === 'offer' && q.proposalSeq === proposal.seq && q.replyId === e.replyId)));
  } else {
    assert.equal(decision.utteranceSeq, proposal.utteranceSeq);
    assert.ok(decision.playbackSeq > proposal.seq, 'Morgan accepted after the caller proposed a time');
  }
}

for (const assent of ['Sure.', 'Yes, I can do that.', 'Okay, I will.']) {
  test('assent to the general checkpoint advances to choosing a time: ' + assent, async t => {
    const p = await call(t);
    const next = await p.turn(assent);
    await p.play(next);
    const kept = await p.keep(noTime);
    assert.equal(kept.decision, null);
    assert.equal(p.coachQueue.length, 0, 'The coach must wait for an ending');
    assert.match(next, /(?:when|what time|check in at|a time|four).*\?/i);
  });
}

test('general availability after hearing four does not agree to that specific time', async t => {
  const p = await call(t);
  await p.play(await offerFour(p));
  const answer = await p.turn('I can check in later.');
  assert.doesNotMatch(answer, /we agreed|four works|that works for our check-in/i);
  assert.equal((await p.keep(noTime)).decision, null);
});

for (const completed of [false, true]) {
  test('a lone five answers the replacement-time question; acceptance played: ' + completed, async t => {
    const p = await call(t);
    const offer = await offerFour(p);
    await p.play(offer);
    await p.turn('Okay.');
    assert.match(await p.turn('Can we change the check-in time?'), /what time|when/i);
    const acceptance = await p.turn('Five.');
    assert.match(acceptance, /five/i);
    assert.doesNotMatch(acceptance, /\?$/);
    const since = p.events.length;
    await p.play(completed ? acceptance : acceptance.slice(0, 2));
    const kept = await p.keep(completed ? fiveRecap : noTime);
    assert.equal(kept.proposal?.by, 'caller');
    if (completed) verifyAgreement(kept, 'five o’clock', 'Five.', acceptance);
    else {
      assert.equal(kept.decision, null);
      assert.ok(!p.events.slice(since).some(e => e.type === 'decision.recorded'));
    }
  });
}

for (const remark of ['Actually, that went well.', 'No thanks.', 'I mean, that felt easier this time.', 'I can’t say I enjoyed that.']) {
  test('a reflection on the exercise preserves the recorded five: ' + remark, async t => {
    const p = await call(t);
    const original = await agreeFive(p);
    assert.match(await p.turn(remark), /keep.*try again/i);
    const kept = await p.keep(fiveRecap);
    assert.equal(kept.decision?.seq, original);
    assert.ok(!kept.evidence.some(e => e.type === 'choice.reopened'));
    assert.ok(kept.evidence.some(e => e.type === 'question.asked' && e.expects === 'reflection' && e.speaker === 'coach' && e.seq > original));
  });
}

for (const [words, expected] of [
  ['Actually, I can’t make the bus at five.', /keep.*try again/i],
  ['What time does the train leave?', /keep.*try again/i],
  ['What time does tomorrow’s shift begin?', /don.t have the shift start time/i],
] as const) {
  test('a detour after five keeps the original agreement: ' + words, async t => {
    const p = await call(t);
    const original = await agreeFive(p);
    assert.match(await p.turn(words), expected);
    const kept = await p.keep(fiveRecap);
    assert.equal(kept.decision?.seq, original);
    assert.equal(kept.evidence.filter(e => e.type === 'time.proposed').length, 1);
    assert.ok(!kept.evidence.some(e => e.type === 'choice.reopened'));
  });
}

for (const useExplainedOption of [false, true]) {
  test('the coach can hear an explicit change and slower readback after an agreement: ' + useExplainedOption, async t => {
    const p = await call(t);
    await agreeFive(p);
    if (useExplainedOption) {
      const explanation = await p.turn('What would happen if I left it open?');
      assert.match(explanation, /(?:later|undecided|without setting)/i);
    }
    const change = useExplainedOption ? 'Actually, do that, and say it back more slowly.' :
      'Actually, leave tomorrow open and read that back to me more slowly.';
    const reply = await p.turn(change);
    const kept = await p.keep('Tomorrow is open.');
    assert.match(reply, /tomorrow.*open/i);
    const decision = kept.decision;
    assert.ok(decision?.outcome === 'deferred');
    assert.ok(kept.evidence.some(e => e.type === 'preferences.changed' && e.utteranceSeq === decision.utteranceSeq && e.preferences.pace === 'slow'));
    assert.ok(p.events.some(e => e.type === 'speech.send' && e.text === reply && e.pace === 'slow'));
  });
}

test('pace housekeeping leaves the pending Morgan question available to repeat slowly', async t => {
  const p = await call(t);
  await p.play(await offerFour(p));
  await p.turn('Please speak more slowly.');
  const repeated = await p.turn('Could you repeat the question?');
  assert.match(repeated, /(?:four|4)\b.*\?/i);
  const planned = p.events.findLast(e => e.type === 'reply.planned' && e.text === repeated);
  assert.ok(planned?.type === 'reply.planned' && planned.speaker === 'morgan' && planned.pace === 'slow');
  const wireIndex = p.wire.findLastIndex(f => f.token === repeated);
  assert.match(p.wire.slice(0, wireIndex).findLast(f => f.type === 'language')?.voice ?? '', /-0\.8_/);
  assert.equal((await p.keep(noTime)).decision, null);
});

for (const [pause, answer] of [
  ['Give me a moment to think.', 'Okay.'],
  ['Give me a moment to think.', 'I will.'],
  ['Please stop, let me think.', 'Yeah I can.'],
  ['Stop for a moment.', 'I’d like to.'],
] as const) {
  test('a played offer keeps its evidence through extra thinking time and an explicit hold: ' + pause + ' ' + answer, async t => {
    const p = await call(t);
    const offer = await offerFour(p);
    await p.play(offer);
    await p.turn('Please give me extra thinking time.');
    const before = p.frames.length;
    p.say(pause);
    await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === pause));
    await delay(answer === 'Okay.' ? 4200 : 30);
    assert.equal(p.frames.length, before);
    await p.turn(answer);
    const kept = await p.keep(fourRecap);
    verifyAgreement(kept, 'four o’clock', answer, offer);
    assert.ok(!kept.evidence.some(e => e.type === 'caller.fragment' && e.text === answer));
  });
}

test('rewind restores Morgan’s availability question in a fresh attempt with both accommodations', async t => {
  const p = await call(t);
  await agreeFive(p);
  await p.turn('Please speak more slowly and give me extra thinking time.');
  assert.equal(await p.turn('Can we rewind?'), checkpointLine);
  assert.match(await p.turn('Could you repeat the question?'), /check in later.*tomorrow/i);
  const before = p.frames.length;
  p.say('I can');
  await until(() => p.events.some(e => e.type === 'caller.fragment' && e.attemptId === 'A2' && e.text === 'I can'));
  assert.equal(p.frames.length, before);
  assert.match(await p.turn('check in later.'), /(?:when|what time|a time|four).*\?/i);
  const kept = await p.keep(noTime);
  assert.equal(kept.decision, null);
  assert.equal(kept.attemptId, 'A2');
  assert.ok(kept.evidence.every(e => e.attemptId === 'A2'));
  const question = kept.evidence.find(e => e.type === 'question.asked' && e.expects === 'availability');
  assert.ok(question?.type === 'question.asked' && question.speaker === 'morgan' && question.text === checkpointLine);
  assert.ok(kept.evidence.some(e => e.type === 'reply.planned' && e.replyId === question.replyId && e.pace === 'slow'));
  assert.ok(!kept.evidence.some(e => e.type === 'time.proposed' && e.time.includes('five')));
});

test('an unsettled readback answers the learner without scheduling the closing coach', async t => {
  const p = await call(t);
  const readback = await p.turn('What did we decide?');
  assert.match(readback, /haven.t agreed|no.*(?:time|agreement)/i);
  await p.play(readback);
  assert.equal(p.coachQueue.length, 0);
  const pending = await p.turn('Could you repeat the question?');
  assert.match(pending, /check in later.*tomorrow/i);
  assert.equal((await p.keep(noTime)).decision, null);
});

test('a bus time during an interruption never becomes a proposal and uncertainty reaches help', async t => {
  const p = await call(t);
  const offer = await offerFour(p);
  p.interrupt(offer.slice(0, offer.indexOf('four')).trimEnd());
  const restated = await p.turn('My bus comes at five. Wait, what was the question?');
  assert.match(restated, /(?:four|4)\b.*\?/i);
  assert.ok(!p.events.some(e => e.type === 'time.proposed' && e.time.includes('five')));
  let help = await p.turn('I’m still not sure.');
  if (!/example/i.test(help) || !/stop|end|exit/i.test(help)) help += ' ' + await p.turn('I don’t know how to answer.');
  assert.match(help, /example/i);
  assert.match(help, /try again|retry|rewind|start over/i);
  assert.match(help, /stop|end|exit/i);
  const example = await p.turn('Can you give me an example?');
  assert.match(example, /you (?:could|can|might) say|for example|you could (?:ask|offer)|try saying/i);
  const kept = await p.keep(noTime);
  assert.equal(kept.decision, null);
  assert.ok(!kept.evidence.some(e => e.type === 'time.proposed' && e.time.includes('five')));
});

test('a grounded shift question returns to the pending offer; a short answer can settle it', async t => {
  const p = await call(t);
  const offer = await offerFour(p);
  await p.play(offer);
  const answer = await p.turn('What time does tomorrow’s shift start?');
  assert.match(answer, /(?:don.t|do not|haven.t|not|unknown|can.t|unspecified|check the schedule).*(?:start|shift|time|schedule)|(?:start|shift).*(?:unknown|isn.t|not|wasn.t|don.t|haven.t)/i);
  assert.match(answer, /(?:four|4)\b.*\?/i);
  assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
  await p.play(answer);
  const yes = 'Okay.';
  await p.turn(yes);
  const kept = await p.keep(fourRecap);
  const decision = kept.decision;
  assert.ok(decision?.outcome === 'agreed');
  const citedReport = kept.evidence.find(e => e.seq === decision.playbackSeq);
  assert.ok(citedReport?.type === 'playback.reported' && (citedReport.playedText === offer || citedReport.playedText === answer));
  verifyAgreement(kept, 'four o’clock', yes, citedReport.playedText);
});

test('an unrelated bare number at a time question is never an independent time proposal', async t => {
  const p = await call(t);
  await p.play(await offerFour(p));
  await p.turn('Okay.');
  assert.match(await p.turn('Can we change the check-in time?'), /what time|when/i);
  await p.turn('My battery has five minutes left.');
  const kept = await p.keep(noTime);
  assert.equal(kept.decision, null);
  assert.ok(!kept.evidence.some(e => e.type === 'time.proposed' && e.time.includes('five')));
});

test('repeated unrelated remarks reach a bounded choice of help, retry or exit', async t => {
  const p = await call(t);
  await p.play(await offerFour(p));
  const first = await p.turn('The buses are all delayed today.');
  // The scripted arm restates Morgan’s question first. The student-led coach answers words the scene cannot place.
  assert.match(first, testArm ? /example/i : /(?:four|check.in).*\?/i);
  let help = await p.turn('I left my notebook on the train.');
  if (!/example/i.test(help)) help = await p.turn('My umbrella is somewhere on the bus.');
  assert.match(help, /example/i);
  assert.match(help, /try again|retry|rewind|start over/i);
  assert.match(help, /stop|end|exit/i);
  assert.match(await p.turn('Example, please.'), /you (?:could|can) say/i);
  assert.equal((await p.keep(noTime)).decision, null);
});

test('acknowledging the coach’s help returns to Morgan before a short assent can agree to four', async t => {
  const p = await call(t);
  await p.play(await offerFour(p));
  await p.turn('My train is running late.');
  const help = await p.turn('I left my bag on the train.');
  assert.match(help, /example.*try again.*stop/i);
  assert.ok(p.events.some(e => e.type === 'question.asked' && e.speaker === 'coach' && e.expects === 'help'));
  await p.play(help);
  const returned = await p.turn('Okay.');
  assert.match(returned, /four.*\?/i);
  assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
  await p.play(returned);
  await p.turn('Sounds good.');
  const kept = await p.keep(fourRecap);
  assert.ok(kept.decision?.outcome === 'agreed');
  assert.ok(kept.evidence.some(e => e.type === 'caller.utterance' && e.text === 'Sounds good.' && e.seq === kept.decision?.utteranceSeq));
});

for (const recover of [false, true]) {
  test('a late duplicate of a fully played offer cannot settle identical replay audio; recover: ' + recover, async t => {
    const p = await call(t);
    const original = await offerFour(p);
    await p.play(original);
    await p.turn('Okay.');
    assert.equal(await p.turn('Rewind.'), checkpointLine);
    assert.equal(await offerFour(p), original);
    await p.play(original); // The old complete A1 report is delivered again while the identical A2 offer is pending.
    const duplicate = p.events.findLast(e => e.type === 'playback.reported');
    assert.ok(duplicate?.type === 'playback.reported' && duplicate.attemptId === null && duplicate.replyId === null);
    const prompt = await p.turn('Okay.');
    assert.ok(!p.events.some(e => e.type === 'decision.recorded' && e.attemptId === 'A2'));
    if (!recover) {
      const kept = await p.keep(noTime);
      assert.equal(kept.decision, null);
      assert.equal(kept.attemptId, 'A2');
      return;
    }
    assert.match(prompt, /\?|tell me|let me know|suggest a time/i);
    assert.notEqual(prompt, original);
    if (/four|\b4\b/i.test(prompt)) {
      await p.play(prompt);
      assert.ok(!p.events.some(e => e.type === 'decision.recorded' && e.attemptId === 'A2'));
      const freshAssent = 'That works for me.';
      await p.turn(freshAssent);
      verifyAgreement(await p.keep(fourRecap), 'four o’clock', freshAssent, prompt);
    } else {
      const own = 'I can call at five.';
      const acceptance = await p.turn(own);
      assert.match(acceptance, /five/i);
      await p.play(acceptance);
      verifyAgreement(await p.keep(fiveRecap), 'five o’clock', own, acceptance);
    }
  });
}

for (const [words, time] of [
  ['Let me call you at noon.', 'noon'],
  ['How about half past six?', '6:30'],
]) {
  test('a natural alternative needs playback of its own time: ' + words, async t => {
    const p = await call(t);
    await p.play(await offerFour(p));
    const reply = await p.turn(words);
    assert.ok(reply.includes(time));
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'));
    await p.play(reply);
    verifyAgreement(await p.keep('You agreed to check in at ' + time + '.'), time, words, reply);
  });
}

for (const words of [
  'I’d prefer six seats on the bus.',
  'I’ll call my sister at noon.',
  'Mhm, okay, but who covers my shift?',
  'Can we play it by ear about lunch?',
  'I’d like to call at quarter past four thirty.',
]) {
  test('an incidental preference or ambiguous time leaves Morgan’s offer unsettled: ' + words, async t => {
    const p = await call(t);
    await p.play(await offerFour(p));
    const reply = await p.turn(words);
    assert.doesNotMatch(reply, /we agreed|yes, .* works|left tomorrow open/i);
    const kept = await p.keep(noTime);
    assert.equal(kept.decision, null);
    assert.ok(!kept.evidence.some(e => e.type === 'time.proposed' && e.by === 'caller'));
  });
}

test('an example or someone else’s fever does not report the caller absent', async t => {
  const h = await harness(t);
  const { runId, end } = await h.invite();
  const p = await h.connect(runId);
  await until(() => p.frames.some(f => f.token === greeting));
  p.say('Start.');
  await until(() => p.frames.some(f => f.token?.includes('your shift supervisor')));
  for (const words of ['My roommate woke up with a fever.', 'Do I need to mention I have a migraine?', 'I can’t make it to dinner.', 'I’m sick of waiting.']) {
    p.say(words);
    await until(() => h.events.some(e => e.type === 'caller.utterance' && e.text === words));
    assert.ok(!h.events.some(e => e.type === 'checkpoint.saved' || e.type === 'decision.recorded'));
  }
  p.say('I’m calling to let you know I woke up with a fever.');
  await until(() => p.frames.some(f => f.token === checkpointLine));
  assert.equal(h.events.filter(e => e.type === 'checkpoint.saved').length, 1);
  p.say('Please end the call.');
  await until(() => h.events.some(e => e.type === 'session.ended'));
  assert.equal((await h.ended(end)).status, 200);
  assert.deepEqual(h.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['stop']);
});

// Sign-off review of 7b8313d: blockers 1, 2 and 4.

for (const [words, recap] of [
  ['What time does tomorrow’s shift start? Actually, leave tomorrow open.', 'Tomorrow is open.'],
  ['Actually, leave tomorrow open. What time does tomorrow’s shift start?', 'Tomorrow is open.'],
  ['When does my shift start tomorrow, actually leave tomorrow open', 'Tomorrow is open.'],
  ['What time does tomorrow’s shift begin? Actually, can we make it six instead?', 'You agreed to check in at six o’clock.'],
] as const) {
  test('a grounded side answer in the same turn still applies the learner’s final choice: ' + words, async t => {
    const p = await call(t);
    const original = await agreeFive(p);
    const reply = await p.turn(words);
    assert.match(reply, /don.t have the shift start time/i);
    if (recap.includes('six')) {
      assert.match(reply, /six/);
      assert.ok(!p.events.some(e => e.type === 'decision.recorded' && e.seq > original));
      await p.play(reply);
    } else assert.match(reply, /tomorrow.*open/i);
    const kept = await p.keep(recap);
    assert.ok(kept.decision && kept.decision.seq > original);
    if (kept.decision.outcome === 'agreed') verifyAgreement(kept, 'six o’clock', words, reply);
  });
}

for (const route of ['grounded answer', 'model answer', 'coach help'] as const) {
  test('a bare okay needs the resumed offer to be heard again after a detour: ' + route, async t => {
    const p = await call(t);
    const offer = await offerFour(p);
    await p.play(offer);
    let resumed: string;
    if (route === 'grounded answer') {
      resumed = await p.turn('What time does tomorrow’s shift start?');
      assert.match(resumed, /^I don’t have the shift start time here\. .*four.*\?$/);
      // Cut in after the answer and before Morgan’s question resumes.
      p.interrupt('I don’t have the shift start time here.');
    } else {
      if (route === 'model answer') {
        const answer = await p.turn('Who’s covering my shift today?');
        const since = p.frames.length;
        await p.play(answer);
        resumed = await p.nextText(since);
      } else {
        await p.turn('My train is running late.');
        const help = await p.turn('I left my bag on the train.');
        assert.match(help, /example.*try again.*stop/i);
        await p.play(help);
        resumed = await p.turn('Okay.');
      }
      assert.match(resumed, /four.*\?/i);
      assert.notEqual(resumed, offer);
      p.interrupt(resumed.slice(0, resumed.search(/\bfour\b/)).trimEnd());
    }
    await until(() => p.events.some(e => e.type === 'playback.reported' && e.status === 'interrupted'));
    const again = await p.turn('Okay.');
    assert.ok(!p.events.some(e => e.type === 'decision.recorded'), 'Playback from before the detour cannot settle four');
    assert.match(again, /four.*\?/i);
    assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1, 'The pending offer is preserved');
    await p.play(again);
    const yes = 'Okay.';
    await p.turn(yes);
    const kept = await p.keep(fourRecap);
    verifyAgreement(kept, 'four o’clock', yes, again);
  });
}

test('an interrupted resumed offer with no further playback stays unconfirmed at keep', async t => {
  const p = await call(t);
  await p.play(await offerFour(p));
  await p.turn('What time does tomorrow’s shift start?');
  p.interrupt('I don’t have the shift start time here.');
  await until(() => p.events.some(e => e.type === 'playback.reported' && e.status === 'interrupted'));
  await p.turn('Okay.');
  assert.equal((await p.keep(noTime)).decision, null);
});

for (const [ending, detour] of [
  ['deferred', 'What is your role?'],
  ['agreed', 'What is your role?'],
  ['deferred', 'What’s the difference between pause and stop?'],
] as const) {
  test(`a detour after an interrupted acknowledgment still invites the learner to finish: ${ending}, ${detour}`, async t => {
    const p = await call(t);
    let acknowledgment: string;
    if (ending === 'deferred') acknowledgment = await p.turn('Leave tomorrow open.');
    else {
      await p.play(await offerFour(p));
      acknowledgment = await p.turn('Okay.');
    }
    assert.ok(p.events.some(e => e.type === 'decision.recorded' && e.outcome === ending));
    p.interrupt(acknowledgment.split(' ')[0]);
    await until(() => p.events.some(e => e.type === 'playback.reported' && e.status === 'interrupted'));
    const answer = await p.turn(detour);
    assert.match(answer, detour.includes('role') ? /supervisor/ : /stop ends the practice call/);
    assert.equal(p.coachQueue.length, 0);
    await p.play(answer);
    await until(() => p.coachQueue.length === 1);
    await p.askCoach();
    const kept = await p.keep(ending === 'deferred' ? 'Tomorrow is open.' : fourRecap);
    assert.equal(kept.decision?.outcome, ending);
  });
}

// PR #6 re-review, blocker 1: an acknowledgment after an interrupted side answer.

const supervisor = 'I am your shift supervisor.';
const controlsStart = 'Coach here. Saying “give me a moment” pauses so you can think.';
const detours = ['What is your role?', 'What’s the difference between pause and stop?'] as const;

/** Morgan streams her side answer. The second sentence waits until the test releases it. */
function streamed(t: TestContext) {
  const gate = Promise.withResolvers<void>();
  t.after(() => gate.resolve());
  const respond: Respond = async function* (turn, signal) {
    if (!turn.callerText.includes('role')) return yield* scripted(turn, signal);
    yield { ...turn.ref, text: supervisor + ' ', last: false };
    await gate.promise;
    yield { ...turn.ref, text: 'I handle the roster.', last: true };
  };
  return { respond, release: () => gate.resolve() };
}

function offerHeard(p: Call) {
  const heard = p.events.find(e => e.type === 'question.heard');
  assert.ok(heard?.type === 'question.heard');
  return heard;
}

/** The agreement cites playback of Morgan’s resumed offer, heard after the intervening reply, never the original offer. */
function citesResumedOffer(t: TestContext, kept: KeptEnding, resumed: string, original: { replyId: string; playbackSeq: number }, detourSeq: number) {
  const decision = kept.decision;
  assert.ok(decision?.outcome === 'agreed');
  const cited = kept.evidence.find(e => e.seq === decision.playbackSeq);
  const asked = kept.evidence.find(e => e.type === 'question.asked' && e.expects === 'offer' && e.seq > detourSeq);
  assert.ok(cited?.type === 'playback.reported' && asked?.type === 'question.asked');
  assert.equal(cited.replyId, asked.replyId);
  assert.equal(cited.playedText, resumed);
  assert.ok(cited.seq > detourSeq && decision.utteranceSeq > cited.seq);
  assert.notEqual(cited.replyId, original.replyId);
  assert.notEqual(decision.playbackSeq, original.playbackSeq);
  t.diagnostic(`decision.recorded #${decision.seq} cites playback.reported #${cited.seq} of resumed offer ${cited.replyId} ` +
    `(“${cited.playedText}”); original offer ${original.replyId} was heard at #${original.playbackSeq}; intervening reply playback #${detourSeq}`);
}

for (const detour of detours) {
  for (const resumed of ['unplayed', 'cut before four', 'played through four'] as const) {
    test(`PR #6 re-review: okay after an interrupted side answer needs the resumed offer heard: ${detour} ${resumed}`, async t => {
      const p = await call(t, streamed(t).respond);
      const offer = await offerFour(p);
      await p.play(offer);
      const original = offerHeard(p);
      const since = p.frames.length;
      p.say(detour);
      const cut = detour.includes('role') ? supervisor : controlsStart;
      await until(() => p.frames.slice(since).some(f => f.token?.startsWith(cut)));
      // Cut in while the side answer is still in progress, before any offer is spoken again.
      p.interrupt(cut);
      await until(() => p.events.some(e => e.type === 'playback.reported' && e.status === 'interrupted'));
      const interruption = p.events.find(e => e.type === 'playback.reported' && e.status === 'interrupted');
      assert.ok(interruption?.type === 'playback.reported' && interruption.playedText === cut && interruption.replyId !== original.replyId);
      const again = await p.turn('Okay.');
      assert.ok(!p.events.some(e => e.type === 'decision.recorded'), 'Playback from before the side question cannot settle four');
      assert.match(again, /four.*\?/i);
      assert.notEqual(again, offer);
      assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1, 'The pending offer is preserved');
      if (resumed === 'cut before four') {
        p.interrupt(again.slice(0, again.search(/\bfour\b/)).trimEnd());
        await until(() => p.events.filter(e => e.type === 'playback.reported' && e.status === 'interrupted').length === 2);
        assert.match(await p.turn('Okay.'), /four.*\?/i);
        assert.ok(!p.events.some(e => e.type === 'decision.recorded'), 'The resumed offer was not heard through the time');
      }
      if (resumed !== 'played through four') {
        const kept = await p.keep(noTime);
        assert.equal(kept.decision, null);
        assert.equal(kept.evidence.filter(e => e.type === 'time.proposed').length, 1);
        return;
      }
      await p.play(again);
      const yes = 'Okay.';
      await p.turn(yes);
      const kept = await p.keep(fourRecap);
      verifyAgreement(kept, 'four o’clock', yes, again);
      citesResumedOffer(t, kept, again, original, interruption.seq);
    });
  }

  test('PR #6 re-review: okay after hearing the restated offer still agrees to four: ' + detour, async t => {
    const stream = streamed(t);
    stream.release();
    const p = await call(t, stream.respond);
    const offer = await offerFour(p);
    await p.play(offer);
    const original = offerHeard(p);
    const answer = await p.turn(detour);
    const since = p.frames.length;
    await p.play(answer);
    const detourPlayback = p.events.findLast(e => e.type === 'playback.reported');
    assert.ok(detourPlayback?.type === 'playback.reported' && detourPlayback.status === 'complete');
    const resumed = await p.nextText(since);
    assert.match(resumed, /four.*\?/i);
    assert.notEqual(resumed, offer);
    await p.play(resumed);
    const yes = 'Okay.';
    await p.turn(yes);
    const kept = await p.keep(fourRecap);
    verifyAgreement(kept, 'four o’clock', yes, resumed);
    citesResumedOffer(t, kept, resumed, original, detourPlayback.seq);
  });
}

// PR #6 re-review, blocker 2: a coordinated request after a grounded side question.

for (const words of ['What time does my shift start, and can we leave tomorrow open?',
  'What time does my shift start and can we leave tomorrow open?']) {
  test('PR #6 re-review: a side question keeps the coordinated change of mind after five: ' + words, async t => {
    const p = await call(t);
    const original = await agreeFive(p);
    const reply = await p.turn(words);
    assert.match(reply, /^I don’t have the shift start time here\. .*tomorrow.*open/i);
    const kept = await p.keep('Tomorrow is open.');
    const utterance = kept.evidence.find(e => e.type === 'caller.utterance' && e.text === words);
    assert.ok(kept.decision?.outcome === 'deferred' && kept.decision.seq > original);
    assert.equal(kept.decision.utteranceSeq, utterance?.seq);
  });
}

test('PR #6 re-review: a side question about the shift’s start and end keeps five', async t => {
  const p = await call(t);
  const original = await agreeFive(p);
  assert.match(await p.turn('What time does my shift start and end?'), /don.t have the shift start time/i);
  const kept = await p.keep(fiveRecap);
  assert.equal(kept.decision?.seq, original);
});

// PR #7 review: a bare okay after Morgan reads back the choice or explains an option.

for (const [question, answer, cut] of [
  ['What did we decide?', /^We haven’t agreed on a check-in time\.$/, 'We haven’t agreed'],
  ['What does leaving tomorrow open mean?', /^Leaving tomorrow open would mean deciding about the shift later/, 'Leaving tomorrow open would mean'],
] as const) {
  for (const playback of ['completed', 'interrupted'] as const) {
    for (const ending of ['keep', 'fresh offer heard'] as const) {
      test(`PR #7 review: okay after Morgan answers “${question}” confirms only a fresh offer heard: ${playback}, ${ending}`, async t => {
        const p = await call(t);
        const offer = await offerFour(p);
        await p.play(offer);
        const original = offerHeard(p);
        const reply = await p.turn(question);
        assert.match(reply, answer);
        if (playback === 'completed') await p.play(reply);
        else {
          p.interrupt(cut);
          await until(() => p.events.some(e => e.type === 'playback.reported' && e.status === 'interrupted'));
        }
        const heardReply = p.events.findLast(e => e.type === 'playback.reported');
        assert.ok(heardReply?.type === 'playback.reported' && heardReply.status === (playback === 'completed' ? 'complete' : 'interrupted'));
        const again = await p.turn('Okay.');
        assert.ok(!p.events.some(e => e.type === 'decision.recorded'), 'The okay answered Morgan’s reply, not her earlier offer');
        assert.match(again, /four.*\?/i);
        assert.notEqual(again, offer);
        assert.equal(p.events.filter(e => e.type === 'time.proposed').length, 1, 'The pending offer is preserved');
        if (ending === 'keep') {
          const kept = await p.keep(noTime);
          assert.equal(kept.decision, null);
          assert.ok(!kept.evidence.some(e => e.type === 'decision.recorded'), 'Neither four nor an open tomorrow was decided');
          return;
        }
        await p.play(again);
        const yes = 'Okay.';
        await p.turn(yes);
        const kept = await p.keep(fourRecap);
        assert.equal(kept.evidence.filter(e => e.type === 'decision.recorded').length, 1);
        verifyAgreement(kept, 'four o’clock', yes, again);
        citesResumedOffer(t, kept, again, original, heardReply.seq);
      });
    }
  }
}
