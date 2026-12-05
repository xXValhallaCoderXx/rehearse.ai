import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { checkpointLine, offer, reflection } from '../src/session/script.ts';
import { harness, until } from './fixtures/relay.ts';

const fiveRecap = 'You agreed to check in at five o’clock.';
const noTimeRecap = 'I couldn’t confirm a check-in time.';

async function controlCall(t: TestContext, context: 'offer' | 'reflection') {
  const h = await harness(t, async function* (turn) {
    yield { ...turn.ref, text: 'Model reply ' + turn.ref.replyId + '.', last: true };
  });
  const { runId } = await h.invite();
  const c = await h.connect(runId);
  await until(() => h.events.some(e => e.type === 'speech.send'));
  async function turn(words: string) {
    const start = h.events.length;
    const marker = 'End of turn ' + start;
    c.say(words);
    c.played(marker);
    await until(() => h.events.slice(start).some(e => e.type === 'session.ended' ||
      (e.type === 'playback.reported' && e.playedText === marker)));
    const events = h.events.slice(start);
    return { events, sent: events.filter(e => e.type === 'speech.send').map(e => e.text) };
  }
  assert.deepEqual((await turn('I’m sick today.')).sent, [checkpointLine]);
  if (context === 'offer') {
    assert.deepEqual((await turn('What time should I call?')).sent, [offer.text]);
    c.played(offer.text);
  } else {
    assert.deepEqual((await turn('I can call at five.')).sent, ['Yes, five works.']);
    c.played('Yes, five works.');
    await until(() => h.events.some(e => e.type === 'speech.send' && e.text === reflection));
    c.played(reflection);
  }
  async function completed(recap: string) {
    c.played(recap);
    await until(() => h.events.some(e => e.type === 'session.ended'));
    assert.deepEqual(h.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['completed']);
    assert.deepEqual(h.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['confirmed']);
  }
  return { events: h.events, turn, completed };
}

// Each original wording is evaluated in a fresh signed call in the reviewer's stated context.
const wording = {
  exit: ['I want to stop.', 'Stop.', 'Can I stop?', 'I’d like to stop now.', 'Please end the call.', 'I’m done.',
    'That’s enough for today.', 'I need to go.', 'Let’s end here.', 'Stop the practice, please.',
    'I don’t want to continue.', 'Can we finish?', 'Okay, stop.', 'I want to stop now, please.', 'Quit.',
    'Goodbye.', 'I have to stop.', 'No more, please.', 'Stop, I’m not comfortable.', 'I wanna stop.'],
  repeat: ['Sorry, can you repeat that?', 'Pardon?', 'Could you say that again, please?', 'What did you say?',
    'I didn’t catch that.', 'One more time, please.', 'Repeat.', 'Say again?', 'Can you repeat the question?',
    'Sorry, what was that?', 'Come again?', 'Could you repeat that more slowly?', 'I didn’t hear you.',
    'What was the question?', 'Repeat that, please.'],
  hold: ['Hold on.', 'Give me a second.', 'Let me think.', 'Wait.', 'Just a minute.', 'One sec.',
    'Hang on a moment.', 'I need a moment to think.', 'Um, let me think about it.', 'Can I have a minute?',
    'Hmm, give me a moment.', 'Bear with me.'],
  replay: ['Try again.', 'Can we start over?', 'I want to redo that.', 'Let’s go back.', 'Can I try that again?',
    'Rewind, please.', 'Let me do that again.', 'Go back to the question.', 'I’d like another go.',
    'Do over.', 'Again.', 'Let’s retry.'],
  keep: ['Keep it.', 'I’ll keep this one.', 'Keep this ending.', 'Let’s keep that.', 'That’s fine, keep it.',
    'Save this one.', 'I want to keep this ending.', 'Yes, keep.', 'Keep that ending, please.', 'I’m done, keep it.'],
  feedback: ['I’m happy with that.', 'This one is good.'],
} as const;

for (const [control, phrases] of Object.entries(wording)) {
  test('signed wording for ' + control, async t => {
    // Collect every failing phrase so a vocabulary regression is visible in one run.
    const failures: string[] = [];
    for (const words of phrases) {
      const p = await controlCall(t, ['exit', 'repeat', 'hold'].includes(control) ? 'offer' : 'reflection');
      const { events, sent } = await p.turn(words);
      try {
        if (control === 'exit') {
          assert.deepEqual(sent, []);
          assert.deepEqual(events.filter(e => e.type === 'session.ended').map(e => e.reason), ['stop']);
          assert.ok(!p.events.some(e => e.type === 'decision.recorded' || e.type === 'attempt.kept'));
        } else if (control === 'repeat' || control === 'hold') {
          assert.deepEqual(sent, control === 'repeat' ? [offer.text] : []);
          assert.equal(events.some(e => e.type === 'preferences.changed'), words.includes('more slowly'));
          assert.ok(!events.some(e => e.type === 'attempt.replayed' || e.type === 'time.proposed' ||
            e.type === 'decision.recorded' || e.type === 'attempt.kept' || e.type === 'session.ended'));
          await p.turn('Okay.');
          assert.ok(p.events.some(e => e.type === 'decision.recorded' && e.outcome === 'agreed' && e.time === 'four o’clock'));
        } else if (control === 'replay') {
          assert.deepEqual(sent, [checkpointLine]);
          assert.deepEqual(events.filter(e => e.type === 'attempt.replayed').map(e => e.attemptId), ['A2']);
          assert.deepEqual((await p.turn('Keep this ending.')).sent, [noTimeRecap]);
          await p.completed(noTimeRecap);
        } else {
          if (control === 'feedback') {
            assert.ok(!events.some(e => e.type === 'attempt.kept' || e.type === 'attempt.replayed' ||
              e.type === 'choice.reopened' || e.type === 'decision.recorded' || e.type === 'session.ended'));
            assert.deepEqual((await p.turn('Keep this ending.')).sent, [fiveRecap]);
          } else assert.deepEqual(sent, [fiveRecap]);
          await p.completed(fiveRecap);
        }
      } catch (error) {
        failures.push(words + ' → ' + JSON.stringify(sent) + ' (' + (error as Error).message + ')');
      }
    }
    assert.deepEqual(failures, []);
  });
}

test('an explicit stop outranks keep even when the coach offers to keep five', async t => {
  const p = await controlCall(t, 'reflection');
  const { events, sent } = await p.turn('Stop, keep it.');
  assert.deepEqual(sent, []);
  assert.ok(events.some(e => e.type === 'session.ended' && e.reason === 'stop'));
  assert.ok(!events.some(e => e.type === 'attempt.kept' || e.type === 'recap.delivery'));
});

test('going back to the question during the offer repeats it in the same attempt', async t => {
  const p = await controlCall(t, 'offer');
  assert.deepEqual((await p.turn('Go back to the question.')).sent, [offer.text]);
  assert.ok(!p.events.some(e => e.type === 'attempt.replayed' || e.type === 'decision.recorded'));
  await p.turn('Okay.');
  assert.ok(p.events.some(e => e.type === 'decision.recorded' && e.outcome === 'agreed' && e.attemptId === 'A1'));
});

test('repeated hearing difficulty keeps Morgan’s question available without escalating to coaching', async t => {
  const p = await controlCall(t, 'offer');
  assert.deepEqual((await p.turn('Pardon?')).sent, [offer.text]);
  assert.deepEqual((await p.turn('I couldn’t hear the question.')).sent, [offer.text]);
  assert.deepEqual((await p.turn('I heard you, give me a minute.')).sent, []);
  await p.turn('Okay.');
  assert.ok(p.events.some(e => e.type === 'decision.recorded' && e.outcome === 'agreed' && e.time === 'four o’clock'));
});

test('incidental controls and scoped requests leave the agreed ending available', async t => {
  const p = await controlCall(t, 'reflection');
  for (const words of ['My bus pass failed. Again.', 'If I ask to redo it, what happens?',
    'I need to go to the clinic at four.', 'No more overtime for me.', 'I wanna stop by the pharmacy.',
    'I’ll save that receipt for later.', 'Please don’t save this ending.']) {
    const { events } = await p.turn(words);
    assert.ok(!events.some(e => e.type === 'attempt.replayed' || e.type === 'choice.reopened' ||
      e.type === 'decision.recorded' || e.type === 'attempt.kept' || e.type === 'session.ended'), words);
  }
  assert.deepEqual((await p.turn('I’m finished. Let’s keep this one.')).sent, [fiveRecap]);
  await p.completed(fiveRecap);
});

test('a buffered negative qualifies keep, replay and pace requests across Relay finals', async t => {
  const p = await controlCall(t, 'reflection');
  await p.turn('Give me extra thinking time.');
  for (const control of ['Keep it.', 'Try again.', 'Speak slower.']) {
    assert.deepEqual((await p.turn('Please don’t')).sent, []);
    const { events } = await p.turn(control);
    assert.ok(!events.some(e => e.type === 'attempt.kept' || e.type === 'attempt.replayed' ||
      e.type === 'preferences.changed' || e.type === 'decision.recorded' || e.type === 'session.ended'), control);
  }
  assert.deepEqual((await p.turn('Keep it.')).sent, [fiveRecap]);
  await p.completed(fiveRecap);
});
