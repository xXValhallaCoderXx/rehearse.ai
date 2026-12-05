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

// Sign-off review of 7b8313d: blocker 3.

for (const words of ['If you don’t mind, please stop the call.', 'If it’s okay, I’d like to stop now.', 'If possible, end the call.',
  'Is it okay if I stop now?', 'Do you mind if we end the call here?', 'Why don’t we stop here?']) {
  test('a polite request to stop ends the call once at the opening: ' + words, async t => {
    const p = await call(t);
    await p.stop(words);
    assert.equal(p.kept.length, 0);
  });
}

for (const stage of ['opening', 'checkpoint'] as const) {
  test('questions about the stop control are answered and keep the call open: ' + stage, async t => {
    const p = await call(t);
    if (stage === 'checkpoint') await p.checkpoint();
    for (const words of ['What’s the difference between pause and stop?', 'What happens if I say stop?',
      'How do I stop the call?', 'Which should I say, pause or stop?', 'If you can’t hear me, end the call.',
      'If I say stop, does the call end?', 'Hold on, what time works for you?', 'Do you want me to stop by the office?']) {
      const before = p.events.length;
      p.say(words);
      p.played('Marker after ' + words);
      await until(() => p.events.some(e => e.type === 'session.ended' ||
        (e.type === 'playback.reported' && e.playedText === 'Marker after ' + words)));
      assert.ok(!p.events.some(e => e.type === 'session.ended'), words);
      if (words.startsWith('Hold on')) {
        const sent = p.events.slice(before).filter(e => e.type === 'speech.send').map(e => e.text).join('');
        assert.doesNotMatch(sent, /ends the practice call/, 'A scene question is not about the controls');
      }
      if (words.startsWith('What’s the difference')) {
        const sent = p.events.slice(before).filter(e => e.type === 'speech.send').map(e => e.text).join('');
        assert.match(sent, /moment.*stop.*end/i, 'The coach explains pause and stop');
      }
    }
    await p.stop('Please stop the call.');
  });
}

// PR #6 re-review, blocker 3: questions about the controls are help, not exits.

type Call = Awaited<ReturnType<typeof call>>;

/** The coach explains the controls, the call stays open, and a polite stop still ends it exactly once. */
async function explainedThenStopped(p: Call, words: string) {
  const before = p.events.length;
  const frames = p.frames.length;
  p.say(words);
  p.played('Marker after ' + words);
  await until(() => p.events.some(e => e.type === 'session.ended' ||
    (e.type === 'playback.reported' && e.playedText === 'Marker after ' + words)));
  assert.ok(!p.events.some(e => e.type === 'session.ended'), 'The help question ended the call');
  assert.ok(!p.events.slice(before).some(e => e.type === 'session.close'));
  // The caller hears the explanation before deciding to leave.
  await until(() => p.frames.slice(frames).some(f => f.type === 'text' && f.last));
  assert.ok(!p.frames.slice(frames).some(f => f.type === 'end'));
  const heard = p.frames.slice(frames).filter(f => f.type === 'text').map(f => f.token).join('');
  assert.match(heard, /^Coach here\. Saying “give me a moment” pauses so you can think\. Saying stop ends the practice call\./);
  await p.stop('If you don’t mind, please stop the call.');
  assert.equal(p.kept.length, 0);
}

for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['Can you explain the difference between pause and stop?', 'What is the difference between pause, rewind, and stop?']) {
    test(`PR #6 re-review: a question comparing controls is explained and keeps the call open: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await explainedThenStopped(p, words);
    });
  }
}

// PR #7 review: an explicit request after a help question still ends the call, with or without a comma.

for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['Can you explain the controls and please stop the call?', 'Can you explain the controls, and please stop the call?',
    'Can you explain the controls and stop the call?', 'What are the controls and please stop the call?',
    'Can you explain how to pause and please stop the call?',
    // A complete refusal ends the call however Relay punctuates it.
    'Can you explain how to pause but I don’t want to continue', 'Can you explain how to pause, but I don’t want to continue',
    'Can you explain how to pause and I don’t want to continue']) {
    test(`PR #7 review: a stop request after a help question ends the call once: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      // The helper asserts exactly one end frame and nothing else, one stop, one utterance and one close.
      await p.stop(words);
      assert.equal(p.kept.length, 0);
    });
  }
  // Both verbs belong to the embedded “how” question, so “stop the call” is asked about, not requested.
  for (const words of ['How do I pause and stop the call?', 'Coach, can you explain pause and stop?',
    'Can you explain how to pause and stop the call?', 'Can you explain how to pause but I don’t want to stop?',
    // A refusal the question makes a condition of is asked about, not said.
    'What happens if I say pause and I don’t want to continue?']) {
    test(`PR #7 review: a help question that names stop is explained and keeps the call open: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await explainedThenStopped(p, words);
    });
  }
}

// Re-review of 3df4a16: the second term of a comparison (“between pause and I’m done”) is asked about, not said.
// The paired refusal without a comparison, “Can you explain how to pause and I don’t want to continue”, still ends
// the call in the PR #7 review cases above.

for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['What’s the difference between pause and I’m done?', 'What’s the difference between pause and goodbye?',
    'Can you explain the difference between pause and stop the call?']) {
    test(`3df4a16 re-review: a question comparing a control with an exit phrase is explained and keeps the call open: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await explainedThenStopped(p, words);
    });
  }
  // Once the comparison has both terms, an explicit request that follows it still ends the call.
  for (const words of ['What’s the difference between pause and stop, and please end the call?',
    'What’s the difference between pause and stop and please end the call?',
    'What’s the difference between pause, rewind, and stop and I don’t want to continue']) {
    test(`3df4a16 re-review: a stop request after a completed comparison ends the call once: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await p.stop(words);
      assert.equal(p.kept.length, 0);
    });
  }
}

// Re-review of 84f2d8c: “between” waits for a second term only after a single term. A pair or set (“the two
// controls”, “them”) or an interval (“between turns”) is already complete, “but” never joins a second term, and an
// explicit request is never one. After it, the request or refusal ends the call.
for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['Can you explain the difference between the two controls and please stop the call?',
    'How long is the pause between turns but please stop the call now.',
    'What’s the difference between the two controls and I don’t want to continue',
    'What’s the difference between pause and please end the call?',
    'How long is the pause between turns and I don’t want to continue']) {
    test(`84f2d8c re-review: an exit after a complete comparison ends the call once: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await p.stop(words);
      assert.equal(p.kept.length, 0);
    });
  }
  // A single first term, with or without “the”, still takes the words after “and” as its second term.
  for (const words of ['What’s the difference between the pause and I’m done?', 'Can you explain the difference between the two controls?',
    'How long is the pause between turns?']) {
    test(`84f2d8c re-review: a comparison question is explained and keeps the call open: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await explainedThenStopped(p, words);
    });
  }
}

// Re-review of 06ae827: a set that names its members (“the two phrases pause and I’m done”) is not yet a complete
// comparison, and an exit phrase named as the second term (“and I need to go”) is asked about, not said. The same words
// end the call on their own, are explained when asked about, and a separate request after the question still ends it.
for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['What’s the difference between the two phrases pause and I’m done?',
    'What’s the difference between the phrases pause and I need to go?',
    'What’s the difference between the two phrases, pause and I’m done?']) {
    test(`06ae827 re-review: a question naming an exit phrase is explained and keeps the call open: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await explainedThenStopped(p, words);
    });
  }
  test(`06ae827 re-review: “I need to go” on its own ends the call once: ${stage}`, async t => {
    const p = await call(t);
    if (stage === 'checkpoint') await p.checkpoint();
    await p.stop('I need to go.');
    assert.equal(p.kept.length, 0);
  });
  test(`06ae827 re-review: asking what “I need to go” means is explained and keeps the call open: ${stage}`, async t => {
    const p = await call(t);
    if (stage === 'checkpoint') await p.checkpoint();
    const frames = p.frames.length;
    await explainedThenStopped(p, 'What does “I need to go” mean?');
    const heard = p.frames.slice(frames).filter(f => f.type === 'text').map(f => f.token).join('');
    assert.match(heard, /Other ways of saying you want to leave, like that one, end it too\./);
  });
  test(`06ae827 re-review: a separate request to stop after asking what “I need to go” means ends the call once: ${stage}`, async t => {
    const p = await call(t);
    if (stage === 'checkpoint') await p.checkpoint();
    await p.stop('Can you explain what “I need to go” means, and please stop the call?');
    assert.equal(p.kept.length, 0);
  });
}

// Re-review of 0f46c17: after “the two phrases,” only an actual pair (“pause and I’m done”) names the members being
// compared. A standalone request after the comma (“just stop the call”, “actually I need to go”) ends the call.
for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['What’s the difference between the two phrases, just stop the call.',
    'Can you explain the difference between the two phrases, actually I need to go.',
    'What’s the difference between the two phrases, I need to go.']) {
    test(`0f46c17 re-review: a request after “the two phrases,” ends the call once: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await p.stop(words);
      assert.equal(p.kept.length, 0);
    });
  }
  test(`0f46c17 re-review: a pair named after “the two phrases,” is explained and keeps the call open: ${stage}`, async t => {
    const p = await call(t);
    if (stage === 'checkpoint') await p.checkpoint();
    await explainedThenStopped(p, 'Can you explain the difference between the two phrases, pause and I need to go?');
  });
}

// Re-review of 3ec7a91: a transcript comma can fall inside a spoken pair (“stop, and pause”), and “just a moment” can
// be the name of a pause request. The paired exit “…the two phrases, just stop the call.” above still ends the call once.
for (const stage of ['opening', 'checkpoint'] as const) {
  for (const words of ['Can you explain the difference between the two words, stop and pause?',
    'Can you explain the difference between the two words, stop, and pause?',
    'What’s the difference between the two phrases, just a moment and I’m done?']) {
    test(`3ec7a91 re-review: a pair named after the comma is explained and keeps the call open: ${stage}, ${words}`, async t => {
      const p = await call(t);
      if (stage === 'checkpoint') await p.checkpoint();
      await explainedThenStopped(p, words);
    });
  }
  test(`3ec7a91 re-review: a request as the second item of the pair ends the call once: ${stage}`, async t => {
    const p = await call(t);
    if (stage === 'checkpoint') await p.checkpoint();
    await p.stop('What’s the difference between the two phrases, pause and just stop the call.');
    assert.equal(p.kept.length, 0);
  });
}

// Re-review of 98c3f87: a pair named after the comma completes the comparison, so an explicit exit after it ends the
// call. Each completed comparison alone is explained without an end frame; followed by an exit, it ends the call once.
for (const stage of ['opening', 'checkpoint'] as const) {
  for (const [set, first, second] of [['words', 'stop', 'pause'], ['phrases', 'just a moment', 'I’m done'],
    ['phrases', 'pause', 'I need to go']] as const) {
    for (const comma of ['', ','] as const) {
      const question = `Can you explain the difference between the two ${set}, ${first}${comma} and ${second}`;
      test(`98c3f87 re-review: a completed comparison alone is explained and keeps the call open: ${stage}, ${question}?`, async t => {
        const p = await call(t);
        if (stage === 'checkpoint') await p.checkpoint();
        await explainedThenStopped(p, question + '?');
      });
      for (const exit of [', and please end the call now?', ', and I need to go.']) {
        test(`98c3f87 re-review: an exit after a completed comparison ends the call once: ${stage}, ${question}${exit}`, async t => {
          const p = await call(t);
          if (stage === 'checkpoint') await p.checkpoint();
          await p.stop(question + exit);
          assert.equal(p.kept.length, 0);
        });
      }
    }
  }
}
