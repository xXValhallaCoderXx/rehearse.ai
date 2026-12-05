import assert from 'node:assert/strict';
import test from 'node:test';
import { claimIn, coachStream, createCoachDriver, openRecap, parseTag, wantsPlannedPractice, wantsToStart } from '../src/session/coach.ts';
import type { CoachTag } from '../src/session/coach.ts';
import type { TextChunk } from '../src/session/contract.ts';
import { pairedArms } from '../src/voice/calls.ts';

const ref = { runId: 'r', attemptId: 'A1', replyId: 'R1' };
async function* chunks(parts: string[]): AsyncGenerator<TextChunk, { status: 'completed' }> {
  for (const [i, text] of parts.entries()) yield { ...ref, text, last: i === parts.length - 1 };
  return { status: 'completed' };
}
async function collect(parts: string[], lead = '', checksAgreement = true) {
  const tags: CoachTag[] = [];
  const guarded: string[] = [];
  const out: TextChunk[] = [];
  const stream = coachStream(chunks(parts) as never, {
    onTag: tag => { tags.push(tag); return lead; },
    onGuard: claim => { guarded.push(claim); return ' Hint.'; },
    checksAgreement: () => checksAgreement,
  });
  let step = await stream.next();
  for (; !step.done; step = await stream.next()) out.push(step.value);
  return { tags, guarded, out, text: out.map(c => c.text).join(''), result: step.value };
}

test('the tag is resolved before any word is released and never reaches the caller', async () => {
  const split = await collect(['[ro', 'le: school', ' receptionist] Good', ' morning. How', ' can I help?']);
  assert.deepEqual(split.tags, [{ kind: 'role', role: 'the school receptionist' }]);
  assert.equal(split.text, 'Good morning. How can I help?');
  assert.equal(split.out.at(-1)!.last, true);
  assert.equal(split.out.filter(c => c.last).length, 1);
  assert.deepEqual(split.result, { status: 'completed' });
  const led = await collect(['[coach] Do you', ' mean the library?'], 'Coach again.');
  assert.equal(led.text, 'Coach again. Do you mean the library?');
  // Relay reports playback without leading spaces, so the reply starts at its first word.
  assert.equal((await collect(['[coach]', ' Sure.', ' Try it?'])).text, 'Sure. Try it?');
  assert.equal((await collect(['[role: the clerk]', ' Hello.'], 'I’ll be the clerk.')).text, 'I’ll be the clerk. Hello.');
  const untagged = await collect(['Sure, here', ' is one.']);
  assert.deepEqual(untagged.tags, [{ kind: 'coach' }]);
  assert.equal(untagged.text, 'Sure, here is one.');
});

test('a malformed or Morgan tag falls back to the coach', () => {
  assert.deepEqual(parseTag('[role: Morgan] Hi', false)?.tag, { kind: 'coach' });
  assert.deepEqual(parseTag('[narrator] Hi', false)?.tag, { kind: 'coach' });
  assert.equal(parseTag('[role: the', false), undefined);
  assert.deepEqual(parseTag('[role: the' + ' very'.repeat(10), false)?.tag, { kind: 'coach' });
  assert.deepEqual(parseTag('', true)?.tag, { kind: 'coach' });
  assert.deepEqual(parseTag('[role: “librarian”] Yes?', false)?.tag, { kind: 'role', role: 'the librarian' });
  assert.deepEqual(parseTag('[role: the coach] Hi.', false)?.tag, { kind: 'role', role: 'the other coach' });
  assert.deepEqual(parseTag('[role: football coach] Hi.', false)?.tag, { kind: 'role', role: 'the football coach' });
});

test('a phrase claiming an application action is replaced before it is spoken, and the reply ends', async () => {
  const control = await collect(['[coach] Okay. I’ll end', ' the call now. Bye!']);
  assert.deepEqual(control.guarded, ['control']);
  assert.equal(control.text, 'Okay. Hint.');
  assert.ok(!control.text.includes('end'));
  assert.equal(control.result, undefined);
  const agreement = await collect(['[coach] Great, we agreed on four.', ' Anything else?']);
  assert.deepEqual(agreement.guarded, ['agreement']);
  assert.equal(agreement.text, 'Great, Hint.');
  const roleStory = await collect(['[role: the librarian] I’ll close the library at five.', ' We agreed on Friday, right?'], '', false);
  assert.deepEqual(roleStory.guarded, []);
});

for (const [phrase, claim] of [
  ['I’ll end the call now.', 'control'], ['Okay, I’ll stop here.', 'control'], ['Let me pause the practice.', 'control'],
  ['I’ll slow down.', 'control'], ['We’re ending the call.', 'control'], ['The practice is over.', 'control'],
  ['I’ve saved this ending.', 'control'], ['Let’s wrap up.', 'control'], ['I’m hanging up now.', 'control'],
  ['We agreed on four.', 'agreement'], ['It’s settled.', 'agreement'], ['You’re all set for four.', 'agreement'],
  ['I’ll close the library at five.', undefined], ['I’ll stop by the office.', undefined], ['Shall we stop?', undefined],
  ['I’ll keep that in mind.', undefined], ['Let’s start with the first part.', undefined], ['Have you decided?', undefined],
] as const) {
  test(`claim guard: ${phrase}`, () => assert.equal(claimIn(phrase, true), claim));
}

test('only a whole request to begin starts the planned practice', () => {
  for (const words of ['start', 'okay, let\'s start', 'i\'m ready', 'ready', 'can we start with morgan please', 'begin'])
    assert.ok(wantsToStart(words), words);
  for (const words of ['i\'m not ready', 'start with my landlord', 'yes', 'not yet', 'can i start a different one'])
    assert.ok(!wantsToStart(words), words);
  assert.ok(wantsPlannedPractice('can we go back to the sick call'));
  assert.ok(!wantsPlannedPractice('i want to try the library'));
});

test('the open recap quotes only what the student said, and never repeats sent words', () => {
  assert.equal(openRecap('the librarian', ['Hi.', 'Could I have until Friday?'], () => false),
    'Here’s what you kept. You practised with the librarian. The last thing you said was: “Could I have until Friday?”');
  assert.match(openRecap('the librarian', [], () => false), /hadn’t answered the librarian yet in this try/);
  assert.match(openRecap('the librarian', ['Hi.'], () => true), /You spoke in your own words\.$/);
  assert.ok(openRecap('the librarian', ['word '.repeat(60)], () => false).length < 220);
});

test('the coach greeting names the prepared goal and keeps the control hints', () => {
  const { greeting, instructions } = createCoachDriver();
  assert.match(greeting, /calling in sick/i);
  assert.match(greeting, /something different/);
  assert.match(greeting, /repeat.*extra thinking time.*stop/);
  assert.match(instructions('State.'), /Current state: State\.$/);
  assert.match(instructions(''), /\[role: /);
});

test('paired arms alternate within each pair and randomize the first', () => {
  const draws = [1, 0, 0];
  const next = pairedArms(() => draws.shift() ?? 0);
  assert.deepEqual(Array.from({ length: 6 }, next), ['student-led', 'scripted', 'scripted', 'student-led', 'scripted', 'student-led']);
});
