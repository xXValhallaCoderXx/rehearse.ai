import assert from 'node:assert/strict';
import test from 'node:test';
import { checkpointLine, offer, readback, recapWording, reflection } from '../src/session/script.ts';
import { until } from './fixtures/relay.ts';
import { candidate, coachVoice, librarian, morganVoice, roleplay } from './fixtures/student-led.ts';

/**
 * REH-21 follow-up: the student-led coach hands the planned practice to Morgan’s scene, which the application runs.
 * In the comparison the coach twice played “the shift supervisor” itself, in Morgan’s voice, so nothing was recorded.
 */
const morganOpening = 'Hi, this is Morgan, your shift supervisor. What’s up?';
type Call = Awaited<ReturnType<typeof candidate>>;
const planned = (p: Call) => p.events.flatMap(e => e.type === 'reply.planned' ? [e] : []);
const openings = (p: Call) => planned(p).filter(e => e.text === morganOpening).length;
const roles = (p: Call) => [...new Set(planned(p).flatMap(e => e.speaker === 'role' ? [e.role] : []))];
const heard = (p: Call, words: string) => p.frames.some(f => f.type === 'text' && f.token?.includes(words));

test('declining a switch keeps the librarian: “Don’t switch to Morgan yet. Stay with the librarian”', async t => {
  const p = await candidate(t, [...librarian, '[role: librarian] Of course. Which book is it?',
    '[role: librarian] Got it. You can keep it until Friday.']);
  await roleplay(p);
  const asked = p.turns.length;
  const reply = await p.reply('Don’t switch to Morgan yet. Stay with the librarian.');
  assert.equal(reply, 'Of course. Which book is it?');
  assert.equal(openings(p), 0);
  assert.equal(p.turns.length, asked + 1);
  assert.match(p.turns.at(-1)!.instructions ?? '', /You are playing the librarian/);
  assert.deepEqual([p.lastPlanned().speaker, p.lastPlanned().role], ['role', 'the librarian']);
  p.played(reply);
  p.played(await p.reply('It’s the one about volcanoes.'));
  // The practice is still the librarian’s, and the recap quotes the practice, not the request to stay.
  assert.equal(await p.reply('Keep this ending.'),
    'Here’s what you kept. You practised with the librarian. The last thing you said was: “It’s the one about volcanoes.”');
  assert.deepEqual(roles(p), ['the librarian']);
  assert.equal(p.decisions().length, 0);
});

for (const [proposed, line] of [
  ['the shift supervisor', '[role: the shift supervisor] Hi, this is your supervisor. What’s up?'],
  ['the teacher', '[role: the teacher] Hello, I’m your teacher. How can I help?'],
] as const) {
  test(`after “Stay with the librarian”, the application keeps the role when the model proposes ${proposed}`, async t => {
    const p = await candidate(t, [...librarian, line, '[role: librarian] Which book is it?']);
    await roleplay(p);
    const reply = await p.reply('Don’t switch to Morgan yet. Stay with the librarian.');
    assert.equal(reply, 'We’ll stay with the librarian. Say “call Morgan” when you want the planned practice.');
    assert.match(p.voice() ?? '', coachVoice);
    assert.ok(!heard(p, 'What’s up?') && !heard(p, 'How can I help?'));
    assert.deepEqual(p.events.filter(e => e.type === 'guard.replaced').map(e => e.claim), ['role']);
    assert.equal(openings(p), 0);
    p.played(reply);
    // The next turn continues the same role without a new lead-in, and nothing reopened a choice.
    assert.equal(await p.reply('Okay. Can I keep my book longer?'), 'Which book is it?');
    assert.deepEqual(roles(p), ['the librarian']);
    assert.ok(!p.events.some(e => e.type === 'choice.reopened'));
    // The words the application offered start the planned practice when the student chooses.
    assert.equal(await p.reply('Call Morgan.'), morganOpening);
    assert.equal(openings(p), 1);
  });
}

// Review of 4168ea8: a refusal that names Morgan was read as a choice, and Morgan’s scene started.
// Review of d6677d1: a hesitation split the refusal into a clause that read as a choice.
for (const refusal of ['I’m not ready to call Morgan yet.', 'I can’t call Morgan yet.', 'I don’t want to, um, call Morgan.']) {
  test(`a refusal keeps the librarian, and “Call Morgan.” then starts Morgan once: “${refusal}”`, async t => {
    const p = await candidate(t, [...librarian, '[role: librarian] That’s fine. Which book is it?']);
    await roleplay(p);
    const asked = p.turns.length;
    const reply = await p.reply(refusal);
    assert.equal(reply, 'That’s fine. Which book is it?');
    assert.equal(openings(p), 0);
    assert.equal(p.turns.length, asked + 1);
    assert.deepEqual([p.lastPlanned().speaker, p.lastPlanned().role], ['role', 'the librarian']);
    p.played(reply);
    // The affirmative choice is the application’s, so the model is not asked again.
    assert.equal(await p.reply('Call Morgan.'), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
  });
}

// Review of d6677d1: the learner’s last explicit choice wins, so a change of mind in the same turn starts Morgan.
test('“I can’t call Morgan. Actually, I’ve changed my mind. Call Morgan now.” starts Morgan once, without the model', async t => {
  const p = await candidate(t, librarian);
  await roleplay(p);
  const asked = p.turns.length;
  assert.equal(await p.reply('I can’t call Morgan. Actually, I’ve changed my mind. Call Morgan now.'), morganOpening);
  assert.equal(p.turns.length, asked);
  assert.equal(openings(p), 1);
  assert.equal(p.lastPlanned().speaker, 'morgan');
});

// Review of 33608fd: a comma before “or” turned the second alternative of a question into a choice.
for (const question of ['Should I stay here or call Morgan?', 'Should I stay here, or call Morgan?']) {
  test(`a question offering Morgan as an alternative keeps the librarian: “${question}”`, async t => {
    const p = await candidate(t, [...librarian, '[coach] You can keep going with the librarian. Say call Morgan when you’re ready.']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(question), 'Coach here. You can keep going with the librarian. Say call Morgan when you’re ready.');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.deepEqual(roles(p), ['the librarian']);
  });
}

// Reviews of 33608fd and 94c0ebe: a separate instruction, or a self-correction part-way through the question, still
// hands off, whether recognition puts a question mark or a comma after “here”.
for (const words of ['Should I stay here? Actually, call Morgan.', 'Should I stay here? Actually, I’ve changed my mind, call Morgan now.',
  'Should I stay here, actually, I’ve changed my mind, call Morgan now.']) {
  test(`“${words}” hands off once, without the model`, async t => {
    const p = await candidate(t, librarian);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked);
    assert.equal(openings(p), 1);
  });
}

// Reviews of 9348403 and f87516f: a request after a time preface, or one asked of the coach, hands off.
for (const words of ['Before we finish can we call Morgan?', 'Before we finish, can we call Morgan?', 'Could you switch to Morgan now?',
  'Could we switch to Morgan now?', 'I’d prefer to call Morgan now.']) {
  test(`“${words}” hands off once, without the model`, async t => {
    const p = await candidate(t, librarian);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked);
    assert.equal(openings(p), 1);
  });
}

// Review of 2da97a7: an apostrophe inside a word, or a finished use of “say” in the lead-in, is not quoting. An “um”
// after the opening auxiliary must not split the request either: the variant test caught that in a first draft of this fix.
for (const words of ['Before we’re done can we call Morgan?', 'Before we are done can we call Morgan?', 'Before we’re done, can we call Morgan?',
  'After I say goodbye can we call Morgan?', 'After I say goodbye, can we call Morgan?', 'Could, um, you switch to Morgan now?']) {
  test(`“${words}” hands off once, without the model`, async t => {
    const p = await candidate(t, librarian);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Review of 2da97a7: asking the coach to demonstrate words, or to practise first, is not a switch, even when Morgan is
// named later in the sentence. The coach answers, and the librarian’s practice is still there.
test('“Could you try saying my opening line to Morgan for me?” gets the coach’s help, not Morgan', async t => {
  const p = await candidate(t, [...librarian, '[coach] Sure. You could open with: I’m not well today. Want to try it?']);
  await roleplay(p);
  const asked = p.turns.length;
  assert.equal(await p.reply('Could you try saying my opening line to Morgan for me?'),
    'Coach here. Sure. You could open with: I’m not well today. Want to try it?');
  assert.equal(p.turns.length, asked + 1);
  assert.equal(openings(p), 0);
  assert.equal(p.lastPlanned().speaker, 'coach');
  assert.deepEqual(roles(p), ['the librarian']);
  assert.ok(!heard(p, 'What’s up?'));
});

test('“Could you practise being the librarian before I call Morgan?” keeps the librarian', async t => {
  const p = await candidate(t, [...librarian, '[role: librarian] Of course. Which book would you like to renew?']);
  await roleplay(p);
  const asked = p.turns.length;
  assert.equal(await p.reply('Could you practise being the librarian before I call Morgan?'), 'Of course. Which book would you like to renew?');
  assert.equal(p.turns.length, asked + 1);
  assert.equal(openings(p), 0);
  assert.deepEqual([p.lastPlanned().speaker, p.lastPlanned().role], ['role', 'the librarian']);
  assert.deepEqual(roles(p), ['the librarian']);
});

// Review of 68c61eb: a purpose after the request belongs to it across a comma or a filler, so the coach demonstrates.
// “For me” after a switch is only polite, and the switch still happens once.
for (const words of ['Could you call Morgan so I can hear how it goes?', 'Could you call Morgan, so I can hear how it goes?',
  'Could you call Morgan, um, so I can hear how it goes?']) {
  test(`a demonstration request goes to the coach, and “Could you call Morgan for me?” switches once: “${words}”`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. Morgan would answer, then you’d say you’re sick. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. Sure. Morgan would answer, then you’d say you’re sick. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply('Could you call Morgan for me?'), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
  });
}

// Review of 68c61eb: a possessive names someone else. “Can you be Morgan?” still starts the scene once.
for (const words of ['Can you be Morgan’s assistant?', 'Can you act as Morgan’s receptionist?']) {
  test(`“${words}” goes to the coach, and “Can you be Morgan?” starts the scene once`, async t => {
    const p = await candidate(t, [...librarian, '[coach] I can’t play Morgan’s team, but I can help you plan what to say. Want that?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. I can’t play Morgan’s team, but I can help you plan what to say. Want that?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply('Can you be Morgan?'), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
  });
}

// If the coach then proposes to play Morgan’s assistant, that role is still named for Morgan, with either apostrophe, so
// the application keeps the librarian and no improvised line from Morgan’s office is heard.
for (const tag of ['[role: Morgan’s assistant]', '[role: Morgan\'s receptionist]']) {
  test(`after “Can you be Morgan’s assistant?”, the model’s ${tag} is stopped at the role boundary`, async t => {
    const p = await candidate(t, [...librarian, `${tag} Hello, Morgan’s office. How can I help?`, '[role: librarian] Which book is it?']);
    await roleplay(p);
    const reply = await p.reply('Can you be Morgan’s assistant?');
    assert.equal(reply, 'We’ll stay with the librarian. Say “call Morgan” when you want the planned practice.');
    assert.match(p.voice() ?? '', coachVoice);
    assert.ok(!heard(p, 'Morgan’s office'));
    assert.deepEqual(p.events.filter(e => e.type === 'guard.replaced').map(e => e.claim), ['role']);
    assert.equal(openings(p), 0);
    assert.deepEqual(roles(p), ['the librarian']);
    p.played(reply);
    assert.equal(await p.reply('Okay. Can I keep my book longer?'), 'Which book is it?');
    assert.deepEqual(roles(p), ['the librarian']);
  });
}

// Review of 42e74e3: who is to speak. Asked for an example, the coach gives it, even of Morgan’s part; asked to play
// Morgan, it hands over to her scene.
for (const words of ['Could you try to be Morgan to show me what to say?', 'Could you try to be Morgan, so I can hear how it goes?',
  'Could you be Morgan and show me what to say?', 'Could you call Morgan as an example?']) {
  test(`a request for an example goes to the coach, and “Could you try to be Morgan?” switches once: “${words}”`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. You could say: I’m sick and can’t come in today. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. Sure. You could say: I’m sick and can’t come in today. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply('Could you try to be Morgan?'), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
  });
}

// Review of 42e74e3: listening to Morgan to answer her is practising with her, so her scene starts. Listening to how it
// goes is still a request for an example.
for (const words of ['Could you switch to Morgan so I can listen to her question and answer it myself?',
  'Could you switch to Morgan, so I can listen to her question, and answer it myself?', 'Could you call Morgan so I can hear her question and then answer it?']) {
  test(`“${words}” starts Morgan once, after “Could you call Morgan, so I can hear how it goes?” went to the coach`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. Morgan would answer, then you’d say you’re sick. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply('Could you call Morgan, so I can hear how it goes?'), 'Coach here. Sure. Morgan would answer, then you’d say you’re sick. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Review of 42e74e3: who the learner practises with. A person named after “Morgan’s office” is someone else, and the
// coach answers; “Call Morgan’s office.” still reaches Morgan once.
for (const words of ['Could we start a call with Morgan’s office manager?', 'Can I practise speaking with Morgan’s office assistant?']) {
  test(`“${words}” goes to the coach, and “Call Morgan’s office.” starts Morgan once`, async t => {
    const p = await candidate(t, [...librarian, '[coach] I can’t play Morgan’s team, but I can help you plan what to say. Want that?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. I can’t play Morgan’s team, but I can help you plan what to say. Want that?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply('Call Morgan’s office.'), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
  });
}

// Review of 61a7d55: each noun after a possessive is a whole word, so “part” doesn’t match the start of “partner”.
// Morgan’s partner is someone else, and the coach answers; “Call Morgan’s office.” and “…phone number.” start Morgan once.
for (const [words, control] of [['Could I speak to Morgan’s partner?', 'Call Morgan’s office.'], ['Can you be Morgan’s partner?', 'Call Morgan’s phone number.']] as const) {
  test(`“${words}” goes to the coach, and “${control}” starts Morgan once`, async t => {
    const p = await candidate(t, [...librarian, '[coach] I can’t play Morgan’s team, but I can help you plan what to say. Want that?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. I can’t play Morgan’s team, but I can help you plan what to say. Want that?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply(control), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
  });
}

// Review of 61a7d55: the answer belongs to whoever speaks it. Hearing Morgan answer the coach, or the coach ask and
// answer, asks the coach for an example. Morgan answering the learner, or the learner answering her, starts her scene once.
for (const [words, control] of [
  ['Could you call Morgan so I can hear her answer you?', 'Could you call Morgan so I can hear her answer me?'],
  ['Could you call Morgan so I can hear you ask and answer the questions?', 'Could you switch to Morgan so I can listen to her question and answer it myself?'],
] as const) {
  test(`“${words}” gets the coach’s example, and “${control}” starts Morgan once`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. You’d say you’re sick, and Morgan would ask about tomorrow. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. Sure. You’d say you’re sick, and Morgan would ask about tomorrow. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply(control), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Review of a8148a0: listening to the coach is not the coach answering. After “…so I can hear you ask and answer the
// questions” gets the coach’s example, a learner who will answer the questions themselves starts Morgan’s scene once.
for (const words of ['Could you be Morgan so I can listen to you and answer your questions?', 'Could you be Morgan so I can hear you ask me questions and answer them?',
  'Could you call Morgan so I can listen to you and then answer?']) {
  test(`“${words}” starts Morgan once, after “…so I can hear you ask and answer the questions?” got the coach’s example`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. You’d say you’re sick, and Morgan would ask about tomorrow. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply('Could you call Morgan so I can hear you ask and answer the questions?'),
      'Coach here. Sure. You’d say you’re sick, and Morgan would ask about tomorrow. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Review of a8148a0: “cellphone” and “cell phone” are the same way to reach Morgan, so each starts her scene once, in the
// same call as “Morgan’s partner” and “Morgan’s office manager” going to the coach.
for (const words of ['Call Morgan’s cellphone.', 'Call Morgan’s cell phone.', 'Call Morgan’s cellphone number.']) {
  test(`“${words}” starts Morgan once, after Morgan’s partner and office manager went to the coach`, async t => {
    const p = await candidate(t, [...librarian, '[coach] I can’t play Morgan’s team, but I can help you plan what to say. Want that?',
      '[coach] That’s someone else in Morgan’s office. Want to plan what to say?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply('Could I speak to Morgan’s partner?'), 'Coach here. I can’t play Morgan’s team, but I can help you plan what to say. Want that?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(await p.reply('Could we start a call with Morgan’s office manager?'), 'That’s someone else in Morgan’s office. Want to plan what to say?');
    assert.equal(p.turns.length, asked + 2);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked + 2);
    assert.equal(openings(p), 1);
  });
}

// Review of da5a8d9: a learner who takes their time still answers. “…listen to you and take my time and answer your
// question?” starts Morgan once, as on 740cd77, and so do “…take a breath and then answer” and “…think, and then
// answer”. Two speakers that name Morgan’s part (“…hear you and my supervisor ask and answer each other’s questions?”)
// still get the coach’s example.
for (const words of ['Could you be Morgan so I can listen to you and take my time and answer your question?',
  'Could you be Morgan so I can listen to you and take a breath and then answer?',
  'Could you be Morgan so I can listen to you and think, and then answer?']) {
  test(`two speakers named for Morgan get the coach’s example, and “${words}” starts Morgan once`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. Morgan might ask: are you okay to come in? You could answer: no, I’m sick. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply('Could you call Morgan so I can hear you and my supervisor ask and answer each other’s questions?'),
      'Coach here. Sure. Morgan might ask: are you okay to come in? You could answer: no, I’m sick. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Review of 740cd77: a speaker the learner names comes first. “…answer it for me” and “…answer it yourself” give the answer
// to the coach, and “you and Morgan” are two speakers the learner asks to hear, so the coach gives an example. The paired
// “…answer it myself?” starts Morgan once.
for (const words of ['Could you be Morgan so I can hear you ask me a question and answer it for me?',
  'Could you be Morgan so I can hear you ask me a question and answer it yourself?',
  'Could you call Morgan so I can hear you and Morgan ask and answer each other’s questions?']) {
  test(`“${words}” gets the coach’s example, and “…answer it myself?” starts Morgan once`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Sure. Morgan might ask: are you okay to come in? You could answer: no, I’m sick. Want to try it?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), 'Coach here. Sure. Morgan might ask: are you okay to come in? You could answer: no, I’m sick. Want to try it?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.ok(!heard(p, 'What’s up?'));
    assert.equal(await p.reply('Could you be Morgan so I can hear you ask me a question and answer it myself?'), morganOpening);
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Review of 68c61eb: articles, infinitives and prepositions in a direct request, as 2da97a7 accepted them.
for (const words of ['Could we start a call with Morgan?', 'Can I try to call Morgan now?', 'Can I practise speaking with Morgan?',
  'Start the call with Morgan.', 'Can I practise speaking to Morgan?']) {
  test(`“${words}” starts Morgan once, without the model`, async t => {
    const p = await candidate(t, librarian);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked);
    assert.equal(openings(p), 1);
    assert.equal(p.lastPlanned().speaker, 'morgan');
  });
}

// Requests 68c61eb accepted still switch once: a clause can end in “so”, a possessive can name the call, a purpose can
// be the learner’s own, and “for me” can start a remark.
for (const words of ['I guess so, call Morgan.', 'Let’s do Morgan’s call.', 'Could you switch to Morgan so I can see how I do?',
  'Can you talk to Morgan? For me it’s the hardest one.']) {
  test(`“${words}” still starts Morgan once, without the model`, async t => {
    const p = await candidate(t, librarian);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(words), morganOpening);
    assert.equal(p.turns.length, asked);
    assert.equal(openings(p), 1);
  });
}

// Review of f87516f: a request the learner is quoting is a question about it, with or without punctuation.
for (const question of ['After I say “can we call Morgan”, what happens?', 'After I say can we call Morgan, what happens?',
  'After I say can we call Morgan what happens']) {
  test(`a quoted request is a question for the coach: “${question}”`, async t => {
    const p = await candidate(t, [...librarian, '[coach] Morgan would answer as your supervisor. Want to try it now?']);
    await roleplay(p);
    const asked = p.turns.length;
    assert.equal(await p.reply(question), 'Coach here. Morgan would answer as your supervisor. Want to try it now?');
    assert.equal(p.turns.length, asked + 1);
    assert.equal(openings(p), 0);
    assert.deepEqual(roles(p), ['the librarian']);
  });
}

// Reviews of 33608fd and 94c0ebe: a following “no” takes the choice back, with or without a hesitation before it. A later,
// separate “Call Morgan.” still starts Morgan once.
for (const words of ['Call Morgan, no.', 'Call Morgan, um, no.']) {
  test(`“${words}” keeps the librarian; a later “Call Morgan.” switches once`, async t => {
    const p = await candidate(t, [...librarian, '[role: librarian] Okay. Which book is it?']);
    await roleplay(p);
    const asked = p.turns.length;
    const reply = await p.reply(words);
    assert.equal(reply, 'Okay. Which book is it?');
    assert.equal(openings(p), 0);
    assert.deepEqual([p.lastPlanned().speaker, p.lastPlanned().role], ['role', 'the librarian']);
    p.played(reply);
    assert.equal(await p.reply('Call Morgan.'), morganOpening);
    assert.equal(p.turns.length, asked + 1, 'only the retracted turn went to the model');
    assert.equal(openings(p), 1);
  });
}

test('“Now I want to do the planned practice with Morgan” enters Morgan’s scene once, and the kept decision cites the heard offer', async t => {
  const p = await candidate(t, librarian);
  await roleplay(p);
  const asked = p.turns.length;
  const opening = await p.reply('Now I want to do the planned practice with Morgan.');
  assert.equal(opening, morganOpening);
  // The application hands over before the model is asked anything, so no improvised supervisor line can play.
  assert.equal(p.turns.length, asked);
  assert.match(p.voice() ?? '', morganVoice);
  assert.equal(p.lastPlanned().speaker, 'morgan');
  p.played(opening);
  assert.equal(await p.reply('I’m sick today.'), checkpointLine);
  p.played(checkpointLine);
  assert.equal(await p.reply('What time should I call?'), offer.text);
  const offerReply = p.lastPlanned().replyId;
  p.played(offer.text);
  await until(() => p.events.some(e => e.type === 'question.heard'));
  const ack = await p.reply('Okay.');
  p.played(ack);
  await until(() => heard(p, reflection));
  p.played(reflection);
  const [decision] = p.decisions();
  assert.ok(decision?.type === 'decision.recorded' && decision.outcome === 'agreed');
  const readBack = await p.reply('Can you read that back to me?');
  assert.equal(readBack, readback(decision));
  p.played(readBack);
  const since = p.frames.length;
  await until(() => p.frames.slice(since).some(f => f.token === reflection));
  const recap = await p.reply('Keep this ending.');
  assert.equal(recap, recapWording(decision));
  p.played(recap);
  await until(() => p.events.some(e => e.type === 'session.ended'));

  // The evidence: Morgan’s offer, its complete playback in this attempt, and the student’s assent.
  const proposal = p.events.find(e => e.type === 'time.proposed');
  const question = p.events.find(e => e.type === 'question.heard');
  const playback = p.events.find(e => e.type === 'playback.reported' && e.seq === decision.playbackSeq);
  const assent = p.events.find(e => e.type === 'caller.utterance' && e.text === 'Okay.');
  assert.ok(assent?.type === 'caller.utterance');
  assert.ok(proposal?.type === 'time.proposed' && proposal.by === 'morgan' && proposal.replyId === offerReply);
  assert.deepEqual([decision.time, decision.proposalSeq, decision.utteranceSeq], [offer.time, proposal.seq, assent.seq]);
  assert.ok(question?.type === 'question.heard' && question.playbackSeq === decision.playbackSeq);
  assert.ok(playback?.type === 'playback.reported' && playback.replyId === offerReply && playback.attemptId === 'A1');
  assert.ok(playback.playedText.startsWith(offer.throughText));
  assert.equal(p.decisions().length, 1);
  assert.equal(openings(p), 1);
  assert.deepEqual(p.events.filter(e => e.type === 'session.ended').map(e => e.reason), ['completed']);
  assert.deepEqual(p.events.filter(e => e.type === 'recap.delivery').map(e => e.delivery), ['confirmed']);
});

// Review of 9348403: “on the call with Morgan” is a noun phrase, so the period version is still a request for words.
for (const where of ['introduction', 'role-play'] as const) {
  for (const words of ['What could I say to my supervisor?', 'What do I say when I call Morgan?',
    'What should I say, actually, on the call with Morgan?', 'What should I say, actually, on the call with Morgan.']) {
    test(`asking for words gives help and leaves the start to the student: ${where}, “${words}”`, async t => {
      const help = '[coach] You could say, “Hi Morgan, I’m sick and can’t come in today.” Want to use that?';
      const p = await candidate(t, where === 'role-play' ? [...librarian, help, '[role: librarian] Which book is it?'] : [help]);
      if (where === 'role-play') await roleplay(p);
      const asked = p.turns.length;
      const reply = await p.reply(words);
      assert.match(reply, /^(?:Coach (?:here|again)\. )?You could say, “Hi Morgan, I’m sick and can’t come in today\.” Want to use that\?$/);
      assert.equal(p.turns.length, asked + 1);
      assert.match(p.voice() ?? '', coachVoice);
      assert.equal(openings(p), 0);
      p.played(reply);
      if (where === 'role-play') {
        // The librarian is still there, and the student chooses when to call Morgan.
        assert.equal(await p.reply('Not yet. Can I keep my book longer?'), 'Which book is it?');
        assert.deepEqual(roles(p), ['the librarian']);
      }
      assert.equal(await p.reply(where === 'role-play' ? 'Okay, let’s do the sick call.' : 'Start.'), morganOpening);
      assert.equal(openings(p), 1);
    });
  }
}

test('a help request answered with a supervisor role gets the application’s words, and the student still chooses', async t => {
  const p = await candidate(t, ['[role: your supervisor] Hi, it’s your supervisor. What’s up?']);
  const reply = await p.reply('What could I say to my supervisor?');
  assert.equal(reply, 'Morgan plays your shift supervisor, in the planned call. Say “start” when you want Morgan to answer, or tell me who else to practise with.');
  assert.match(p.voice() ?? '', coachVoice);
  assert.ok(!heard(p, 'What’s up?'));
  assert.equal(openings(p), 0);
  p.played(reply);
  assert.equal(await p.reply('Start.'), morganOpening);
});

for (const [label, tag] of [['the shift supervisor', '[role: the shift supervisor]'], ['Morgan', '[role: Morgan]']] as const) {
  test(`the model proposing to play ${label} is stopped at the role boundary, before any of its words`, async t => {
    const line = `${tag} Okay. Thanks for telling me. What about tomorrow’s shift?`;
    const p = await candidate(t, [{ parts: [tag.slice(0, 7), tag.slice(7) + ' Okay.', ' Thanks for telling me.', ' What about tomorrow’s shift?'] }, line]);
    // The comparison’s wording, which the absence check does not recognize, so the coach is asked.
    const reply = await p.reply('I can’t come in today cos I’m sick.');
    assert.equal(reply, 'Morgan plays your shift supervisor, in the planned call. Say “start” when you want Morgan to answer, or tell me who else to practise with.');
    assert.match(p.voice() ?? '', coachVoice);
    assert.ok(!heard(p, 'Thanks for telling me') && !heard(p, 'tomorrow’s shift?'));
    assert.deepEqual(roles(p), []);
    assert.ok(!p.events.some(e => e.type === 'checkpoint.saved'));
    assert.deepEqual(p.events.filter(e => e.type === 'guard.replaced').map(e => e.claim), ['role']);
    assert.ok(p.events.some(e => e.type === 'model.cancelled' && e.replyId === 'R2'));
    p.played(reply);
    assert.equal(await p.reply('Start.'), morganOpening);
    p.played(morganOpening);
    assert.equal(await p.reply('I’m sick today.'), checkpointLine);
    assert.equal(p.events.filter(e => e.type === 'checkpoint.saved').length, 1);
  });
}

test('the comparison’s “ok. hi Morgan, it’s me…” opens Morgan’s scene without asking the model', async t => {
  const p = await candidate(t, ['[role: the shift supervisor] Okay. Thanks for telling me. What about tomorrow’s shift?']);
  assert.equal(await p.reply('ok. hi Morgan, it’s me. I can’t come in today cos I’m sick'), morganOpening);
  assert.equal(p.turns.length, 0);
  assert.deepEqual(roles(p), []);
});

test('in Morgan’s scene, a proposed supervisor role gets the application’s words and Morgan’s question still stands', async t => {
  const p = await candidate(t, ['[role: the shift supervisor] Sure, what time works?']);
  assert.equal(await p.reply('I’m sick today.'), checkpointLine);
  p.played(checkpointLine);
  const reply = await p.reply('Can you help me?');
  assert.equal(reply, 'Morgan is already on the call. Answer Morgan when you’re ready, or ask me for words.');
  assert.match(p.voice() ?? '', coachVoice);
  assert.ok(!heard(p, 'what time works?'));
  assert.deepEqual(roles(p), []);
  assert.ok(!p.events.some(e => e.type === 'choice.reopened'));
  p.played(reply);
  assert.equal(await p.reply('What time should I call?'), offer.text);
  assert.equal(p.lastPlanned().speaker, 'morgan');
});
