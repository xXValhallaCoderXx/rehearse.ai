import assert from 'node:assert/strict';
import test from 'node:test';
import { addressesMorgan, claimIn, coachStream, createCoachDriver, declinesSwitch, openRecap, parseTag, wantsPlannedPractice, wantsToStart } from '../src/session/coach.ts';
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

test('a role named for Morgan or the supervisor is the planned character, which the model may not play', () => {
  for (const label of ['Morgan', 'the shift supervisor', 'your supervisor', 'Supervisor Morgan', 'my boss', 'Morgan’s assistant', 'Morgan\'s receptionist',
    'the supervisor’s assistant'])
    assert.deepEqual(parseTag(`[role: ${label}] Hi`, false)?.tag, { kind: 'planned' }, label);
  assert.deepEqual(parseTag('[role: the librarian] Hi', false)?.tag, { kind: 'role', role: 'the librarian' });
});

test('a tag the application replaces releases only the application’s words, and ends the reply', async () => {
  const out: TextChunk[] = [];
  const stream = coachStream(chunks(['[role: the shift', ' supervisor] Okay.', ' Thanks for telling me.']) as never, {
    onTag: () => ({ replace: 'Say start for Morgan.' }), onGuard: () => '', checksAgreement: () => true,
  });
  let step = await stream.next();
  for (; !step.done; step = await stream.next()) out.push(step.value);
  assert.deepEqual(out.map(c => [c.text, c.last]), [['Say start for Morgan.', true]]);
  assert.equal(step.value, undefined);
});

test('a malformed tag falls back to the coach', () => {
  assert.deepEqual(parseTag('[narrator] Hi', false)?.tag, { kind: 'coach' });
  assert.equal(parseTag('[role: the', false), undefined);
  assert.deepEqual(parseTag('[role: the' + ' very'.repeat(10), false)?.tag, { kind: 'coach' });
  assert.deepEqual(parseTag('', true)?.tag, { kind: 'coach' });
  assert.deepEqual(parseTag('[role: “librarian”] Yes?', false)?.tag, { kind: 'role', role: 'the librarian' });
  assert.deepEqual(parseTag('[role: \'librarian\'] Yes?', false)?.tag, { kind: 'role', role: 'the librarian' });
  assert.deepEqual(parseTag('[role: Mr O’Brien] Yes?', false)?.tag, { kind: 'role', role: 'the Mr O\'Brien' });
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

test('choosing the planned practice, declining it, and asking about it are told apart', () => {
  for (const words of ['now i want to do the planned practice with morgan.', 'call morgan.', 'okay, let\'s do the sick call.',
    'can i practise telling my supervisor now?', 'could i switch to morgan?', 'actually no, let\'s do the sick call.',
    'no, call morgan.', 'i don\'t have my card, but let\'s call morgan.', 'um, call morgan.', 'what do i say? okay, call morgan.',
    'i can\'t call morgan. actually, i\'ve changed my mind. call morgan now.', 'should i stay here? actually, call morgan.',
    'should i stay here, actually, i\'ve changed my mind, call morgan now.', 'should i stay here? actually, i\'ve changed my mind, call morgan now.',
    'should i stay here, actually call morgan now.', 'what do i say, okay, call morgan.', 'call morgan, um, now.', 'call morgan, um, no. call morgan.',
    'before we finish can we call morgan?', 'before we finish, can we call morgan?', 'i\'d really like to call morgan.', 'i think i\'ll call morgan now.',
    'could you switch to morgan now?', 'could we switch to morgan now?', 'i\'d prefer to call morgan now.', 'i\'d rather call morgan.',
    'before we\'re done can we call morgan?', 'before we are done can we call morgan?', 'before we\'re done, can we call morgan?',
    'after i say goodbye can we call morgan?', 'after i say goodbye, can we call morgan?', 'could, um, you switch to morgan now?',
    'can um i practise telling my supervisor now?', 'would you start the call with morgan?', 'could you do the sick call with me?',
    'can you call morgan for me?', 'could you switch to morgan for me?', 'can you be morgan?', 'could you call morgan, for me?',
    'could we start a call with morgan?', 'can i try to call morgan now?', 'can i practise speaking with morgan?', 'let\'s start a role play with morgan.',
    'can we have a go with morgan?', 'can i rehearse the call with my supervisor?', 'call morgan\'s phone.', 'i guess so, call morgan.',
    'i hope so, let\'s call morgan.', 'even so, let\'s call morgan.', 'i\'m ready so, let\'s do the sick call.', 'let\'s do morgan\'s call.',
    'can we go back to morgan\'s scene?', 'let\'s do the supervisor\'s call.', 'could you switch to morgan so i can see how i do?',
    'let\'s do morgan\'s now.', 'can you talk to morgan? for me it\'s the hardest one.', 'could you try to be morgan?',
    'could you switch to morgan so i can listen to her question and answer it myself?', 'could you call morgan so i can hear her question and then answer it?',
    'could you call morgan so i can listen, and i\'ll reply?', 'could you switch to morgan so i can hear her question?', 'could you be morgan and i\'ll answer?',
    'call morgan\'s office.', 'call morgan\'s phone number.', 'call morgan\'s phone while i practise.', 'can i practise morgan\'s part as the student?',
    'could you call morgan so i can hear her answer me?', 'could you call morgan so i can hear what she says to me?',
    'could you call morgan so i can hear you ask, and i\'ll answer?', 'could you be morgan so i can listen to you and answer your questions?',
    'could you be morgan so i can hear you ask me questions and answer them?', 'could you call morgan so i can listen to you and then answer?',
    'call morgan\'s cellphone.', 'call morgan\'s cell phone.', 'call morgan\'s cellphone number.',
    'could you be morgan so i can hear you ask me a question and answer it myself?', 'could you be morgan so i can listen to you and try to answer your questions?',
    'could you be morgan so i can hear, uh, you ask me a question and answer it myself?', 'could you be morgan so i can watch, um, you ask me questions and answer them?',
    'could you be morgan so i can listen to you and take my time and answer your question?', 'could you be morgan so i can listen to you and take a breath and then answer?',
    'could you be morgan so i can listen to you and think, and then answer?'])
    assert.ok(wantsPlannedPractice(words), words);
  for (const words of ['don\'t switch to morgan yet. stay with the librarian.', 'not yet, morgan later.', 'what could i say to my supervisor?',
    'should i stay here or call morgan?', 'should i stay here, or call morgan?', 'can we stay here, or call morgan?', 'call morgan, no.',
    'call morgan, um, no.', 'call morgan. um, no.', 'should i stay here, or, um, call morgan?', 'if i call morgan, what do i say?',
    'what should i say, actually, if i call morgan?', 'i\'m not ready, um, to call morgan.',
    'what should i say, actually, on the call with morgan?', 'what should i say, actually, on the call with morgan.',
    'what should i say on the call with morgan.', 'if i want to call morgan, what do i say?', 'if i call morgan what do i say?',
    'after i say “can we call morgan”, what happens?', 'after i say can we call morgan, what happens?', 'after i say can we call morgan what happens',
    'can you tell me what to say to morgan?', 'what would you say to morgan?', 'could you try saying my opening line to morgan for me?',
    'could you practise being the librarian before i call morgan?', 'after i say, can we call morgan, what happens?',
    'could you do the sick call for me?', 'could you call morgan so i can hear how it goes?', 'after i ask her, can we call morgan, what does she say?',
    'could you call morgan, so i can hear how it goes?', 'could you call morgan? so i can hear how it goes.', 'can you be morgan\'s assistant?',
    'can you act as morgan\'s receptionist?', 'could you play my supervisor\'s assistant?', 'can i try to be morgan?', 'let\'s call morgan\'s assistant.',
    'could you call morgan so i can listen?', 'could you call morgan, for me to hear?', 'could you try to be morgan to show me what to say?',
    'could you try to be morgan, so i can hear how it goes?', 'could you be morgan to show me what to say?', 'could you be morgan and show me what to say?',
    'could you call morgan as an example?', 'could you call morgan so i know what to say?', 'can you call morgan while i listen?',
    'could you be morgan and i\'ll listen?', 'could you call morgan so i can see how it\'s done?', 'could you call morgan so i can hear how you answer?',
    'could we start a call with morgan\'s office manager?', 'can i practise speaking with morgan\'s office assistant?', 'call morgan\'s office manager.',
    'can i practise with morgan\'s manager?', 'could i speak to morgan\'s partner?', 'can you be morgan\'s partner?', 'call morgan\'s phone partner.',
    'could you call morgan so i can hear her answer you?', 'could you call morgan so i can hear you ask and answer the questions?',
    'could you call morgan, so i can hear you ask, and answer the questions?', 'could you call morgan so i can hear what she says to you?',
    'could you call morgan so i can hear you ask questions and answer them?', 'call morgan\'s cellmate.',
    'could you be morgan so i can hear you ask me a question and answer it for me?', 'could you be morgan so i can hear you ask me a question and answer it yourself?',
    'could you call morgan so i can hear you and morgan ask and answer each other\'s questions?',
    'could you call morgan so i can hear morgan and you ask and answer each other\'s questions?', 'could you call morgan so i can hear you two ask and answer?',
    'could you call morgan so i can hear you and my supervisor ask and answer each other\'s questions?',
    'could you call morgan so i can hear you and the supervisor ask and answer each other\'s questions?',
    'could you call morgan so i can hear, uh, you and morgan ask and answer each other\'s questions?', 'could you call morgan so i can listen, um, you ask and answer the questions?',
    'i\'m not ready to call morgan yet.', 'i can\'t call morgan yet.', 'i won\'t call morgan now.', 'i don\'t want to, um, call morgan.',
    'i don\'t want to… call morgan.', 'call morgan. no, wait, not yet.', 'what do i say? okay, maybe not morgan yet.',
    'what do i say when i call morgan?', 'how do i start the call with morgan?', 'should i call morgan now?', 'i want to try the library'])
    assert.ok(!wantsPlannedPractice(words), words);
  for (const words of ['don\'t switch to morgan yet. stay with the librarian.', 'stay with the librarian.', 'let\'s do morgan later.',
    'i\'m not ready to call morgan yet.', 'i can\'t call morgan yet.', 'i don\'t want to, um, call morgan.', 'call morgan. no, wait, not yet.',
    'not now, keep going with the librarian.', 'call morgan, no.', 'call morgan, um, no.', 'call morgan, uh, not yet.',
    'i\'m not ready, um, to call morgan.', 'i can\'t, um, call morgan.', 'i don\'t want to hear, um, you be morgan.'])
    assert.ok(declinesSwitch(words), words);
  for (const words of ['can i return the book later?', 'not yet. can i keep my book longer?', 'i don\'t have my card.',
    'i can\'t call morgan. actually, i\'ve changed my mind. call morgan now.', 'no, call morgan.'])
    assert.ok(!declinesSwitch(words), words);
  for (const words of ['ok. hi morgan, it\'s me. i can\'t come in today cos i\'m sick', 'hello morgan.', 'um, hey morgan, it\'s me'])
    assert.ok(addressesMorgan(words), words);
  for (const words of ['i want to say hi to morgan', 'hi, can you help me?', 'morgan, hi'])
    assert.ok(!addressesMorgan(words), words);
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
