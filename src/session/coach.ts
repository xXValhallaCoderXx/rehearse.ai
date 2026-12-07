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

// Reading the learner’s turn. Transcripts of the same words differ in commas, full stops, question marks, contractions
// and fillers, so the clauses come from the words as well as the punctuation.

// A hesitation (“um”, “uh”, an ellipsis, a dash) is a pause. A full stop beside it still ends the sentence, unless the
// sentence broke off mid-phrase: “I don’t want to. Um, call Morgan.” is one refusal.
const pause = '\u0001';
const hesitation = /(?:\s*[,.…—–]+)?\s*\b(?:u+m+|u+h+|e+r+m*|h+m+|a+h+|you know|i mean)\b\s*(?:[,.…—–]+\s*)?|\s*(?:\.{2,}|…|—|–|\s-\s)\s*/g;
const boundary = new RegExp(String.raw`([.;!?]+|${pause}|[,:]+|\bbut\b|\band then\b)`);
// A clause that breaks off mid-phrase continues in the next one: “I don’t want to, um, call Morgan”, “Should I, actually,
// call Morgan?”. A trailing “actually” or “really” does not finish it.
const unfinished = /\b(?:to|want|wanna|gonna|going|really|just|not|never|don't|do not|can't|cannot|won't|will not|i|or|and|the|a|an|my|your|of|with|for|at|in|on|about|before|after|once|when|if|since|while)$/;
const trailing = /(?:\s+(?:actually|really|just|honestly|like))+$/;
// An auxiliary that opens a question or a request needs the rest of it, alone or with its subject: “Can, um, I practise
// telling my supervisor?”, “Could um you switch to Morgan?”. After a subject it can be complete: “Yes I can, call Morgan.”
const opener = /^(?:(?:so|okay|ok|well|oh|actually|and|but|then|now)\s+)*(?:can|could|would|will|shall|may|might|should|must|do|does|did|is|are|am|let|let's|let us|how about|what about)(?:\s+(?:i|we|you|me|us))?$/;
// A purpose continues across a comma or a filler: “Could you call Morgan so, uh, I can hear how it goes?”. Elsewhere a
// clause can end in “so”: “I guess so, call Morgan.”
const purposeOpen = (clause: string, next: string) => /\bso(?: that)?$/.test(clause) && /^i (?:can|could|know|learn)\b/.test(next);
const breaksOff = (clause: string) => {
  const core = clause.replace(trailing, '');
  return unfinished.test(core) || opener.test(core);
};
// Words that turn the learner’s turn: a correction, a retraction, an abandoned choice.
const marker = String.raw`(?:actually|okay|ok|no|nope|nah|wait|never ?mind|scratch that|forget (?:it|that)|i(?:'ve| have)? changed my mind)`;
const questionClause = /^(?:what(?! about)|how(?! about)|which|why|who|whose|where|when (?:do|does|did|should|shall|can|could|will|would|is|are|am|was|were|may|might)\b|should (?:i|we)|do (?:i|we)|did (?:i|we)|do you think|is it|is that|am i|are we)\b/;

// What the learner asks for. The clause opens with the request, after fillers and an optional lead, and its verb takes
// the planned practice as its object, at most after a short frame: “call Morgan”, “switch to Morgan”, “start the call with
// Morgan”, “practise telling my supervisor”. A request that only mentions Morgan later is something else: “try saying my
// opening line to Morgan”, “practise being the librarian before I call Morgan”, “on the call with Morgan”.
const filler = String.raw`(?:actually|okay|ok|so|now|then|yes|yeah|no|right|alright|all right|please|just|well|oh|i think|maybe)`;
const adverb = String.raw`(?:(?:now|just|please|actually|really|maybe|then|go ahead and)\s+)*`;
const askLead = String.raw`(?:let's|let us|(?:can|could|may|shall) (?:i|we))`;
const learnerLead = String.raw`(?:${askLead}|let me|i(?:'d| would) (?:really )?(?:like|prefer|love) to|i(?:'d| would) rather|i (?:just |really |actually )?(?:want|need) to|i wanna|i(?:'m| am) ready to|i(?:'ll| will)|(?:i|we) should)`;
const coachLead = String.raw`(?:can|could|would|will) you`;
const learnerVerb = String.raw`(?:start|begin|do|try|go back to|back to|go to|switch to|move on to|(?:talk|speak) (?:to|with)|call|ring|phone|practi[cs]e|rehearse|role[- ]?play|take me to|put me through to)`;
// A verb that leads into the request: “Can I try to call Morgan?”, “Let’s go and call Morgan”.
const leadIn = String.raw`(?:(?:try|go|get|be able) (?:to|and)\s+)?`;
const gerund = String.raw`(?:(?:telling|calling|phoning|ringing|(?:talking|speaking) (?:to|with)|asking|practi[cs]ing)\s+)?`;
const frame = String.raw`(?:(?:it|this|that|(?:the|a|an|another|some|my|our|this|that) (?:(?:phone|practice|sick|planned|prepared|quick|short|new) )?(?:call|practice|scene|role[- ]?play|conversation|one))\s+)?`;
// The planned practice itself. A possessive names someone else (“Morgan’s assistant”), unless it names the call or a way
// to reach her, or no noun follows it: “Morgan’s office”, “Morgan’s phone number”, “the supervisor’s call”, “Let’s do
// Morgan’s now”. A person named after those is someone else too: “Morgan’s office manager”.
const ownNoun = String.raw`(?:phone|number|mobile|cell(?:phone)?|line|office|desk|voicemail|call|practice|scene|role[- ]?play|conversation|exercise|part|turn|bit|one)`;
const possessedEnd = String.raw`(?:now|please|again|first|today|then|instead|for|so|with|too|and|or|but|yet|later|right|as|to|if|when|while|because|cos|since|until|till|before|after|actually|okay|ok|maybe|just|thanks|thank)`;
const ownPerson = String.raw`(?:manager|assistant|receptionist|secretary|colleague|co-?worker|boss|supervisor|team|staff|friend|partner|deputy|replacement|cover|admin|pa|intern|director|owner|worker|people|person|guy|lady|man|woman|helper|cleaner|wife|husband|son|daughter|kids?|mum|mom|dad|mother|father|brother|sister|family|neighbou?r)`;
const possessed = String.raw`'s(?:(?=\s*$|\s*[^\w\s']|\s+${possessedEnd}\b)|(?:\s+${ownNoun}\b)+(?!\s+${ownNoun}\b)(?!\s+${ownPerson}\b))`;
const target = String.raw`${plannedPractice}(?:(?!'s\b)\b|(?=${possessed}))`;
const object = String.raw`${frame}(?:(?:with|to)\s+)?${target}`;
const sickCall = String.raw`(?:call|ring|phone) in sick (?:to|with) ${target}`;
const suggestion = String.raw`(?:how|what) about (?:(?:we|i)\s+${adverb}${learnerVerb}|calling|phoning|ringing|trying|doing|starting|switching to|going back to|moving on to|practi[cs]ing|(?:talking|speaking) (?:to|with))\s+${gerund}${object}`;
// “Can I have a go with Morgan?”, “Can we have a quick call with my supervisor?”.
const haveA = String.raw`have (?:a|another) (?:(?:quick|short|practice) )?(?:go|try|turn|chat|call|practice|conversation|role[- ]?play) (?:with|to|at) (?:calling\s+)?${target}`;
// After a lead-in, telling or reaching Morgan is the planned call too: “Can I try to tell Morgan?”.
const triedTarget = String.raw`(?:try|go|be able) (?:to|and)\s+(?:tell|get to)\s+${target}`;
const learnerRequest = new RegExp(String.raw`^(?:${filler}\s+)*(?:${suggestion}|(?:${learnerLead}\s+)?${adverb}(?:${triedTarget}|${leadIn}(?:${learnerVerb}\s+(?:again\s+)?${gerund}${object}|${sickCall}|${haveA})))`);
// Asked of the coach, the verb says what the coach would do. A switch counts, and “for me” after it is only polite:
// “Could you switch to Morgan for me?”, “Can you call Morgan for me?”. Doing the practice counts too (“Could you do the
// sick call?”, “Can you be Morgan?”), unless the learner wants it done in their place: “…for me”, “…so I can hear”. A
// request to say or show something is a request for words: “Could you try saying my opening line to Morgan for me?”.
const switchVerb = String.raw`(?:start|begin|go back to|back to|go to|switch to|move on to|take me to|put me through to|connect me (?:to|with)|call|ring|phone)`;
const jointVerb = String.raw`(?:do|try|practi[cs]e|rehearse|role[- ]?play|start|begin|(?:talk|speak) (?:to|with))`;
const playVerb = String.raw`(?:be|play|act as|pretend to be)`;
// Who is to speak. The learner wants an example, and the coach gives it, when they ask to be shown, to hear or watch it
// done, or to know what to say: “…so I can hear how it goes”, “…to show me what to say”, “…as an example”, “…while I
// listen”. Morgan speaks when the learner answers her themselves (“…so I can listen to her question and answer it
// myself”), or wants to hear her: “…so I can hear her question”.
const myAnswer = String.raw`(?:then )?(?:i(?:'ll|'d)? (?:can |could |will |would )?)?(?:try to )?(?:answer|respond|reply)\b`;
const ownAnswer = String.raw`\band ${myAnswer}`;
// When the learner hears the coach act (“…so I can hear you ask and answer the questions”), an answer without its own
// subject is the coach’s too. Only the learner’s own words make it theirs: “…and I’ll answer”, “…and answer them myself”.
// The coach acts when a verb follows “you” and isn’t aimed at the learner. In “…so I can listen to you and answer your
// questions” and “…so I can hear you ask me questions and answer them”, the learner answers.
const learnerAnswer = String.raw`(?:\band (?:then )?i(?:'ll|'d)? (?:can |could |will |would )?(?:try to )?(?:answer|respond|reply)\b|\b(?:answer|respond|reply)\b.*\bmyself\b)`;
// A comma or “and then” ends a clause, so the answer can be the next one: “…so I can hear her question and then answer
// it”, “…so I can listen, and I’ll reply”.
const answerNext = new RegExp(String.raw`^(?:and )?${myAnswer}`);
// Morgan answering the coach is part of the example: “…so I can hear her answer you”, “…what she says to you”.
const toYou = String.raw`(?:'d|\s+(?:would|will|might|could|can))?(?:\s+[a-z]+)?\s+(?:to\s+|with\s+)?you\b(?!\s+know\b)`;
const observe = String.raw`(?:(?:hear|listen(?: to)?)(?!\s+(?:to\s+)?(?:her|morgan|what she|how she)\b(?!${toYou}))|watch|copy|see (?:how (?:it's|it is|it goes|you|to)|what (?:to say|you say))|(?:know|learn) (?:what|how) to)`;
const observer = String.raw`(?:so (?:that )?i (?:can |could )?|for me to |while i |and i(?:'ll| will) (?:just )?|(?:and )?let me )`;
// A speaker the learner names comes first: “…ask me a question and answer it for me”, “…answer it yourself”.
const coachAnswer = String.raw`\b(?:answer|respond|reply)\b(?:\s+[\w']+){0,3}?\s+(?:for me|yourself)\b(?!\s+to\b)`;
// The learner’s own answer, coordinated with listening: “…listen to you and answer your questions”.
const coordinatedAnswer = String.raw`\s+and (?:then )?(?:try to )?(?:answer|respond|reply)\b`;
// Two speakers the learner asks to hear: “…hear you and Morgan ask and answer each other’s questions”, “…you and my
// supervisor…”.
const morganNamed = String.raw`(?:her|morgan|(?:my|the|your) (?:shift )?(?:supervisor|boss))`;
const bothSpeak = String.raw`(?:you and ${morganNamed}|${morganNamed} and you|you two|you both|both of you|the two of you)`;
const coachActs = String.raw`(?:hear|listen to|watch) (?:${bothSpeak}\b(?!${coordinatedAnswer}(?!.*${coachAnswer}))|you\b(?!\s+and\b(?!.*${coachAnswer})))(?!\s+[a-z]+\s+(?:to\s+|with\s+)?me\b(?!.*${coachAnswer}))`;
const listening = String.raw`${observer}(?:${coachActs}(?!.*${learnerAnswer})|${observe}\b(?!.*${ownAnswer}))`;
const example = String.raw`(?:(?:as|for) an? |(?:to )?give me an? )(?:example|demo|demonstration)`;
const inMyPlaceCue = String.raw`(?:(?:instead of me|(?:to|and) show me|${example})\b|${listening})`;
const inMyPlace = String.raw`\b${inMyPlaceCue}`;
// Every coach request checks for it, a role too: “Could you try to be Morgan to show me what to say?” asks for an example.
const coachRequest = new RegExp(String.raw`^(?:${filler}\s+)*${coachLead}\s+${adverb}${leadIn}(?:${switchVerb}\s+(?:again\s+)?${object}(?!.*${inMyPlace})|(?:${jointVerb}\s+(?:again\s+)?${gerund}${object}|${haveA})(?!.*(?:\bfor me\b|${inMyPlace}))|${playVerb}\s+${target}(?!.*${inMyPlace}))`);
// A purpose or a beneficiary after a request belongs to it, after a comma or a full stop too: “Could you call Morgan, so
// I can hear how it goes?”, “Could you do the sick call? For me?”.
// “For me” on its own, though: in “Can you talk to Morgan? For me it’s the hardest one” it starts a remark.
const purpose = new RegExp(String.raw`^(?:(?:for me|instead of me)(?: (?:please|thanks|now))?$|so (?:that )?i (?:can|could)\b|${inMyPlaceCue})`);
// After a time preface, an asked request still counts: “Before we’re done can we call Morgan?”, “After I say goodbye can
// we call Morgan?”. Words the learner is quoting do not: the request then sits right after “say”, “ask” or the like, or
// after an opening quotation mark. “After I say ‘can we call Morgan’, what happens?” is a question for the coach.
const preface = String.raw`(?:before|after|once|now that|since|while|when|as soon as|if)`;
const prefacedRequest = new RegExp(String.raw`^${preface}\b(.*?)\s((?:${askLead}|${coachLead})\b.*)$`);
// A reporting verb, with the person it is said to (“ask her”), right before the request. A finished use is not quoting:
// “After I say goodbye can we call Morgan?”.
const reporting = String.raw`(?:say|says|said|saying|ask|asks|asked|asking|tell|tells|told|telling|hear|hears|heard|mean|means|meant)`;
const reported = String.raw`\b${reporting}(?:\s+(?:him|her|them|you|me|morgan|the librarian|my (?:boss|supervisor)))?(?:\s+(?:something like|like))?`;
const quotes = new RegExp(String.raw`(?:${reported}|(?:^|\s)['"‘“])\s*['"‘“]?\s*$`);
// The same lead-in before a comma: “After I say, can we call Morgan, what happens?”.
const quotesNext = new RegExp(String.raw`^(?:${preface}|what if)\b.*${reported}\s*['"‘“]?$`);
function prefaced(clause: string) {
  const [, lead = '', request = ''] = prefacedRequest.exec(clause) ?? [];
  return !quotes.test(lead) && (learnerRequest.test(request) || coachRequest.test(request));
}
const requests = (clause: string) => learnerRequest.test(clause) || coachRequest.test(clause) || prefaced(clause);
// Words that can start a clause of their own. After a pause anything else continues the clause: “I’m not ready, um, to
// call Morgan”, “Call Morgan, um, now”.
const starts = String.raw`(?:${marker}|${learnerLead}|${coachLead}|${learnerVerb}|how about|what about|what|how|why|which|who|where|when|if|should|do|does|did|is|are|not|never|don't|do not|stay|keep|i|we|you)`;
const starter = new RegExp(String.raw`^${starts}\b`);
// After a pause, hearing still needs the people heard: “…so I can hear, uh, you ask me a question and answer it myself”.
const hearingOpen = (clause: string, next: string) => /\b(?:hear|watch)$/.test(clause) && /^(?:you|her|morgan|both|the two)\b/.test(next);
// These words start a new clause even without a comma (“Should I stay here actually call Morgan”, “Call Morgan no”), and so
// does a new clause after an abandoned one (“…I’ve changed my mind call Morgan now”). “Never mind Morgan” stays one clause.
const markerSplit = new RegExp(String.raw`\s+(?=${marker}\b)|(?<=\b(?:changed my mind|never ?mind|scratch that|forget (?:it|that)))\s+(?=${starts}\b)`);

type Sentence = { clauses: string[]; question: boolean };
/**
 * The turn’s sentences, each split into clauses. A pause joins what it separates unless a new clause starts after it, a
 * clause that breaks off mid-phrase continues in the next one, and an “or” clause stays with the alternative before it
 * (“Should I stay here, or call Morgan?” is one question). `asking` marks a question: one that starts with a question
 * word, or that ends with “?” and offers alternatives.
 */
function sentences(words: string) {
  const text = words.replace(hesitation, found => (/(?<!\.)\.(?!\.)/.test(found) ? '. ' : ' ') + pause + ' ');
  const built: Sentence[] = [];
  let current: Sentence | undefined;
  let edge: 'sentence' | 'clause' = 'sentence';
  let paused = false;
  for (const [i, piece] of text.split(boundary).entries()) {
    if (i % 2) {
      if (piece === pause) paused = true;
      else if (/^[.;!?]+$/.test(piece)) {
        if (current) current.question = piece.includes('?');
        edge = 'sentence';
      }
      continue;
    }
    for (const segment of piece.split(markerSplit).map(part => part.trim()).filter(Boolean)) {
      const last = current?.clauses.at(-1);
      const open = last !== undefined && (breaksOff(last) || purposeOpen(last, segment));
      if (!current || last === undefined || (edge === 'sentence' && !(paused && open))) {
        current = { clauses: [segment], question: false };
        built.push(current);
      } else if (open || /^or\b/.test(segment) || (paused && edge !== 'sentence' && (!starter.test(segment) || hearingOpen(last, segment)))) {
        current.clauses[current.clauses.length - 1] = last + ' ' + segment;
      } else {
        current.clauses.push(segment);
      }
      edge = 'clause';
      paused = false;
    }
  }
  return built.map(({ clauses, question }) => {
    const lead = clauses.find(clause => !/^(?:actually|okay|ok|so|well|oh|sorry|right|hmm|no|yes|yeah)$/.test(clause)) ?? '';
    const asking = questionClause.test(lead) || (question && clauses.some(clause => /\bor\b/.test(clause)));
    return { clauses, asking, question };
  });
}
// A refusal: a negation that governs the switch (“I’m not ready to call Morgan”, “Don’t switch to Morgan”), or the switch
// put off (“Morgan later”, “Call Morgan not yet”). A negation after Morgan is about something else: “Call Morgan, not
// the librarian”.
const declineClause = new RegExp(String.raw`(?:\b(?:not|never|cannot)\b|n't\b).*\b${switchTarget}|\b${switchTarget}\b.*\b(?:yet|later)\b`);
const stayClause = /\b(?:stay|keep (?:going|practi[cs]ing|playing)) (?:with|as)\b/;
// A self-correction ends a question part-way: “Should I stay here, actually, I’ve changed my mind, call Morgan now.” An
// abandoned question always ends it. A marker such as “actually” ends it only when a fresh request follows in the same
// sentence and the sentence does not still end as a question, so “What should I say, actually, on the call with Morgan.”
// stays a request for words.
const abandoned = /^(?:(?:actually|oh|sorry|okay|ok|no)\s+)*(?:never ?mind|scratch that|forget (?:it|that)|i(?:'ve| have)? changed my mind)\b/;
const correction = /^(?:actually|okay|ok|oh|no|nope|wait)\b/;
// A bare “no”, “wait”, “not yet” or “never mind”, alone or in a row, takes back a choice made earlier in the same turn.
const taken = String.raw`(?:no|nope|nah|not yet|not now|wait|never ?mind|scratch that|forget (?:it|that)|i(?:'ve| have)? changed my mind)`;
const retraction = new RegExp(String.raw`^(?:(?:actually|oh|sorry|okay|ok)\s+)*${taken}(?:\s+${taken})*(?:\s+(?:now|then|thanks|thank you|please|sorry))*$`);

/**
 * The student’s last word on switching to the planned practice, clause by clause, so a change of mind counts: “I can’t
 * call Morgan. Actually, I’ve changed my mind. Call Morgan now” chooses, and “Call Morgan, no” declines. A question about
 * it (“What could I say to my supervisor?”, “Should I stay here, or call Morgan?”) is neither: the coach answers, and the
 * student decides. A clause that offers Morgan as one alternative (“stay here or call Morgan”) does not choose it, but a
 * self-correction after the question is read again: “Should I stay here, actually, I’ve changed my mind, call Morgan now.”
 */
function switchIntent(words: string): 'choose' | 'decline' | undefined {
  let intent: 'choose' | 'decline' | undefined;
  const turn = sentences(words);
  for (const [n, { clauses, asking, question }] of turn.entries()) {
    let inQuestion = asking;
    let quoted = false;
    for (const [i, clause] of clauses.entries()) {
      const isQuoted = quoted;
      quoted = quotesNext.test(clause);
      if (isQuoted) continue;
      // The request with its purpose and the learner’s own answer, when they follow it.
      const [next = '', after = ''] = [...clauses.slice(i + 1), ...turn.slice(n + 1).flatMap(later => later.clauses)];
      const purposed = purpose.test(next) ? `${clause} ${next}` : clause;
      const answer = purposed === clause ? next : after;
      const asked = answerNext.test(answer) ? `${purposed} and ${answer.replace(/^and /, '')}` : purposed;
      if (inQuestion && (abandoned.test(clause) || (!question && correction.test(clause) && clauses.slice(i).some(requests)))) inQuestion = false;
      if (inQuestion) continue;
      if (stayClause.test(clause) || declineClause.test(clause)) intent = 'decline';
      else if (!questionClause.test(clause) && !/\bor\b/.test(clause) && requests(asked)) intent = 'choose';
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
  // Quotation marks go; an apostrophe inside a word stays, so “Morgan’s assistant” is still named for Morgan.
  const role = /^role\s*:\s*(.+)$/i.exec(label)?.[1].replace(/[‘’]/g, "'").replace(/["“”]|(?<!\w)'|'(?!\w)/g, '').replace(/\s+/g, ' ').trim().slice(0, 40);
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
