import assert from 'node:assert/strict';
import test, { describe, it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { checkpointLine, greeting, holdRequested, normalize, offer, pauseRequested, stopRequested } from '../src/session/script.ts';
import type { Respond } from '../src/voice/relay.ts';
import { harness, testArm, until } from './fixtures/relay.ts';
import { candidate, librarian, morganVoice, roleplay } from './fixtures/student-led.ts';

/**
 * A pause that gives a reason uses the existing pause: queued speech is cancelled, nothing follows while the learner is
 * away, and “go on” resumes the same conversation. This affects both coaches: the shared tests run on the arm that
 * REHEARSE_TEST_ARM selects, and the librarian role-play always runs on the student-led coach.
 */
// The first is the comparison’s own wording, without “I”. The last two come from the review of d6677d1, where “am” and
// “two” inside the reason were read as answers.
const pauses = ['Hold on. Need to find my card.', 'Hold on, I need to find my card.', 'Wait, someone’s at the door.',
  'Hold on, I am looking for my card.', 'Hold on, I need to find my two library cards.'];
const silence = 4000;
const arm = testArm ? 'student-led' : 'scripted';

/** Morgan’s reply to the scene question streams its second half only after the gate opens. */
async function call(t: TestContext, gate: Promise<void>) {
  const respond: Respond = async function* (turn) {
    if (turn.callerText === 'Are you covering the shift?') {
      yield { ...turn.ref, text: 'I’m on duty today. ', last: false };
      await gate;
      yield { ...turn.ref, text: 'Someone else covers tomorrow.', last: true };
    } else yield { ...turn.ref, text: 'Okay.', last: true };
  };
  const h = await harness(t, respond, 35);
  const { runId } = await h.invite();
  const client = await h.connect(runId);
  async function reply(words: string) {
    const since = client.frames.length;
    client.say(words);
    await until(() => client.frames.slice(since).some(f => f.type === 'text' && f.last));
    const texts = client.frames.slice(since).filter(f => f.type === 'text');
    return texts.slice(0, texts.findIndex(f => f.last) + 1).map(f => f.token).join('');
  }
  await until(() => client.frames.some(f => f.type === 'text' && f.last));
  return { ...h, ...client, reply };
}

test('a pause names something away from the call; a question, a correction or scene words do not', () => {
  for (const words of [...pauses, 'Someone’s at the door, hold on.', 'Hang on, my phone is ringing.', 'One sec, I need to grab a pen.',
    'Wait a moment, let me check my schedule.', 'Hold on, I’m looking for my card.', 'Sorry, wait, there’s someone at the door.',
    'I need to find my card, one sec.', 'Hold on, I need to think.', 'Wait, I can’t find my card.', 'Hold on.', 'Give me a moment.',
    'Hold on, I’m looking for my card.', 'Hold on, I need to find my card, it’s in my bag.', 'Hold on, I need to find my card, the two blue ones.',
    'Hold on, I need to check my calendar for tomorrow.', 'Hold on, I need to open the door.', 'One sec, gotta find my card.',
    'Hold on, I need to find my card, no wait, it’s in my bag.', 'Hold on, I need to check my bag to see if my card is there.',
    'Hold on, I need to find my card, maybe it’s in my bag.', 'Hold on, I need to find my card, I might have two cards.',
    'Hold on, I need to find my card, maybe I left it at home.'])
    assert.ok(pauseRequested(normalize(words)), words);
  for (const words of ['I had to wait for the bus.', 'Wait, I need to check in at five.', 'Hold on, can I change that to five?',
    'Wait, what do you mean?', 'Wait, I’m sick today.', 'Hold on, I need to get to school by five.', 'I need to find my card.',
    'Wait, I want to change it.', 'Wait, I need to check: can I do five?', 'Can you wait for me?',
    'Wait, I need to check my schedule. Actually, yes, four works.', 'Wait, I need to check my schedule, four works.',
    'Hold on. Need to find my card. Okay, four is fine.', 'Wait, I need to check my schedule four works.',
    'Hold on, I need to find my card, yes, four is fine.', 'Hold on, I need to check my schedule, okay.',
    'Wait, I need to check my schedule, actually I can call at four.', 'Wait, I need to check my schedule, actually I can call at five.',
    'Wait, I need to check my schedule, I can do four.', 'Hold on, I need to check, leave it open.',
    'Wait, I need to check my schedule, actually no.', 'Wait, I need to check my schedule. Actually no.', 'Wait, I need to check my schedule, no.',
    'Wait, I need to check my schedule, not sure.', 'Wait, I need to check my schedule, actually I might be able to call at four.',
    'Wait, I need to check my schedule, maybe I can call at four.'])
    assert.ok(!pauseRequested(normalize(words)), words);
  // The stop rules keep their own, unchanged hold check.
  for (const words of pauses) assert.ok(!holdRequested(normalize(words)) && !stopRequested(normalize(words), '', false), words);
});

describe(`a pause with a reason holds the floor (${arm} arm)`, { concurrency: true }, () => {
  for (const words of pauses) {
    for (const stage of ['opening', 'Morgan’s scene'] as const) {
      it(`${stage}: “${words}”`, async t => {
        const gate = Promise.withResolvers<void>();
        const p = await call(t, gate.promise);
        let queued = 'R1';
        if (stage === 'Morgan’s scene') {
          assert.equal(await p.reply('I’m sick and can’t come in today.'), checkpointLine);
          p.played(checkpointLine);
          p.say('Are you covering the shift?');
          await until(() => p.frames.some(f => f.token === 'I’m on duty today. '));
          const started = p.events.findLast(e => e.type === 'reply.started');
          assert.ok(started?.type === 'reply.started');
          queued = started.replyId;
        }
        const attempt = p.events.findLast(e => 'attemptId' in e)?.attemptId;
        const before = p.frames.length;
        const started = p.events.filter(e => e.type === 'reply.started').length;
        p.say(words);
        await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === words));
        // The queued speech is cancelled. A streaming reply’s later words are dropped, not sent.
        await until(() => p.events.some(e => e.type === 'speech.cancel' && e.replyId === queued));
        gate.resolve();
        await delay(silence);
        assert.equal(p.frames.length, before, 'nothing is spoken while the learner is away');
        assert.equal(p.events.filter(e => e.type === 'reply.started').length, started);
        if (stage === 'Morgan’s scene') assert.ok(p.events.some(e => e.type === 'speech.dropped' && e.replyId === queued));
        assert.ok(!p.frames.some(f => f.token === 'Someone else covers tomorrow.'));

        // “Go on” returns to the same question in the same attempt, and the conversation carries on from there.
        const resumed = await p.reply('Go on.');
        assert.equal(resumed, stage === 'opening' ? greeting : checkpointLine);
        p.played(resumed);
        if (stage === 'opening') assert.equal(await p.reply('I’m sick and can’t come in today.'), checkpointLine);
        else assert.equal(await p.reply('What time should I call?'), offer.text);
        assert.ok(!p.events.some(e => e.type === 'attempt.replayed'));
        assert.equal(p.events.findLast(e => 'attemptId' in e)?.attemptId, attempt);
        assert.ok(!p.frames.some(f => f.type === 'end'));
      });
    }
  }

  for (const words of pauses) {
    it(`student-led role-play with the librarian: “${words}”`, async t => {
      const p = await candidate(t, [...librarian, '[role: librarian] Sure, for how long?', '[role: librarian] Thanks. Friday is fine.']);
      await roleplay(p);
      // The librarian’s line is sent but not yet played, so it is still queued when the learner steps away.
      const line = await p.reply('Can I keep my book longer?');
      assert.equal(line, 'Sure, for how long?');
      const queued = p.lastPlanned().replyId;
      const before = p.frames.length;
      const asked = p.turns.length;
      p.say(words);
      await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === words));
      await until(() => p.events.some(e => e.type === 'speech.cancel' && e.replyId === queued));
      await delay(silence);
      assert.equal(p.frames.length, before, 'nothing is spoken while the learner is away');
      assert.equal(p.turns.length, asked, 'the coach model is not asked');
      const resumed = await p.reply('Go on.');
      assert.equal(resumed, line);
      assert.match(p.voice() ?? '', morganVoice);
      assert.deepEqual([p.lastPlanned().speaker, p.lastPlanned().role, p.lastPlanned().attemptId], ['role', 'the librarian', 'A1']);
      p.played(resumed);
      assert.equal(await p.reply('Until Friday, please.'), 'Thanks. Friday is fine.');
      assert.equal(p.lastPlanned().role, 'the librarian');
      assert.ok(!p.events.some(e => e.type === 'reply.planned' && e.speaker === 'morgan'));
    });
  }
});

describe(`ordinary turns that mention waiting stay dialogue (${arm} arm)`, { concurrency: true }, () => {
  it('opening: “I had to wait for the bus.” gets a reply', async t => {
    const p = await call(t, Promise.resolve());
    const reply = await p.reply('I had to wait for the bus.');
    assert.ok(reply.length > 0);
    assert.notEqual(reply, greeting);
  });

  for (const words of ['I had to wait for the bus.', 'Wait, I need to check in at five.']) {
    it(`Morgan’s scene: “${words}” gets a reply`, async t => {
      const p = await call(t, Promise.resolve());
      assert.equal(await p.reply('I’m sick and can’t come in today.'), checkpointLine);
      p.played(checkpointLine);
      assert.ok((await p.reply(words)).length > 0);
    });
  }

  // Reviews of 4168ea8 and 33608fd: the learner who comes back with an answer in the same turn is not put on hold,
  // whether a comma or a period follows “schedule”.
  async function heardFour(t: TestContext) {
    const p = await call(t, Promise.resolve());
    assert.equal(await p.reply('I’m sick and can’t come in today.'), checkpointLine);
    p.played(checkpointLine);
    assert.equal(await p.reply('What time should I call?'), offer.text);
    p.played(offer.text);
    await until(() => p.events.some(e => e.type === 'question.heard'));
    const decisions = () => p.events.flatMap(e => e.type === 'decision.recorded' ? [e] : []);
    const said = (words: string) => p.events.find(e => e.type === 'caller.utterance' && e.text === words);
    return { ...p, decisions, said };
  }

  for (const words of ['Wait, I need to check my schedule. Actually, yes, four works.',
    'Wait, I need to check my schedule, actually I can call at four.', 'Wait, I need to check my schedule. Actually I can call at four.']) {
    it(`Morgan’s scene: “${words}” agrees to the heard four`, async t => {
      const p = await heardFour(t);
      assert.ok((await p.reply(words)).length > 0, 'the scene answers');
      const heard = p.events.find(e => e.type === 'question.heard');
      const said = p.said(words);
      assert.ok(heard?.type === 'question.heard' && said?.type === 'caller.utterance');
      assert.deepEqual(p.decisions().map(d => [d.outcome, d.outcome === 'agreed' && d.time, d.outcome === 'agreed' && d.playbackSeq, d.utteranceSeq]),
        [['agreed', offer.time, heard.playbackSeq, said.seq]]);
    });
  }

  // Reviews of 94c0ebe and f87516f: a negative or tentative reply after the reason is an answer too. The scene asks for
  // clarification once, and no time or agreement is inferred, with either punctuation.
  for (const [answer, Answer] of [['actually no.', 'Actually no.'], ['actually I might be able to call at four.', 'Actually I might be able to call at four.']]) {
    it(`Morgan’s scene: “…, ${answer}” and “…. ${Answer}” get the same single clarification and no decision`, async t => {
      const replies: string[] = [];
      for (const words of [`Wait, I need to check my schedule, ${answer}`, `Wait, I need to check my schedule. ${Answer}`]) {
        const p = await heardFour(t);
        const started = p.events.filter(e => e.type === 'reply.planned').length;
        const reply = await p.reply(words);
        assert.ok(reply.length > 0, `the scene answers “${words}”`);
        await delay(300);
        assert.equal(p.events.filter(e => e.type === 'reply.planned').length, started + 1, `one reply to “${words}”`);
        assert.deepEqual(p.decisions(), [], `no decision for “${words}”`);
        assert.ok(!p.events.some(e => e.type === 'time.proposed' && e.by === 'caller'), `no time inferred from “${words}”`);
        replies.push(reply);
      }
      assert.equal(replies[0], replies[1]);
    });
  }

  // Review of 9348403: doubt about the errand is part of the reason. The learner keeps the floor in silence, and “Go on”
  // brings back the offer they had heard, still open to an answer.
  for (const words of ['Hold on, I need to check my bag to see if my card is there.', 'Hold on, I need to find my card, maybe it’s in my bag.']) {
    it(`Morgan’s scene, offer heard: “${words}” pauses, then “Go on” resumes`, async t => {
      const p = await heardFour(t);
      const before = p.frames.length;
      const started = p.events.filter(e => e.type === 'reply.planned').length;
      p.say(words);
      await until(() => p.events.some(e => e.type === 'caller.utterance' && e.text === words));
      await delay(silence);
      assert.equal(p.frames.length, before, 'nothing is spoken while the learner is away');
      assert.equal(p.events.filter(e => e.type === 'reply.planned').length, started);
      assert.deepEqual(p.decisions(), []);
      const resumed = await p.reply('Go on.');
      assert.equal(resumed, offer.text);
      p.played(resumed);
      assert.ok((await p.reply('Four works.')).length > 0);
      await until(() => p.decisions().length > 0);
      assert.deepEqual(p.decisions().map(d => [d.outcome, d.outcome === 'agreed' && d.time]), [['agreed', offer.time]]);
    });
  }

  for (const words of ['Wait, I need to check my schedule, actually I can call at five.', 'Wait, I need to check my schedule. Actually I can call at five.']) {
    it(`Morgan’s scene: “${words}” proposes five, agreed only once Morgan’s acceptance plays`, async t => {
      const p = await heardFour(t);
      const acceptance = await p.reply(words);
      assert.match(acceptance, /five/i);
      const proposal = p.events.findLast(e => e.type === 'time.proposed');
      const said = p.said(words);
      assert.ok(proposal?.type === 'time.proposed' && proposal.by === 'caller' && said?.type === 'caller.utterance');
      assert.deepEqual([proposal.time, proposal.utteranceSeq], ['five o’clock', said.seq]);
      assert.deepEqual(p.decisions(), [], 'nothing is agreed before the acceptance plays');
      const reply = p.events.findLast(e => e.type === 'reply.planned');
      assert.ok(reply?.type === 'reply.planned' && reply.accepts?.proposalSeq === proposal.seq);
      p.played(acceptance);
      await until(() => p.decisions().length > 0);
      const playback = p.events.find(e => e.type === 'playback.reported' && e.replyId === reply.replyId);
      assert.ok(playback?.type === 'playback.reported');
      assert.deepEqual(p.decisions().map(d => [d.outcome, d.outcome === 'agreed' && d.time, d.outcome === 'agreed' && d.proposalSeq, d.outcome === 'agreed' && d.playbackSeq]),
        [['agreed', 'five o’clock', proposal.seq, playback.seq]]);
    });
  }

  it('student-led role-play: “I had to wait for the bus.” goes to the librarian', async t => {
    const p = await candidate(t, [...librarian, '[role: librarian] Oh no. Was it late?']);
    await roleplay(p);
    assert.equal(await p.reply('I had to wait for the bus.'), 'Oh no. Was it late?');
    assert.equal(p.lastPlanned().role, 'the librarian');
  });
});
