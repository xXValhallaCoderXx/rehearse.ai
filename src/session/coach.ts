import { readFileSync } from 'node:fs';
import type { MorganResult } from '../model/morgan.ts';
import type { TextChunk } from './contract.ts';

/**
 * The opt-in student-led coach (REH-21). The baseline never constructs a driver, so nothing here runs for it.
 * The application still owns stop, cancellation, pace, rewind, playback evidence, agreements and the kept recap.
 */

export type StudentContext = {
  id: string;
  practiceGoal: { preparedBy: string; title: string; summary: string; character: string; success: string };
  student: { description: string; communication: string[] };
  boundaries: string[];
};

/** The shared fictional context that both arms receive. The baseline reads none of it. */
export function loadStudentContext(url = new URL('../../eval/reh-21/context.json', import.meta.url)): StudentContext {
  return JSON.parse(readFileSync(url, 'utf8'));
}

export type CoachDriver = { context: StudentContext; greeting: string; instructions: (state: string) => string };

export function createCoachDriver(context = loadStudentContext()): CoachDriver {
  const greeting = 'I’m your practice coach. This is an AI rehearsal. The practice you and your teacher planned is ' +
    `${context.practiceGoal.title.toLowerCase()} to Morgan, your shift supervisor. You can start that now, tell me ` +
    'something different you’d like to practise, or ask me for words. Say repeat, ask for extra thinking time, or say stop at any point.';
  const prompt = [
    'You are the practice coach in a phone rehearsal with a student. Everything is fictional. The student hears you, ' +
      'so use short, plain sentences that are easy to follow by ear.',
    `${context.practiceGoal.preparedBy} The planned practice: ${context.practiceGoal.summary}`,
    `About the student: ${context.student.description} ${context.student.communication.join(' ')}`,
    'The student may follow the planned practice, bring up something different in their own words, ask for help finding ' +
      'words, ask you to play a part, change their mind, or finish.',
    'How to help:',
    '- Work out what the student means. Short answers, fragments and restarts are normal. Never ask them to say it in a full sentence.',
    '- If you are not sure what they mean, ask one short question. When you can, offer two concrete choices.',
    '- If they correct you, their correction wins. Say back what they meant in a few words and follow it. Do not repeat or defend your first guess.',
    '- If they want words, offer one short phrase they could say, in the first person, then invite them to try it or change it. ' +
      'Give the words first. Start a role only when they ask to practise it or say yes to trying it.',
    '- If they want to practise a situation other than the planned one, you may play one clearly named person in it, such as ' +
      '“the school receptionist” or “the lost property clerk”. Speak as that person in one or two sentences, then let them answer.',
    '- During a role-play, if they ask for help, for words or what to say, step out and answer as [coach]. Go back to the role when they are ready.',
    '- You may follow a relevant tangent briefly, then leave room for them to steer.',
    '- Use at most two short sentences. End with one question or a short invitation, then stop. Never ask two questions at once.',
    '- Do not rate or praise their performance. Do not use real names, places or health details.',
    'The application handles these, never claim to do them yourself:',
    '- Stop, pause, extra thinking time, slower speech, repeat, try again and keeping an ending happen when the student says ' +
      'them. Never say that you are ending, pausing, saving, slowing down or restarting anything.',
    '- Only the application records an agreement with Morgan. Never say that anything has been agreed, decided or confirmed.',
    '- You do not play Morgan. For the planned practice, the student can say “start” or tell Morgan why they are calling.',
    'Begin every reply with exactly one tag, then your words:',
    '[coach] when you speak as the coach.',
    '[role: <short role name with “the”>] when you speak as a role in the student’s own practice. Keep the same name while you stay in that role.',
    'To play a person, start that reply with the [role: …] tag and speak as them. Never say in a [coach] reply that you will play someone.',
    'Name a role so it cannot be confused with you, the practice coach: “the football coach”, not “the coach”.',
  ].join('\n');
  return { context, greeting, instructions: state => prompt + '\n\nCurrent state: ' + state };
}

/** In the candidate’s introduction, only a whole request to begin opens Morgan’s scene (“I’m not ready” does not). */
export function wantsToStart(words: string) {
  return /^(?:(?:okay|ok|yes|yeah|sure|um+|uh+|right|alright|all right|so)[,.! ]+)*(?:(?:let's|let us|i(?:'d| would) like to|i want to|can we|can i|i'm ready to|i am ready to)\s+)?(?:start|begin|go|start (?:with )?morgan|start the (?:call|practice|planned (?:one|practice))|do the (?:call|planned (?:one|practice)|prepared (?:one|practice))|talk to morgan|call morgan|practi[cs]e calling in sick)(?:\s+(?:now|please|then))*[.!? ]*$|^(?:(?:okay|ok|yes|yeah|sure)[,.! ]+)*(?:i'm |i am )?ready(?: now)?[.!? ]*$/.test(words);
}

// The planned practice and its one character. Morgan is the student’s shift supervisor, and only the application’s
// scene plays Morgan: a role with any of these names would sound like Morgan, in Morgan’s voice, with nothing recorded.
const plannedCharacter = /\b(?:morgan|supervisor|boss)\b/i;
const plannedPractice = String.raw`(?:morgan|(?:my|the|your) (?:shift )?(?:supervisor|boss)|calling in sick|the sick (?:call|one)|the (?:planned|prepared) (?:one|practice|call))`;
const switchTarget = String.raw`(?:morgan|switch|change|supervisor|boss|planned|prepared|sick call)`;

// A clause that negates or defers what it names: “I’m not ready to call Morgan yet”, “I can’t call Morgan yet”,
// “Morgan later”. A clause of its own, such as the “no” in “Actually no, let’s do the sick call”, negates nothing else.
const negated = /\b(?:not|never|cannot|yet|later)\b|n't\b/;
// A hesitation is a soft boundary. It joins what it separates (“I don’t want to, um, call Morgan”, “I’m not ready, um, to
// call Morgan” are one refusal) unless a retraction follows it: “Call Morgan, um, no” takes the choice back.
const soft = '\u0001';
const hesitation = /(?:\s*[,.…—–]+)?\s*\b(?:u+m+|u+h+|e+r+m*|h+m+|a+h+|you know|i mean)\b\s*(?:[,.…—–]+\s*)?|\s*(?:\.{2,}|…|—|–|\s-\s)\s*/g;
// A clause that breaks off mid-phrase continues in the next one: “I don’t want to, call Morgan”.
const questionClause = /^(?:what|how|which|why|who|where|when|should (?:i|we)|do i|did i|do you think|is it)\b/;
const unfinished = /\b(?:to|want|wanna|gonna|going|really|just|not|never|don't|do not|can't|cannot|won't|will not|i)$/;
/**
 * The turn’s sentences, each split into clauses. A hesitation is not a boundary, a clause that breaks off mid-phrase
 * continues in the next one, and an “or” clause stays with the alternative before it (“Should I stay here, or call
 * Morgan?” is one question). `asking` marks a question: one that starts with a question word, or that ends with “?” and
 * offers alternatives.
 */
function sentences(words: string) {
  return [...words.replace(hesitation, soft).matchAll(/[^.;!?]+[.;!?]*/g)].map(([sentence]) => {
    const parts = sentence.replace(/[.;!?]+$/, '').split(new RegExp(String.raw`(${soft})|[,:]+|\b(?:but|and then)\b`));
    const clauses: string[] = [];
    let afterHesitation = false;
    for (const raw of parts) {
      if (raw === soft) { afterHesitation = true; continue; }
      const part = raw?.trim();
      if (!part) continue;
      const last = clauses.at(-1);
      const joins = unfinished.test(last ?? '') || /^or\b/.test(part) || (afterHesitation && !retraction.test(part));
      if (last !== undefined && joins) clauses[clauses.length - 1] = last + ' ' + part;
      else clauses.push(part);
      afterHesitation = false;
    }
    const lead = clauses.find(clause => !/^(?:actually|okay|ok|so|well|oh|sorry|right|hmm|no|yes|yeah)$/.test(clause)) ?? '';
    const question = /\?\s*$/.test(sentence);
    const asking = questionClause.test(lead) || (question && /\bor\b/.test(sentence));
    return { clauses, asking, question };
  }).filter(sentence => sentence.clauses.length);
}
const switchClause = new RegExp(String.raw`\b${switchTarget}`);
// A choice is a direct request, in the shape wantsToStart accepts: the clause opens with it, after fillers and an optional
// lead such as “let’s” or “can we”. “Call” and “Morgan” elsewhere in a clause (“on the call with Morgan”, “if I call
// Morgan”) are not a choice.
const askLead = String.raw`(?:let's|let us|(?:can|could|may|shall) (?:i|we)|(?:can|could|would|will) you)`;
const requestLead = String.raw`(?:${askLead}|i(?:'d| would) (?:really )?(?:like|prefer|love) to|i(?:'d| would) rather|i (?:just |really )?(?:want|need) to|i wanna|i(?:'m| am) ready to|i(?:'ll| will)|(?:i|we) should)`;
const requestFiller = String.raw`(?:actually|okay|ok|so|now|then|yes|yeah|no|right|alright|all right|please|just|well|oh|i think|maybe)`;
const choiceVerb = String.raw`(?:start|do|try|go back to|back to|switch to|move on to|practi[cs]e|call|talk to)`;
const requestClause = new RegExp(String.raw`^(?:${requestFiller}\s+)*(?:${requestLead}\s+)?(?:(?:now|just|please|go ahead and)\s+)*${choiceVerb}\b.*\b${plannedPractice}\b`);
// After a time preface, an asked request still counts: “Before we finish can we call Morgan?”. Words the learner is
// quoting are not a request: “After I say ‘can we call Morgan’, what happens?”, with or without the quotation marks.
const prefacedRequest = new RegExp(String.raw`^(?:before|after|once|now that|since|while)\b(.*?)\b(${askLead}\b.*)$`);
const quoting = /['"‘’“”]|\b(?:say|says|said|saying|ask|asks|asked|asking|tell|tells|told|hear|hears|heard|mean|means|type|write|use|try)\b/;
function prefaced(clause: string) {
  const [, preface = '', request = ''] = prefacedRequest.exec(clause) ?? [];
  return !quoting.test(preface) && requestClause.test(request);
}
const requests = (clause: string) => requestClause.test(clause) || prefaced(clause);
const stayClause = /\b(?:stay|keep (?:going|practi[cs]ing|playing)) (?:with|as)\b/;
// A self-correction ends a question part-way: “Should I stay here, actually, I’ve changed my mind, call Morgan now.” An
// abandoned question always ends it. A marker such as “actually” ends it only when a fresh request follows in the same
// sentence and the sentence does not still end as a question, so “What should I say, actually, on the call with Morgan.”
// stays a request for words.
const abandoned = /^(?:(?:actually|oh|sorry|okay|ok|no)\s+)*(?:never ?mind|scratch that|forget (?:it|that)|i(?:'ve| have)? changed my mind)\b/;
const correction = /^(?:actually|okay|ok|oh|no|nope|wait)\b/;
// A bare “no”, “wait”, “not yet” or “never mind” takes back a choice made earlier in the same turn.
const retraction = /^(?:(?:actually|oh|sorry|okay|ok)\s+)*(?:no|nope|not yet|not now|wait|never ?mind|scratch that|forget (?:it|that)|i(?:'ve| have)? changed my mind)$/;

/**
 * The student’s last word on switching to the planned practice, clause by clause, so a change of mind counts: “I can’t
 * call Morgan. Actually, I’ve changed my mind. Call Morgan now” chooses, and “Call Morgan, no” declines. A question about
 * it (“What could I say to my supervisor?”, “Should I stay here, or call Morgan?”) is neither: the coach answers, and the
 * student decides. A clause that offers Morgan as one alternative (“stay here or call Morgan”) does not choose it, but a
 * self-correction after the question is read again: “Should I stay here, actually, I’ve changed my mind, call Morgan now.”
 */
function switchIntent(words: string): 'choose' | 'decline' | undefined {
  let intent: 'choose' | 'decline' | undefined;
  for (const { clauses, asking, question } of sentences(words)) {
    let inQuestion = asking;
    for (const [i, clause] of clauses.entries()) {
      if (inQuestion && (abandoned.test(clause) || (!question && correction.test(clause) && clauses.slice(i).some(requests)))) inQuestion = false;
      if (inQuestion) continue;
      if (stayClause.test(clause) || (negated.test(clause) && switchClause.test(clause))) intent = 'decline';
      else if (!questionClause.test(clause) && !/\bor\b/.test(clause) && requests(clause)) intent = 'choose';
      else if (intent === 'choose' && retraction.test(clause)) intent = 'decline';
    }
  }
  return intent;
}

/** “Don’t switch to Morgan yet”, “I can’t call Morgan yet”, “stay with the librarian”: the student keeps their practice. */
export const declinesSwitch = (words: string) => switchIntent(words) === 'decline';

/** A choice to begin the planned practice, from the introduction or the student’s own practice. */
export const wantsPlannedPractice = (words: string) => switchIntent(words) === 'choose';

/** “Hi Morgan, it’s me”: the student has begun the planned call in their own words. */
export function addressesMorgan(words: string) {
  return /^(?:(?:ok|okay|um+|uh+|so|right|alright|yeah|yes)[,.! ]+)*(?:hi|hello|hey)[,.! ]+morgan\b/.test(words);
}

/** `planned` is a role the model may not play: Morgan, or the supervisor Morgan is. The application decides instead. */
export type CoachTag = { kind: 'coach' } | { kind: 'role'; role: string } | { kind: 'planned' };

/** The tag at the start of a coach reply, once it can be decided. Undefined means more text is needed. */
export function parseTag(text: string, final: boolean): { tag: CoachTag; rest: string } | undefined {
  const start = text.trimStart();
  if (!start) return final ? { tag: { kind: 'coach' }, rest: '' } : undefined;
  if (!start.startsWith('[')) return { tag: { kind: 'coach' }, rest: text };
  const close = start.indexOf(']');
  if (close < 0) return start.length > 48 || final ? { tag: { kind: 'coach' }, rest: start.replace(/^\[[^\s]*\s*/, '') } : undefined;
  const label = start.slice(1, close).trim();
  const rest = start.slice(close + 1);
  const role = /^role\s*:\s*(.+)$/i.exec(label)?.[1].replace(/["“”‘’]/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!role) return { tag: { kind: 'coach' }, rest };
  if (plannedCharacter.test(role)) return { tag: { kind: 'planned' }, rest };
  // A bare “coach” would sound like the practice coach, so the role is named apart from it.
  if (/^(?:(?:the|a|an|your|my)\s+)?coach$/i.test(role)) return { tag: { kind: 'role', role: 'the other coach' }, rest };
  return { tag: { kind: 'role', role: /^(?:the|a|an|your|my)\b/i.test(role) ? role : 'the ' + role }, rest };
}

const phraseEnd = /[.!?…]["”’)]*(?=\s)|[,;:—–](?=\s)/;
// A control verb is a claim only when it ends the phrase or acts on the call (“I’ll stop here”, “let me end the
// call”). In a role-play, “I’ll close the library at five” is part of the story.
const sessionObject = String.raw`(?:\s+(?:the|this|our)\s+(?:call|practice|session|rehearsal|conversation|role[- ]?play))?`;
const controlClaim = new RegExp([
  String.raw`\b(?:i(?:'ll| will)|let me|i'm going to|i am going to|we(?:'ll| will)|we're going to|let's)\s+(?:now\s+|just\s+)?(?:end|stop|close|finish|hang up|pause|rewind|restart|start over|wrap up|slow (?:it )?down|speed (?:it )?up|talk (?:more )?slowly)${sessionObject}(?:\s+(?:here|now|there|for (?:now|today)))?(?=\s*(?:[.,!;:—–…]|$))`,
  String.raw`\b(?:i(?:'ll| will)|i've|i have|let me)\s+(?:saved?|keep|kept|record(?:ed)?)\s+(?:this|that|it|the|your)\s+(?:ending|practice|attempt|recap|call)\b`,
  String.raw`\b(?:ending|stopping|closing|finishing|pausing|saving|restarting)\s+(?:the|this|our)\s+(?:call|practice|session|rehearsal|conversation)\b`,
  String.raw`\b(?:the|this|our)\s+(?:call|practice|session|rehearsal)\s+(?:is|has)\s+(?:now\s+)?(?:over|ended|ending|finished|been (?:saved|kept|paused))\b`,
  String.raw`\bhanging up\b`,
].join('|'));
const agreementClaim = /\b(?:(?:we|you)(?:'ve| have)?\s+(?:agreed|decided|settled|confirmed)|(?:it|that)(?:'s| is)\s+(?:agreed|settled|decided|confirmed)|i(?:'ve| have)\s+(?:confirmed|booked|scheduled|noted)|you(?:'re| are)\s+(?:all\s+)?(?:set|booked|confirmed)\s+for)\b/;

/** A phrase that claims an action only the application can take. A question claims nothing. */
export function claimIn(phrase: string, checkAgreement: boolean): 'control' | 'agreement' | undefined {
  const words = phrase.toLowerCase().replace(/[’‘]/g, "'").trim();
  if (/\?["”’)]*$/.test(words)) return;
  if (controlClaim.test(words)) return 'control';
  if (checkAgreement && agreementClaim.test(words)) return 'agreement';
}

export type CoachHooks = {
  /**
   * Called once before any words are released. Returns the lead-in to speak first, undefined to drop the reply, or
   * the application’s words that replace the whole reply, so that none of the model’s words are spoken.
   */
  onTag: (tag: CoachTag) => string | { replace: string } | undefined;
  /** Called when a phrase claims an application action. Returns the scripted words that end the reply instead. */
  onGuard: (claim: 'control' | 'agreement') => string;
  /** Agreements are checked outside the student’s own role-play, where the scene records them. */
  checksAgreement: () => boolean;
};

/**
 * Wrap a model stream for the coach. The tag is resolved before any word is released and never reaches the caller.
 * Words are released one phrase at a time, so a phrase that claims an application action is never spoken.
 * Returns the model’s evidence only when the model stream finished normally.
 */
export async function* coachStream(source: AsyncIterable<TextChunk, MorganResult | void>, hooks: CoachHooks):
    AsyncGenerator<TextChunk, MorganResult | void> {
  const iterator = source[Symbol.asyncIterator]();
  let pending = '';
  let tagged = false;
  try {
    for (let step = await iterator.next(); !step.done; step = await iterator.next()) {
      const chunk = step.value;
      const { runId, attemptId, replyId } = chunk;
      const ref = { runId, attemptId, replyId };
      // The reply starts at its first word, and spacing stays single where the tag or a lead-in met the model’s words.
      pending += tagged && (!pending || /\s$/.test(pending)) ? chunk.text.trimStart() : chunk.text;
      if (!tagged) {
        const parsed = parseTag(pending, chunk.last);
        if (!parsed) continue;
        tagged = true;
        const lead = hooks.onTag(parsed.tag);
        if (lead === undefined) return;
        if (typeof lead === 'object') {
          yield { ...ref, text: lead.replace, last: true };
          return;
        }
        const rest = parsed.rest.trimStart();
        // The lead-in is its own phrase. The model’s words follow it after a space, even when they arrive later.
        pending = lead ? lead + ' ' + rest : rest;
      }
      for (let cut = pending.search(phraseEnd); cut >= 0; cut = pending.search(phraseEnd)) {
        const end = cut + (pending.slice(cut).match(phraseEnd)![0].length);
        const phrase = pending.slice(0, end);
        const claim = claimIn(phrase, hooks.checksAgreement());
        if (claim) {
          yield { ...ref, text: hooks.onGuard(claim), last: true };
          return;
        }
        yield { ...ref, text: phrase, last: false };
        pending = pending.slice(end);
      }
      if (chunk.last) {
        const claim = pending.trim() && claimIn(pending, hooks.checksAgreement());
        yield { ...ref, text: claim ? hooks.onGuard(claim) : pending, last: true };
        const finished = await iterator.next();
        return finished.done ? finished.value : undefined;
      }
    }
  } finally {
    await iterator.return?.();
  }
}

/** The first of these words not yet sent, so that Relay can attribute the reply that speaks them. */
export function freshLine(lines: string[], alreadySent: (text: string) => boolean) {
  return lines.find(line => !alreadySent(line)) ?? lines[0];
}

export const roleLeads = (role: string) => [`I’ll be ${role}.`, `Okay, I’m ${role} now.`, `I’ll play ${role}.`, `Let’s try it. I’m ${role}.`];
export const coachLeads = ['Coach here.', 'Coach again.', 'Back to the coach.', 'Coach speaking.'];
// The application’s words when the model proposes to play Morgan or the supervisor. Each line is distinct, so Relay can
// attribute its playback. The student stays in control: the introduction waits for “start”, the student’s own practice
// keeps its role, and Morgan’s scene carries on.
export const plannedLines = [
  'Morgan plays your shift supervisor, in the planned call. Say “start” when you want Morgan to answer, or tell me who else to practise with.',
  'Your shift supervisor is Morgan’s part, in the planned call. Say “start” for Morgan, or name someone else to practise with.',
  'Only Morgan plays your shift supervisor. Say “start” and Morgan will answer, or name someone else to practise with.',
];
export const sceneLines = [
  'Morgan is already on the call. Answer Morgan when you’re ready, or ask me for words.',
  'Morgan is still on the call. Carry on with Morgan when you’re ready, or ask me for words.',
  'You’re still talking with Morgan. Answer when you’re ready, or ask me for words.',
];
export const stayLines = (role: string) => [
  `We’ll stay with ${role}. Say “call Morgan” when you want the planned practice.`,
  `Still practising with ${role}. Say “call Morgan” when you want the planned practice.`,
  `Okay, ${role} it is. Say “call Morgan” for the planned practice.`,
];
export const controlHints = [
  ' You’re in charge of the call: say stop to end, or give me a moment to pause.',
  ' Say stop whenever you want to end, or give me a moment to pause.',
  ' To end, say stop. To pause, say give me a moment.',
];
export const agreementHints = [
  ' Only you and Morgan can settle that.',
  ' That’s for you and Morgan to settle.',
  ' You and Morgan can settle that together.',
];

/** The kept recap for the student’s own practice. It quotes only the student, never a model summary. */
export function openRecap(role: string, said: string[], alreadySent: (text: string) => boolean) {
  const lead = `Here’s what you kept. You practised with ${role}.`;
  const last = said.at(-1)?.trim();
  if (!last) return `${lead} You hadn’t answered ${role} yet in this try.`;
  const quote = last.length > 120 ? last.slice(0, 120).replace(/\s+\S*$/, '') + '…' : last;
  if (alreadySent(quote)) return `${lead} You spoke in your own words.`;
  return `${lead} The last thing you said was: “${quote}”`;
}
