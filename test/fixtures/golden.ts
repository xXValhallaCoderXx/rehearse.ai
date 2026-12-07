import type { TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { harness } from './relay.ts';

/**
 * Scripted signed calls whose wire frames and v1 session events are recorded on the pinned baseline SHA. The
 * baseline arm of any later commit must reproduce them exactly. Diagnostics are excluded; they may gain fields.
 */
type Step =
  | { say: string }
  | { play: true }
  | { playFirst: number }
  | { interrupt: string }
  | { hangup: true };

export const scenarios: { name: string; steps: Step[] }[] = [
  { name: 'example, start, agree to four, keep', steps: [
    { play: true }, { say: 'Can I have an example?' }, { play: true }, { say: 'Start.' }, { play: true },
    { say: 'I’m sick and can’t come in today.' }, { play: true }, { say: 'What time should I call?' }, { play: true },
    { say: 'Okay.' }, { play: true }, { play: true }, { say: 'Keep this ending.' }, { play: true },
  ] },
  { name: 'side question, slower rewind, leave open, readback, stop in recap', steps: [
    { play: true }, { say: 'I’m sick today.' }, { play: true }, { say: 'Who is covering my shift?' }, { play: true },
    { play: true }, { say: 'Slower, please. Try again.' }, { play: true }, { say: 'Leave tomorrow open.' }, { play: true },
    { say: 'What did we decide?' }, { play: true }, { say: 'Keep this ending.' }, { playFirst: 3 }, { say: 'Stop, please.' },
  ] },
  { name: 'unsure twice, help, example, stop', steps: [
    { play: true }, { say: 'I’m sick today.' }, { play: true }, { say: 'Do you have a time in mind?' }, { play: true },
    { say: 'I might have a better idea by four.' }, { play: true }, { say: 'I’m still not sure.' }, { play: true },
    { say: 'Can you give me an example?' }, { play: true }, { say: 'Please end the call.' },
  ] },
  { name: 'interrupted offer, okay, readback, keep', steps: [
    { play: true }, { say: 'I’m sick today.' }, { play: true }, { say: 'When should I check back?' },
    { interrupt: 'Could you check in at' }, { say: 'Okay.' }, { play: true }, { say: 'What time did we agree on?' }, { play: true },
    { say: 'Keep it.' }, { play: true },
  ] },
  { name: 'controls question, hold, resume, propose five, hang up', steps: [
    { play: true }, { say: 'What’s the difference between pause and stop?' }, { play: true }, { say: 'I’m sick today.' },
    { play: true }, { say: 'Hold on.' }, { say: 'Go on.' }, { play: true }, { say: 'I can call at five.' }, { play: true },
    { play: true }, { say: 'Give me extra thinking time.' }, { play: true }, { say: 'I can…' }, { say: 'call at six.' },
    { play: true }, { hangup: true },
  ] },
];

/** Wait until no frame or event has arrived for a short while. The fake responder streams within milliseconds. */
async function settle(count: () => number) {
  let last = -1;
  for (let quiet = 0; quiet < 4;) {
    await delay(15);
    const now = count();
    quiet = now === last ? quiet + 1 : 0;
    last = now;
  }
}

export async function record(t: TestContext, steps: Step[]) {
  // The golden trace is the baseline’s, in either test arm.
  const h = await harness(t, undefined, 50, { coach: undefined });
  const { runId, end } = await h.invite();
  const client = await h.connect(runId);
  const count = () => client.wire.length + h.events.length;
  await settle(count);
  // The words of the most recent reply whose last chunk was sent, cumulatively.
  const lastReply = () => {
    const texts = client.frames.filter(f => f.type === 'text');
    const lastEnd = texts.findLastIndex(f => f.last);
    let start = lastEnd;
    while (start > 0 && !texts[start - 1].last) start--;
    return texts.slice(start, lastEnd + 1).map(f => f.token).join('');
  };
  for (const step of steps) {
    if ('say' in step) client.say(step.say);
    else if ('play' in step) client.played(lastReply());
    else if ('playFirst' in step) client.played(lastReply().split(' ').slice(0, step.playFirst).join(' '));
    else if ('interrupt' in step) client.interrupt(step.interrupt);
    else await h.ended(end);
    await settle(count);
  }
  const events = h.events.filter(e => 'v' in e).map(e => JSON.parse(JSON.stringify(e).replaceAll(runId, 'RUN')));
  return { wire: client.wire, events };
}
