import assert from 'node:assert/strict';
import test from 'node:test';
import { fixtureNames, runFixture, type FixtureName } from './fixtures/run.ts';
import { FixtureSession } from './fixtures/session.ts';

const unconfirmed = 'I couldn’t confirm a check-in time.';
const open = 'Tomorrow is open.';
const agreed = 'You agreed to check in at four o’clock.';
const five = 'You agreed to check in at five o’clock.';
const checkpoint = 'Thanks for letting me know. I’ll mark you out today. Could you check in later about tomorrow’s shift?';

async function kept(name: FixtureName, expected: string) {
  const trace = await runFixture(name);
  const { result, commands, events } = trace;
  assert.equal(result.recap, expected);
  assert.equal(result.end?.reason, 'completed');
  const take = events.find(e => e.type === 'attempt.kept');
  assert.ok(take && take.attemptId === result.keptAttemptId);
  const coach = events.filter(e => e.type === 'reply.planned').find(e => e.speaker === 'coach');
  assert.ok(coach && coach.seq > take.seq && coach.attemptId === take.attemptId);
  const speech = commands.filter(c => c.type === 'speech.send').filter(c => c.replyId === coach.replyId);
  assert.equal(speech.map(chunk => chunk.text).join(''), expected);
  assert.equal(speech.at(-1)?.last, true);
  assert.ok(events.some(e => e.type === 'playback.reported' && e.replyId === coach.replyId && e.playedText === expected));
  return trace;
}

test('a confirmed four cites the played offer and the explicit caller utterance', async () => {
  const { events, result } = await kept('agreed', agreed);
  const decision = result.decision;
  assert.ok(decision?.outcome === 'agreed');
  const proposal = events[decision.proposalSeq - 1];
  const playback = events[decision.playbackSeq - 1];
  const caller = events[decision.utteranceSeq - 1];
  assert.ok(proposal.type === 'time.proposed' && proposal.by === 'morgan');
  assert.equal(proposal.time, 'four o’clock');
  assert.ok(playback.type === 'playback.reported' && playback.playedText.startsWith(proposal.throughText));
  assert.equal(playback.replyId, proposal.replyId);
  assert.ok(caller.type === 'caller.utterance' && caller.text === 'Yes, I’ll check in at four.');
  for (const event of [proposal, playback, caller]) assert.equal(event.attemptId, result.keptAttemptId);
});

test('a delayed shorter partial preserves the first playback report covering four', () => {
  const session = new FixtureSession('delayed-partial');
  const throughTime = 'Could you check in at four o’clock';
  const offer = session.offer('Could you check in at four o’clock?', 'four o’clock', throughTime);
  session.playback(offer.reply, { status: 'partial', playedText: throughTime });
  const firstReport = session.events.at(-1);
  assert.ok(firstReport?.type === 'playback.reported');
  session.playback(offer.reply, { status: 'partial', playedText: 'Could you check in at' });

  session.callerAccepts('Yes, four works');
  session.keep('Keep this ending.');
  const { recap, decision } = session.snapshot();
  assert.equal(recap, agreed);
  assert.ok(decision?.outcome === 'agreed');
  assert.equal(decision.playbackSeq, firstReport.seq);
});

test('a replacement offer needs its own evidence and keeps its first qualifying sequence', () => {
  const session = new FixtureSession('replacement-offer');
  const four = session.offer('Four o’clock?', 'four o’clock', 'Four o’clock');
  session.playback(four.reply, { status: 'complete', playedText: four.reply.text });
  const five = session.offer('Five o’clock?', 'five o’clock', 'Five o’clock');
  session.callerAccepts('Yes.');
  assert.equal(session.snapshot().decision, null);

  session.playback(five.reply, { status: 'partial', playedText: 'Five o’clock' });
  const firstFive = session.events.at(-1);
  assert.ok(firstFive?.type === 'playback.reported');
  session.playback(five.reply, { status: 'complete', playedText: five.reply.text });
  session.callerAccepts('Yes, five works.');
  const { decision } = session.snapshot();
  assert.ok(decision?.outcome === 'agreed');
  assert.equal(decision.playbackSeq, firstFive.seq);
});

test('explicit deferral after a played offer leaves tomorrow open', async () => {
  const { events, result } = await kept('open', open);
  assert.ok(result.decision?.outcome === 'deferred');
  const caller = events[result.decision.utteranceSeq - 1];
  assert.ok(caller.type === 'caller.utterance' && caller.text === 'I’d like to leave tomorrow open.');
});

test('the interrupted prefix stops before four even though the whole offer was sent', async () => {
  const { events, commands, result } = await kept('interrupted', unconfirmed);
  const offer = events.find(e => e.type === 'reply.planned');
  assert.ok(offer && offer.text === 'Could you check in at four o’clock?');
  const sent = commands.filter(c => c.type === 'speech.send').filter(c => c.replyId === offer.replyId);
  assert.equal(sent.map(c => c.text).join(''), offer.text);
  const report = events.find(e => e.type === 'playback.reported');
  assert.ok(report && report.replyId === offer.replyId && report.status === 'interrupted');
  assert.equal(report.playedText, 'Could you check in at');
  assert.equal(report.durationMs, 460);
  assert.ok(commands.some(c => c.type === 'speech.cancel' && c.replyId === offer.replyId));
  assert.ok(events.some(e => e.type === 'caller.utterance' && e.text === 'Okay.'));
  assert.equal(result.decision, null);
});

test('a caller proposal stays pending until the matching Morgan acceptance plays', async () => {
  const pending = await kept('five-pending', unconfirmed);
  assert.equal(pending.result.decision, null);
  const proposed = pending.events.filter(e => e.type === 'time.proposed').find(e => e.by === 'caller');
  assert.ok(proposed && proposed.time === 'five o’clock');
  const { result, events } = await kept('five-agreed', five);
  const decision = result.decision;
  assert.ok(decision?.outcome === 'agreed' && decision.time === 'five o’clock');
  const caller = events[decision.utteranceSeq - 1];
  assert.ok(caller.type === 'caller.utterance' && caller.text === 'I can call at five.');
  const proposal = events[decision.proposalSeq - 1];
  assert.ok(proposal.type === 'time.proposed' && proposal.by === 'caller' && proposal.utteranceSeq === caller.seq);
  const playback = events[decision.playbackSeq - 1];
  assert.ok(playback.type === 'playback.reported' && playback.playedText === 'Yes, five works.');
  const acceptance = events.filter(e => e.type === 'reply.planned').find(e => e.replyId === playback.replyId);
  assert.equal(acceptance?.accepts?.proposalSeq, proposal.seq);
});

test('an unattributed report containing the whole time leaves the outcome unconfirmed', async () => {
  const { events, result } = await kept('unattributed', unconfirmed);
  const report = events.find(e => e.type === 'playback.reported');
  assert.ok(report && report.playedText.includes('four') && report.replyId === null && report.attemptId === null);
  assert.equal(result.decision, null);
});

test('A2 keeps slow verbatim replay and deferral when A1 sends a delayed chunk and interruption', async () => {
  const { events, commands, droppedChunks, result } = await kept('replay-open', open);
  assert.equal(result.activeAttemptId, 'A2');
  assert.equal(result.keptAttemptId, 'A2');
  assert.equal(result.preferences.pace, 'slow');
  const decisions = events.filter(e => e.type === 'decision.recorded');
  assert.deepEqual(decisions.map(e => [e.attemptId, e.outcome]), [['A1', 'agreed'], ['A2', 'deferred']]);
  const replay = events.find(e => e.type === 'attempt.replayed');
  assert.ok(replay && replay.fromAttemptId === 'A1' && replay.attemptId === 'A2');
  const next = events[replay.seq];
  assert.ok(next.type === 'reply.planned' && next.text === checkpoint && next.pace === 'slow');
  const speech = commands.filter(c => c.type === 'speech.send');
  const replayStart = speech.findIndex(c => c.attemptId === 'A2');
  assert.ok(replayStart >= 0);
  assert.ok(speech.slice(replayStart).every(c => c.attemptId === 'A2' && c.pace === 'slow'));
  assert.equal(speech.filter(c => c.replyId === next.replyId).map(c => c.text).join(''), checkpoint);

  assert.equal(droppedChunks.length, 1);
  const [old] = droppedChunks;
  assert.equal(old.attemptId, 'A1');
  const cancelIndex = commands.findIndex(c => c.type === 'speech.cancel' && c.replyId === old.replyId);
  assert.ok(cancelIndex >= 0);
  assert.ok(commands.slice(cancelIndex + 1).every(c => c.type !== 'speech.send' || c.replyId !== old.replyId));
  const staleReport = events.filter(e => e.type === 'playback.reported').find(e => e.replyId === old.replyId);
  const take = events.find(e => e.type === 'attempt.kept');
  assert.ok(staleReport && take && decisions[1].seq < staleReport.seq && staleReport.seq < take.seq);
  assert.equal(staleReport.attemptId, 'A1');
  assert.deepEqual(result.decision, { outcome: 'deferred', utteranceSeq: decisions[1].utteranceSeq });
  assert.ok(events.some(e => e.type === 'playback.reported' && e.attemptId === 'A2' &&
    e.playedText === 'We can leave tomorrow open.'));
});

test('playback through the relevant words suffices; replay clears the offer and preserves extra wait', () => {
  const session = new FixtureSession('prefix');
  const offer = session.offer('Can you call at four after your shift?', 'four o’clock', 'Can you call at four');
  session.playback(offer.reply, { status: 'partial', playedText: 'Can you call at four' });
  session.callerAccepts('Yes, four works.');
  assert.equal(session.snapshot().decision?.outcome, 'agreed');
  session.prefer('Give me more time.', { wait: 'extra' });
  session.replay('Try that again.');
  session.callerAccepts('Yes, four works.');
  assert.equal(session.snapshot().decision, null);
  assert.equal(session.snapshot().preferences.wait, 'extra');
});

test('fake responder streams preserved words and stops yielding on cancellation', async () => {
  const session = new FixtureSession('stream');
  const old = session.morgan('One  two three.');
  const stream = old.stream[Symbol.asyncIterator]();
  const first = await stream.next();
  assert.ok(!first.done);
  assert.equal(first.value.text, 'One  ');
  const queued = await stream.next();
  assert.ok(!queued.done);
  const replay = session.replay('Again, please.');
  assert.notEqual(replay.reply.replyId, old.reply.replyId);
  assert.equal(old.signal.aborted, true);
  assert.equal((await stream.next()).done, true);
  session.dispatch(queued.value);
  assert.deepEqual(session.droppedChunks, [queued.value]);
  assert.ok(!session.commands.some(c => c.type === 'speech.send'));
});

test('an interrupted recap cannot be recorded as a completed rehearsal', () => {
  const session = new FixtureSession('interrupted-recap');
  session.callerDefers('Leave tomorrow open.');
  const recap = session.keep('Keep this ending.');
  session.playback(recap.reply, { status: 'interrupted', playedText: 'Tomorrow' });
  assert.throws(() => session.complete(), /after recap playback/);
  session.stop('Stop.');
  assert.equal(session.snapshot().end?.reason, 'stop');
});

for (const name of ['stop', 'hangup', 'transport-lost'] as const) {
  test(`${name} cancels the in-flight reply and closes the session once`, async () => {
    const { events, commands, droppedChunks, result } = await runFixture(name);
    const end = events.filter(e => e.type === 'session.ended');
    assert.equal(end.length, 1);
    assert.equal(result.end?.reason, name === 'transport-lost' ? 'transport_lost' : name);
    assert.equal(end[0].reason, result.end?.reason);
    if (end[0].reason === 'hangup') assert.equal(end[0].endedBy, 'unknown');
    if (end[0].reason === 'stop') {
      assert.equal(end[0].attemptId, 'A2');
      const caller = events[end[0].utteranceSeq - 1];
      assert.ok(caller.type === 'caller.utterance' && caller.text === 'Stop, please.');
    }
    assert.equal(result.keptAttemptId, null);
    assert.equal(result.recap, null);
    assert.equal(end[0], events.at(-1));
    assert.deepEqual(commands.map(c => c.type), ['speech.send', 'speech.cancel', 'session.close']);
    assert.equal(droppedChunks.length, 1);
  });
}

test('each trace has stable bytes, a single run ID, and contiguous event sequence numbers', async () => {
  for (const name of fixtureNames) {
    const trace = await runFixture(name);
    assert.equal(JSON.stringify(trace), JSON.stringify(await runFixture(name)));
    assert.ok(trace.events.every((e, i) => e.seq === i + 1 && e.v === 1 && e.runId === name));
  }
});
