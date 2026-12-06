import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { candidate, librarian, roleplay } from './fixtures/student-led.ts';

/**
 * Transcript variants of the switch to Morgan, during the librarian practice on the student-led coach.
 *
 * Speech recognition writes the same words in different ways: with or without a comma, with a full stop, a question mark
 * or nothing at the end, “we’re” or “we are”, an “um” where the learner paused. Each group below is one thing the learner
 * means. Every variant of its transcripts is a signed call that must end the same way: Morgan’s scene starts exactly once
 * without a model turn, or the librarian’s practice carries on with no handoff. A change of mind is a group of its own,
 * with its own outcome.
 */
type Outcome = 'Morgan' | 'the librarian';
type Group = { means: string; outcome: Outcome; say: string[]; endings?: 'either' };

const groups: Group[] = [
  // The learner chooses the planned practice.
  { means: 'asks for the planned practice', outcome: 'Morgan',
    say: ['Call Morgan.', 'Now I want to do the planned practice with Morgan.', 'Let’s go back to the sick call.', 'Can I practise telling my supervisor now?',
      'Could we start a call with Morgan?', 'Can I try to call Morgan now?', 'Can I practise speaking with Morgan?', 'Let’s do Morgan’s call.',
      'Call Morgan’s office.', 'Call Morgan’s phone while I practise.', 'Call Morgan’s phone number.', 'Call Morgan’s cellphone.', 'Call Morgan’s cell phone.'] },
  { means: 'asks the coach to switch', outcome: 'Morgan', endings: 'either',
    say: ['Could you switch to Morgan now?', 'Could we switch to Morgan now?', 'Would you start the call with Morgan?', 'Could you call Morgan for me?',
      'Can you be Morgan?', 'Could you switch to Morgan so I can see how I do?', 'Could you try to be Morgan?',
      'Could you switch to Morgan so I can listen to her question and answer it myself?', 'Could you be Morgan and I’ll answer?',
      'Could you call Morgan so I can hear her answer me?', 'Could you be Morgan so I can listen to you and answer your questions?',
      'Could you be Morgan so I can hear you ask me a question and answer it myself?',
      'Could you be Morgan so I can listen to you and take my time and answer your question?'] },
  { means: 'says they would rather do the planned practice', outcome: 'Morgan',
    say: ['I’d prefer to call Morgan now.', 'I’d like to call Morgan.', 'I think I’ll call Morgan now.', 'I would rather practise calling in sick now.'] },
  { means: 'asks after a lead-in about time', outcome: 'Morgan', endings: 'either',
    say: ['Before we’re done can we call Morgan?', 'When we’re done, can we call Morgan?', 'After I say goodbye, can we call Morgan?',
      'Once we are finished, can we call Morgan?'] },
  // Changes of mind that end with the planned practice.
  { means: 'asks a question, then changes their mind and asks for Morgan', outcome: 'Morgan',
    say: ['Should I stay here? Actually, call Morgan.', 'Should I stay here? Actually, I’ve changed my mind, call Morgan now.',
      'Should I stay here, actually, I’ve changed my mind, call Morgan now.'] },
  { means: 'refuses, then changes their mind', outcome: 'Morgan',
    say: ['I can’t call Morgan. Actually, I’ve changed my mind. Call Morgan now.', 'Not yet. Actually, I’ve changed my mind, let’s call Morgan.'] },
  { means: 'takes a choice back, then makes it again', outcome: 'Morgan',
    say: ['Call Morgan, no. Actually, yes, call Morgan.'] },
  // The learner keeps the librarian’s practice.
  { means: 'refuses the switch', outcome: 'the librarian',
    say: ['I’m not ready to call Morgan yet.', 'I can’t call Morgan yet.', 'I don’t want to call Morgan.',
      'Don’t switch to Morgan yet. Stay with the librarian.', 'I do not want to switch to Morgan yet.'] },
  { means: 'chooses Morgan, then takes it back', outcome: 'the librarian',
    say: ['Call Morgan, no.', 'Call Morgan. No, wait, not yet.', 'Let’s call Morgan. Actually, never mind.'] },
  { means: 'asks a question that offers both', outcome: 'the librarian', endings: 'either',
    say: ['Should I stay here or call Morgan?', 'Can we stay here, or call Morgan?'] },
  { means: 'asks for words', outcome: 'the librarian', endings: 'either',
    say: ['What should I say, actually, on the call with Morgan?', 'What could I say to my supervisor?',
      'What do I say when I call Morgan?', 'If I call Morgan, what do I say?', 'Tell me what to say to Morgan.'] },
  { means: 'asks what happens after a phrase they are rehearsing', outcome: 'the librarian', endings: 'either',
    say: ['After I say “can we call Morgan”, what happens?', 'After I say can we call Morgan, what happens?'] },
  { means: 'asks the coach to demonstrate or to practise first', outcome: 'the librarian', endings: 'either',
    say: ['Could you try saying my opening line to Morgan for me?', 'Could you practise being the librarian before I call Morgan?',
      'Show me how to start the call with Morgan.', 'Could you call Morgan so I can hear how it goes?', 'Could you call Morgan, so I can hear how it goes?',
      'Could you try to be Morgan to show me what to say?', 'Could you try to be Morgan, so I can hear how it goes?', 'Could you call Morgan as an example?',
      'Could you be Morgan and show me what to say?', 'Could you call Morgan so I can hear her answer you?',
      'Could you call Morgan so I can hear you ask and answer the questions?',
      'Could you be Morgan so I can hear you ask me a question and answer it for me?', 'Could you call Morgan so I can hear you and Morgan ask and answer each other’s questions?',
      'Could you call Morgan so I can hear you and my supervisor ask and answer each other’s questions?'] },
  { means: 'asks the coach to play someone else', outcome: 'the librarian', endings: 'either',
    say: ['Can you be Morgan’s assistant?', 'Can you act as Morgan’s receptionist?', 'Can you be Morgan’s partner?'] },
  { means: 'asks to practise with someone else', outcome: 'the librarian', endings: 'either',
    say: ['Could we start a call with Morgan’s office manager?', 'Can I practise speaking with Morgan’s office assistant?', 'Could I speak to Morgan’s partner?'] },
  { means: 'carries on with the librarian', outcome: 'the librarian',
    say: ['Can I keep my book longer?', 'I need it until Friday, please.'] },
];

// Contractions, as the learner might say them or as recognition might write them.
const contractions: [string, string][] = [['we’re', 'we are'], ['I’d', 'I would'], ['I’ve', 'I have'], ['I’m', 'I am'],
  ['I’ll', 'I will'], ['can’t', 'cannot'], ['don’t', 'do not'], ['won’t', 'will not'], ['let’s', 'let us'], ['it’s', 'it is']];
const cased = (word: string, like: string) => like[0] === like[0].toUpperCase() ? word[0].toUpperCase() + word.slice(1) : word;
function swapContractions(s: string, expand: boolean) {
  let out = s;
  for (const [short, long] of contractions) {
    const [from, to] = expand ? [short.replace('’', '[’\']'), long] : [long, short];
    out = out.replace(new RegExp(String.raw`\b${from}\b`, 'gi'), found => cased(to, found));
  }
  return out;
}
const straight = (s: string) => s.replace(/’/g, '\'').replace(/[“”]/g, '"');
const dropEnding = (s: string) => s.replace(/[.?!]$/, '');
const lowerFirst = (s: string) => /^I\b|^I’/.test(s) ? s : s[0].toLowerCase() + s.slice(1);
const at = (s: string, i: number, remove: number, insert: string) => s.slice(0, i) + insert + s.slice(i + remove);

/** The transcript variants of one wording, labelled by what changed. */
function variants(s: string, endings: Group['endings']) {
  const out: [string, string][] = [['as written', s]];
  // Contractions and apostrophes.
  out.push(['contractions expanded', swapContractions(s, true)], ['contractions made', swapContractions(s, false)], ['straight apostrophes', straight(s)]);
  // Optional commas: each one dropped, all dropped, and one added where recognition often puts one.
  const commas = [...s.matchAll(/,/g)].map(m => m.index!);
  for (const i of commas) out.push(['a comma dropped', at(s, i, 1, '')]);
  if (commas.length > 1) out.push(['all commas dropped', s.replace(/,/g, '')]);
  for (const m of s.matchAll(/(?<=[A-Za-z’])\s(?=(?:or|actually|can we|can I|could you|could we|what|no|not|please|so I|for me)\b)/g))
    out.push(['a comma added', at(s, m.index!, 0, ',')]);
  // Endings.
  out.push(['no final punctuation', dropEnding(s)]);
  if (endings === 'either') out.push(['a question mark for a full stop', s.replace(/\.$/, '?')], ['a full stop for a question mark', s.replace(/\?$/, '.')]);
  // Fillers: at the start, at each comma, after a full stop, inside the sentence, and an ellipsis for a comma.
  out.push(['“um” at the start', 'Um, ' + lowerFirst(s)]);
  for (const i of commas) out.push(['“um” at a comma', at(s, i, 2, ', um, ')], ['an ellipsis for a comma', at(s, i, 2, '… ')]);
  for (const m of s.matchAll(/([.?]) (?=\S)/g)) out.push(['“um” after a full stop', at(s, m.index!, 2, `${m[1]} Um, `)]);
  const words = s.split(' ');
  const middle = Math.floor(words.length / 2);
  if (words.length > 2 && !/[,.?!…]$/.test(words[0])) out.push(['“um” after the first word', [words[0], 'um', ...words.slice(1)].join(' ')]);
  if (middle > 1 && !/[,.?!…]$/.test(words[middle - 1])) out.push(['“uh” mid-sentence', [...words.slice(0, middle), 'uh,', ...words.slice(middle)].join(' ').replace(/ uh,/, ', uh,')]);
  // Several at once.
  out.push(['expanded, no commas, no ending', dropEnding(swapContractions(s, true).replace(/,/g, ''))],
    ['straight apostrophes and “um” at the start', straight('Um, ' + lowerFirst(s))]);
  const seen = new Set<string>();
  return out.filter(([, text]) => !seen.has(text) && seen.add(text));
}

const morganOpening = 'Hi, this is Morgan, your shift supervisor. What’s up?';
const librarianLine = 'Okay. Which book is it?';

/** One signed call: the librarian practice, then the variant. What the call did, in the terms of the outcome. */
async function outcome(t: TestContext, words: string): Promise<string> {
  const p = await candidate(t, [...librarian, `[role: librarian] ${librarianLine}`]);
  await roleplay(p);
  const asked = p.turns.length;
  const since = p.frames.length;
  p.say(words);
  // Generous, so a loaded machine is not mistaken for silence: a reply normally arrives within milliseconds.
  const deadline = performance.now() + 10_000;
  const done = () => p.frames.slice(since).some(f => f.type === 'end' || (f.type === 'text' && f.last));
  while (!done() && performance.now() < deadline) await delay(5);
  if (p.frames.slice(since).some(f => f.type === 'end')) return 'ended the call';
  const texts = p.frames.slice(since).filter(f => f.type === 'text');
  const reply = texts.slice(0, texts.findIndex(f => f.last) + 1).map(f => f.token).join('');
  if (!reply) return 'said nothing';
  const handoffs = p.events.filter(e => e.type === 'reply.planned' && e.text === morganOpening).length;
  const modelTurns = p.turns.length - asked;
  const last = p.lastPlanned();
  if (reply === morganOpening && handoffs === 1 && modelTurns === 0 && last.speaker === 'morgan') return 'Morgan';
  if (reply === librarianLine && handoffs === 0 && modelTurns === 1 && last.speaker === 'role' && last.role === 'the librarian') return 'the librarian';
  return `“${reply}” (${last.speaker}${last.role ? ' ' + last.role : ''}, ${handoffs} handoffs, ${modelTurns} model turns)`;
}

/** Runs the tasks a few at a time, keeping the order of the results. */
async function pool<T>(size: number, tasks: (() => Promise<T>)[]) {
  const results: T[] = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  }));
  return results;
}

describe('transcript variants of one meaning end the same way (student-led, librarian practice)', () => {
  for (const group of groups) {
    const all = group.say.flatMap(s => variants(s, group.endings).map(([change, text]) => ({ change, text })));
    const ends = group.outcome === 'Morgan' ? 'Morgan’s scene starts once' : 'the librarian’s practice continues';
    it(`${group.means}: ${ends} (${all.length} transcripts)`, async t => {
      const results = await pool(6, all.map(v => () => outcome(t, v.text)));
      const wrong = all.flatMap((v, i) => results[i] === group.outcome ? [] : [`${v.change}: “${v.text}” → ${results[i]}`]);
      assert.deepEqual(wrong, [], `${wrong.length} of ${all.length} transcripts of “${group.means}” went another way`);
    });
  }

  it('the variants cover contractions, optional commas, endings and fillers', () => {
    const changes = new Set(groups.flatMap(g => g.say.flatMap(s => variants(s, g.endings).map(([change]) => change))));
    for (const change of ['contractions expanded', 'contractions made', 'straight apostrophes', 'a comma dropped', 'all commas dropped',
      'a comma added', 'no final punctuation', 'a question mark for a full stop', 'a full stop for a question mark', '“um” at the start',
      '“um” at a comma', 'an ellipsis for a comma', '“um” after a full stop', '“um” after the first word', '“uh” mid-sentence'])
      assert.ok(changes.has(change), change);
    // Every wording that has a contraction, a comma or a sentence break gets the matching variants.
    for (const g of groups) for (const s of g.say) {
      const kinds = new Set(variants(s, g.endings).map(([change]) => change));
      if (/’/.test(s)) assert.ok(kinds.has('contractions expanded') || kinds.has('straight apostrophes'), s);
      if (/,/.test(s)) assert.ok(kinds.has('a comma dropped') && kinds.has('“um” at a comma'), s);
      assert.ok(kinds.has('“um” at the start') && kinds.has('no final punctuation'), s);
    }
  });
});
