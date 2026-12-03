import type { TextChunk } from '../../src/session/contract.ts';
import { FixtureSession, type StreamingReply } from './session.ts';

export const fixtureNames = [
  'agreed', 'open', 'replay-open', 'interrupted', 'five-pending', 'five-agreed',
  'unattributed', 'stop', 'hangup', 'transport-lost',
] as const;
export type FixtureName = typeof fixtureNames[number];

const offerLine = 'Could you check in at four o’clock?';
const beforeFour = 'Could you check in at';
const deferral = 'I’d like to leave tomorrow open.';

function offerFour(session: FixtureSession) {
  session.caller('What time would work?');
  return session.offer(offerLine, 'four o’clock', 'Could you check in at four o’clock');
}

async function enqueue(session: FixtureSession, output: StreamingReply) {
  for await (const chunk of output.stream) session.dispatch(chunk);
}

/** Make a distinct simulated transport acknowledgement from the chunks actually sent. */
async function playWhole(session: FixtureSession, output: StreamingReply) {
  await enqueue(session, output);
  const sent = session.commands.filter(c => c.type === 'speech.send').filter(c => c.replyId === output.reply.replyId);
  if (!sent.at(-1)?.last) throw new Error('Fixture expected a complete outbound reply');
  session.playback(output.reply, { status: 'complete', playedText: sent.map(c => c.text).join('') });
}

async function interruptOffer(session: FixtureSession) {
  const offer = offerFour(session);
  await enqueue(session, offer);
  session.playback(offer.reply, { status: 'interrupted', playedText: beforeFour, durationMs: 460 });
}

async function nextChunk(stream: AsyncIterator<TextChunk>) {
  const chunk = await stream.next();
  if (chunk.done) throw new Error('Fixture expected an in-flight chunk');
  return chunk.value;
}

async function replayOpen(session: FixtureSession) {
  await playWhole(session, offerFour(session));
  session.callerAccepts('Yes, I’ll check in at four.');
  session.prefer('Please speak more slowly.', { pace: 'slow' });
  const old = session.morgan('Four o’clock works. I’ll speak more slowly.');
  const stream = old.stream[Symbol.asyncIterator]();
  // Three words have reached the transport. The fourth is already queued for dispatch.
  for (let i = 0; i < 3; i++) session.dispatch(await nextChunk(stream));
  const delayed = await nextChunk(stream);
  const replay = session.replay('Can we rewind?');
  session.dispatch(delayed);
  await playWhole(session, replay);
  session.callerDefers(deferral);

  const current = session.morgan('We can leave tomorrow open.');
  session.playback(old.reply, { status: 'interrupted', playedText: 'Four o’clock works.', durationMs: 720 });
  await playWhole(session, current);
}

async function endMidReply(session: FixtureSession, name: 'stop' | 'hangup' | 'transport-lost') {
  const output = name === 'stop' ? session.replay('Can we rewind?') : offerFour(session);
  const stream = output.stream[Symbol.asyncIterator]();
  session.dispatch(await nextChunk(stream));
  const delayed = await nextChunk(stream);
  switch (name) {
    case 'stop': session.stop('Stop, please.'); break;
    case 'hangup': session.transportEnded({ type: 'call.ended', endedBy: 'unknown' }); break;
    case 'transport-lost': session.transportEnded({ type: 'socket.closed' }); break;
  }
  session.dispatch(delayed);
  session.playback(output.reply, { status: 'complete', playedText: output.reply.text });
  session.transportEnded({ type: 'socket.closed' });
  session.transportEnded({ type: 'call.ended', endedBy: 'unknown' });
}

export async function runFixture(name: FixtureName) {
  const session = new FixtureSession(name);
  switch (name) {
    case 'agreed':
      await playWhole(session, offerFour(session));
      session.callerAccepts('Yes, I’ll check in at four.');
      break;
    case 'open':
      await playWhole(session, offerFour(session));
      session.callerDefers(deferral);
      break;
    case 'replay-open':
      await replayOpen(session);
      break;
    case 'interrupted':
      await interruptOffer(session);
      session.callerAccepts('Okay.');
      break;
    case 'five-pending':
    case 'five-agreed': {
      await interruptOffer(session);
      session.callerProposes('I can call at five.', 'five o’clock');
      const acceptance = session.morganAccepts('Yes, five works.', 'Yes, five works');
      if (name === 'five-agreed') {
        await playWhole(session, acceptance);
      } else {
        await enqueue(session, acceptance);
        session.playback(acceptance.reply, { status: 'interrupted', playedText: 'Yes,' });
      }
      break;
    }
    case 'unattributed': {
      const offer = offerFour(session);
      await enqueue(session, offer);
      session.playback(null, { status: 'interrupted', playedText: offerLine, durationMs: 870 });
      session.callerAccepts('Okay.');
      break;
    }
    case 'stop':
    case 'hangup':
    case 'transport-lost':
      await endMidReply(session, name);
      break;
  }
  if (!session.snapshot().end) {
    await playWhole(session, session.keep('Keep this ending.'));
    session.complete();
  }
  return {
    fixture: name, events: session.events, commands: session.commands,
    droppedChunks: session.droppedChunks, result: session.snapshot(),
  };
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const selected = args.length ? fixtureNames.filter(name => name === args[0]) : fixtureNames;
  if (!selected.length || args.length > 1) {
    console.error(`Usage: node test/fixtures/run.ts [${fixtureNames.join('|')}]`);
    process.exitCode = 1;
  } else {
    for (const name of selected) console.log(JSON.stringify(await runFixture(name)));
  }
}
