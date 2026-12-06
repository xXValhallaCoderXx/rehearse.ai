import type { Decision, Preferences } from './contract.ts';

// Provisional experiment script, pending the REH-1 read-aloud.
export const greeting = 'I’m your practice coach. This is an AI rehearsal for calling in sick. ' +
  'You can ask for an example or start with Morgan now. Say repeat, ask for extra thinking time, or say stop at any point.';
export const checkpointLine =
  'Thanks for letting me know. I’ll mark you out today. Could you check in later about tomorrow’s shift?';
export const offer = { time: 'four o’clock', text: 'Could you check in at four o’clock?', throughText: 'Could you check in at four' };
/** Alternative offer wordings that Relay can attribute separately from earlier replies. */
export const freshOffers = [
  { text: 'Would four o’clock work for your check-in?', throughText: 'Would four' },
  { text: 'Can we plan on a call at four o’clock?', throughText: 'Can we plan on a call at four' },
  { text: 'Does checking in at four o’clock work for you?', throughText: 'Does checking in at four' },
];
export const reflection = 'Coach here. What did you and Morgan decide? You can keep this ending or try again.';
export const clarify = 'Would you like to choose a check-in time, or leave tomorrow open?';
const openExplanation = 'Leaving tomorrow open would mean deciding about the shift later, without setting a check-in time now.';
const timeExplanation = 'Choosing a check-in time means we’d talk then about tomorrow’s shift.';

export function recapWording(decision?: Decision | null) {
  if (decision?.outcome === 'agreed') return `You agreed to check in at ${decision.time}.`;
  return decision?.outcome === 'deferred' ? 'Tomorrow is open.' : 'I couldn’t confirm a check-in time.';
}

export function readback(decision?: Decision) {
  if (decision?.outcome === 'agreed') return `We agreed to check in at ${decision.time}.`;
  return decision?.outcome === 'deferred' ? 'We left tomorrow open.' : 'We haven’t agreed on a check-in time.';
}

/** Relay reports words without a reply ID. Give a repeated acceptance fresh words through the time. */
export function acceptance(time: string, alreadySent: (text: string) => boolean) {
  const shortTime = time.replace(' o’clock', '');
  const lines = [`Yes, ${shortTime} works`, `I’ll expect your call at ${time}`, `Agreed, we’ll talk at ${time}`,
    `That works for me. Call me at ${time}`];
  const fresh = lines.find(line => !alreadySent(line));
  if (fresh) return fresh;
  for (let number = lines.length + 1; ; number++) {
    const line = `For readback number ${number}, I can confirm ${time}`;
    if (!alreadySent(line)) return line;
  }
}

export const normalize = (words: string) => words.toLowerCase().replace(/[’‘]/g, "'").trim();
const sessionNoun = /(?:the |this |our |my )?(?:(?:practice|rehearsal|phone) )?(?:call|practice|rehearsal|session|exercise|conversation|role[- ]?play)/;
const sessionTarget = new RegExp(`(?:${sessionNoun.source}|this|it)`);
const requestTo = /^(?:(?:please|just|coach|morgan|i think|(?:can|could|may) (?:we|i|you)|would you|shall we|let's|let us|i (?:wanna|(?:want|need|have) to)|i(?:'ve| have) got to|i(?:'d| would) (?:like|prefer) to|i(?:'d| would) rather|i(?:'m| am) (?:ready|going) to|is it (?:ok(?:ay)?|alright|all right|fine) if (?:i|we)|(?:do|would) you mind if (?:i|we)|why (?:don't|do not) (?:we|i)|why not)\s+)*/;
const exitAction = new RegExp(`^(?:(?:stop|quit|finish|exit|end)(?: (?:${sessionTarget.source}|practicing|rehearsing|doing this))?|leave ${sessionNoun.source}|(?:cancel|close) ${sessionTarget.source}|hang up(?: (?:on )?(?:the phone|${sessionTarget.source}))?|wrap (?:this up|it up|up)|call it (?:a day|quits))$`);
const declineToContinue = new RegExp(`^i(?:(?: don't| do not| no longer) (?:want|wish) to|(?:'d| would) (?:rather not|prefer not to)| can't| cannot) (?:(?:continue|keep going|go on|carry on|keep (?:practicing|doing this)|practice)(?: (?:with )?${sessionTarget.source})?(?: (?:any ?more|any longer))?|do this (?:any ?more|any longer))$`);
const finished = new RegExp(`^(?:(?:i'm|i am|we're|we are) (?:all )?(?:done|finished)(?: (?:with )?${sessionTarget.source})?|(?:(?:that's|that is) enough|(?:i've|i have) had enough)(?: (?:of )?${sessionTarget.source})?|i (?:need|have) to go|(?:i'm|i am) hanging up|no more|goodbye|bye)$`);
/** A clause without its courtesy words, as the exit check reads it. */
const requestIn = (clause: string) => clause.trim().replace(/^(?:(?:okay|ok|actually|sorry|please|thanks|thank you)\s+)+/, '')
  .replace(/(?:\s+(?:right now|for now|for today|now|here|there|please|thanks|thank you))+$/, '').trim();
/** A complete statement that the learner wants to leave (“I don’t want to continue”, “I’m done”). */
const refusal = (request: string) => declineToContinue.test(request) || finished.test(request);
const pauseAfterStop = /\bstop\s*[,—–-]?\s*(?:just )?(?:(?:(?:for|give me|i need) )?(?:a|one) (?:moment|sec(?:ond)?|minute)\b|(?:and |so )?(?:let me|i (?:can|need to)) (?:think|catch my breath)\b)/;

// “If you don’t mind” softens a request. It does not make the request hypothetical.
const politeCondition = /^\s*(?:(?:okay|ok|actually|sorry|so)[, ]+)?if (?:you (?:don't|do not|wouldn't|would not) mind|(?:that's|that is|it's|it is) (?:ok(?:ay)?|alright|all right|fine)(?: with you)?|possible|you (?:can|could|would|please)(?![\w'])|it's not too much trouble)\b[, ]*/;
// A question about the controls (“what's the difference between pause and stop?”) asks for information.
const infoQuestion = /^\s*(?:(?:okay|ok|actually|sorry|so|um+|uh+|wait)[, ]+)*(?:what|which|how(?! about)|why(?! (?:don't|do not) (?:we|i)| not)|where|who)\b/;
const controlName = /(?:stop(?! by\b)|pause|rewind|try again|start over|thinking time|extra time|controls?|commands?)/;
const controlsLead = /^(?:(?:okay|ok|sorry|so|coach|um+|uh+)[, ]+)*(?:what|which|how|(?:can|could) you (?:explain|tell me)|explain|if i say|(?:should|do|can) i say)\b/;
const mentionsControl = new RegExp(`\\b${controlName.source}\\b`);
// A phrase the learner asks about (“what does ‘I need to go’ mean?”, “between pause and I’m done”), read as the exit check reads it.
function namedExit(question: string) {
  return question.split(/\s*(?:[,;:—–"“”]+|\b(?:and|or|between|(?:if|when) i say|say|saying|said)\b)\s*/)
    .map(part => requestIn(part.replace(/[.!?…]+$/, '').replace(/^(?:(?:what|how) )?(?:does|do|would|will|did)\s+/, '')
      .replace(/\s+(?:mean|means|meant|do|does|work|works)$/, '')))
    // A bare verb (“start and end”) is part of another question. “Stop” itself is already a control.
    .find(phrase => phrase && (refusal(phrase) || (/\s/.test(phrase.replace(requestTo, '')) && exitAction.test(phrase.replace(requestTo, '')))));
}
/** The coach answers this as a question about the call controls (“can you explain pause and stop?”) or an exit phrase. */
const asksAboutControls = (words: string) => controlsLead.test(words) && (mentionsControl.test(words) || !!namedExit(words));
// A list of controls (“pause, rewind, and stop”) continues the question that names them.
const endsWithControl = new RegExp(`\\b${controlName.source}$`);
const controlList = new RegExp(`^(?:(?:and|or) )?(?:the )?${controlName.source}(?: (?:and|or) (?:the )?${controlName.source})*$`);
// Discourse words and a vocative can open a question (“coach, can you explain…”). They are not the question.
const questionOpener = /^(?:(?:okay|ok|actually|sorry|so|coach|morgan|um+|uh+|wait)[, ]+)+/;
// A request for an explanation can coordinate another request (“can you explain the controls and stop the call?”).
// In a wh-question a coordinated verb stays in the question (“how do I pause and stop the call?”), and so it
// does when the explanation asked for is itself a how-question (“can you explain how to pause and stop the call?”).
const explanationRequest = /^(?:(?:can|could|would) you (?:please )?(?:explain|tell me)|(?:please )?(?:explain|tell me))\b(?! (?:to me )?how\b)/;
// A complete refusal has its own subject, so it cannot be a second verb in the question. It stays in the question
// only when the question has made it a condition (“what happens if I say pause and I don’t want to continue?”).
const condition = /\b(?:if|when|whenever|once|in case|unless)\b/;
// “Between” waits for a second term after a single term (“between pause”). A pair or set that is the whole term
// (“between the two controls”, “between them”, “between the controls”) or an interval (“the pause between turns”) already
// names everything compared. Words after the set name its members (“between the two phrases pause and I’m done”), and a
// bare plural can be a first term (“between pauses and stops”), so both still wait.
const determiner = /(?:the|these|those|my|your|its|their|our)\s+/;
const comparedSet = new RegExp(`^(?:${determiner.source})?(?:(?:two|both|all|each|several|various|different)(?:\\s+\\w+)?|them|us|these|those)$|^${determiner.source}\\w+s$|^(?:turns|tries|attempts|calls|sessions|sentences|words|questions|replies|answers)$`);
// A pair named after a comma (“between the two phrases, pause and I’m done”) holds the members being compared. Anything
// else after the comma (“…the two phrases, just stop the call”) is a separate request.
const phraseSet = new RegExp(`^(?:${determiner.source})?(?:(?:two|both|all|several|different)\\s+)?(?:phrases|words|sayings|expressions)$`);
const comparedTerm = (asked: string) => /\bbetween\s+(.+)$/.exec(asked)?.[1].trim();
function opensComparison(asked: string) {
  const term = comparedTerm(asked);
  return !!term && !comparedSet.test(term);
}
// A request addressed to the listener (“please stop the call”, “can you end it”) is never a compared phrase.
const addressedRequest = (segment: string) => /^(?:please|(?:can|could|would|will) you)\b/.test(segment) || /\bplease$/.test(segment);
// A phrase in a named pair. “Just” or “actually” opens a new clause (“…the two phrases, just stop the call”), unless the
// words are themselves a pause request named as a phrase (“just a moment”).
const pairMember = (segment: string) => !addressedRequest(segment) &&
  (!/^(?:just|actually|okay|ok|so|sorry|now|well|anyway|i mean)\b/.test(segment) || holdRequested(segment));
// The pair is joined by “and”, with or without a comma before it (“stop and pause”, “stop, and pause”).
const pairJoin = (join?: string) => /^(?:[,—–]+\s*)?and$/.test(join ?? '');

/**
 * The words after a question that form a separate request, or ''. The question runs through any list of
 * the controls it names, and through the second term of a comparison (“between pause and I’m done”). A comma
 * or dash ends it, and so does a coordinated request that is explicit (“and please stop the call”), a complete
 * refusal (“but I don’t want to continue”), or that follows a request for an explanation.
 */
function afterQuestion(sentence: string) {
  const question = sentence.trim().replace(questionOpener, '');
  // Odd indices hold the comma or dash before each segment, or undefined after a bare “and” or “but”.
  const separator = /\s*([,—–]+)\s*(?:(?:and|but)(?: then)?\s+)?|\s+(?:and|but)(?: then)?\s+/;
  const parts = question.split(separator);
  const joins = [...question.matchAll(new RegExp(separator, 'g'))].map(match => match[0].trim());
  const coordinatesRequests = explanationRequest.test(question);
  let asked = parts[0];
  // “Between X” still needs its second term. A list of controls after it supplies one.
  let comparing = opensComparison(asked);
  // True while the second phrase of a pair named after a comma is still to come.
  let listing = false;
  for (let i = 2; i < parts.length; i += 2) {
    const segment = parts[i];
    if (endsWithControl.test(asked) && controlList.test(segment)) {
      asked += ' ' + segment;
      // A list of controls completes the comparison, including a pair named after a comma (“the two words, stop and pause”).
      comparing = listing = false;
      continue;
    }
    // The words compared with a control are asked about, not said, so “I’m done”, “goodbye” or “I need to go” here is no
    // exit. Only a bare “and” joins the second term, and a request to the listener (“and please stop the call”) is never one.
    const explicitRequest = segment.replace(requestTo, '') !== segment || /\bplease$/.test(segment);
    const namesPair = i + 2 < parts.length && pairJoin(joins[i / 2]) && pairMember(segment) && pairMember(parts[i + 2]);
    if (!comparing && /^[,—–]+$/.test(joins[i / 2 - 1]) && phraseSet.test(comparedTerm(asked) ?? '') && namesPair) {
      asked += ', ' + segment;
      comparing = listing = true;
      continue;
    }
    if (listing ? pairJoin(joins[i / 2 - 1]) :
        comparing && parts[i - 1] === undefined && /^(?:and)(?: then)?$/.test(joins[i / 2 - 1]) && !addressedRequest(segment)) {
      asked += ' and ' + segment;
      comparing = listing = false;
      continue;
    }
    const explicit = explicitRequest || (refusal(requestIn(segment)) && !condition.test(asked));
    if (parts[i - 1] || coordinatesRequests || explicit) return parts.filter((_, j) => j >= i && j % 2 === 0).join(', ');
    asked += ' ' + segment;
  }
  return '';
}

function exitIntent(words: string) {
  let stop: boolean | undefined;
  const sentences = normalize(words).replace(/\.{2,}|…/g, ' ').replace(/\s+/g, ' ').split(/[.!?;]+/);
  for (let sentence of sentences) {
    sentence = sentence.replace(politeCondition, '');
    // A hypothetical instruction or a request for thinking time can contain a bare “stop.”
    if (/^\s*(?:(?:okay|actually|sorry)[, ]+)?(?:if|when|what if|suppose|let's say)\b/.test(sentence)) {
      stop ??= false;
      continue;
    }
    // Help comes before exit. A question the coach answers about the controls never ends the call.
    if (infoQuestion.test(sentence) || asksAboutControls(sentence.trim())) {
      // A separate request can follow the question in the same sentence.
      stop ??= false;
      sentence = afterQuestion(sentence);
      if (!sentence) continue;
    }
    const clauses = sentence.replace(pauseAfterStop, () => { stop ??= false; return ' '; })
      .replace(/\b(don't|do not|never)\s*[,—–-]\s*/g, '$1 ')
      .split(/\s*(?:[,—–]+|\b(?:and|but|because)\b|\s+(?=i(?:'m| am) (?:not comfortable|uncomfortable|overwhelmed)))\s*/);
    for (const clause of clauses) {
      const request = requestIn(clause);
      const action = request.replace(requestTo, '');
      const negation = /^(?:don't|do not|never|i (?:don't|do not) (?:want|need) to|i (?:can't|cannot|shouldn't|should not)) (.+)$/.exec(action);
      if (negation && exitAction.test(negation[1])) stop = false;
      else if (exitAction.test(action) || refusal(request)) stop = true;
    }
  }
  return stop;
}

export function stopRequested(words: string, fragment = '', choosingEnding = false) {
  // In reflection “I’m done, keep it” chooses the recap. Explicit “stop” is never a keep preamble.
  if (choosingEnding && keepRequested(normalize(words))) return false;
  // An earlier final can supply the negation (“please don’t … stop”) or the request
  // (“I don’t want to … continue”). An unrelated fragment still allows an independent exit.
  return ((fragment ? exitIntent(fragment + ' ' + words) : undefined) ?? exitIntent(words)) === true;
}

/** A pending “please don’t” still qualifies the next control, even across two Relay finals. */
export function joinControlFragment(words: string, fragment: string) {
  const prefix = normalize(fragment);
  return /\b(?:don't|do not|never|can't|cannot|(?:don't|do not) (?:want|need) to)$/.test(prefix)
    ? prefix + ' ' + words : words;
}

const moment = /(?:a|one) (?:sec(?:ond)?|moment|minute)/;
const hold = new RegExp(`^(?:(?:please|sorry|okay|um+|uh+|hm+|i heard you|(?:can|could) you)[, ]+)*(?:(?:hold|hang) on(?: ${moment.source})?|(?:just )?${moment.source}|(?:give me|i need|(?:can|could|may) i have) ${moment.source}(?: to (?:think|answer))?|let me think(?: about (?:it|that)| it over| (?:for )?${moment.source})?|wait(?: ${moment.source})?|bear with me|pause)(?:[, ]+please)?[.!?… ]*$`);
const temporaryStop = new RegExp(`^(?:(?:please|can you|could you)[, ]+)*${pauseAfterStop.source}(?: (?:to think|so i can think))?(?:[, ]+please)?[.!?…]*$`);
export const holdRequested = (s: string) => hold.test(s) || temporaryStop.test(s);

// A pause with the reason the learner is stepping away: “Hold on, I need to find my card”, “Hold on. Need to find my
// card”, “Wait, someone’s at the door”, or the reason first. The reason must be about something away from the call, so
// “Wait, I need to check in at five”, “Hold on, can I change that to five?” and “I had to wait for the bus” stay ordinary
// turns. The whole turn must be the pause: in “Wait, I need to check my schedule. Actually, yes, four works” the learner
// has already come back with an answer, which the scene must hear.
const holdWord = `(?:(?:hold|hang) on(?: ${moment.source})?|(?:just )?${moment.source}|wait(?: ${moment.source})?|one sec|bear with me)`;
const awayObject = String.raw`(?:my|the|a|an|some|something|someone|it|that|this)\b`;
// The rest of the reason’s sentence. A comma may add detail (“…my card, it’s in my bag”); a new sentence is a new turn.
const reasonRest = String.raw`[^.?!;:…]*`;
const awayReason = [
  String.raw`(?:(?:(?:i|i'll|i will|i've) )?(?:just )?(?:(?:need|have|got|'ve got|want) to|gotta) |let me (?:just )?|(?:i(?:'m| am) )?(?:just )?(?:going to|gonna) )` +
    String.raw`(?:(?:find|grab|get|check|look for|answer|open|close|pick up|turn (?:off|down)|charge|deal with|sort out) ${awayObject}${reasonRest}|think(?: about (?:it|that|this))?)`,
  String.raw`(?:i(?:'m| am) )?(?:looking|searching) for ${awayObject}${reasonRest}`,
  String.raw`(?:i )?(?:can't|cannot) find ${awayObject}${reasonRest}`,
  String.raw`(?:(?:someone|somebody)(?:'s| is)?|there(?:'s| is) (?:someone|somebody)) (?:at the door|knocking|here|calling me|talking to me)`,
  String.raw`(?:the|my) (?:door(?:bell)?|phone|bell|dog|cat|kettle|baby|bus|train|mum|mom|dad|brother|sister)(?:'s| is)? (?:ringing|here|going off|knocking|barking|crying|calling me|boiling)`,
].join('|');
const pauseLead = String.raw`^(?:(?:sorry|okay|ok|um+|uh+|oh|oops)[, ]+)*`;
const holdThenReason = new RegExp(String.raw`${pauseLead}${holdWord}[,.;:!—–… ]+(${awayReason})[.!… ]*$`);
const reasonThenHold = new RegExp(String.raw`${pauseLead}(${awayReason})[,.;:!—–… ]+${holdWord}[.!… ]*$`);
// An answer to Morgan or the coach ends a pause before it starts: the scene must hear it. Each clause of the reason is
// read the way the scene reads a turn, so “…my schedule, actually I can call at four”, “…, okay” and “…, actually no”
// (which the scene clarifies) are answers, while “I am looking for my card”, “my two library cards”, “it’s in my bag” and
// “to see if my card is there” stay reasons. A run-on answer the scene does not split (“…my schedule four works”) is caught as a whole phrase.
const hour = String.raw`(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|noon|\d{1,2}(?::\d\d)?)(?: o'clock| ?[ap]\.?m\.?)?`;
const answerPhrase = new RegExp(String.raw`\b(?:yes|yeah|yep|sure|(?:at )?${hour} (?:works|is (?:fine|good|ok(?:ay)?)|sounds good|then)|leave (?:it|tomorrow) open)\b`);
// The scene reads any doubt as uncertain, including doubt about the errand (“to see if my card is there”, “maybe it’s in
// my bag”). Doubt answers Morgan when it is nothing but doubt or a no (“…, actually no”, “…, not sure”), or when it is
// about Morgan’s question: without the hedge, “actually I might be able to call at four” names a time. The scene still
// hears the learner’s own tentative words, so it clarifies and infers no agreement.
const hedge = /\b(?:might|may|could)(?: probably)?(?: be able to)?\b/g;
const softener = /\b(?:maybe|probably|perhaps|possibly|i think|i guess)\b\s*/g;
const unsureReply = new RegExp(String.raw`^(?:(?:actually|oh|well|so|and|but|um+|uh+)\s+)*(?:no|nope|no thanks|not yet|maybe(?: not| (?:at )?${hour})?|probably(?: not)?|(?:i'm |i am )?not sure(?: about (?:at )?${hour})?|i don't know|i dunno|dunno)$`);
function answers(clause: string) {
  if (answerPhrase.test(clause)) return true;
  const { choice, readBack, explanation } = sceneTurn(clause, { expectsTime: true });
  if (readBack || explanation) return true;
  if (choice.kind === 'uncertain') {
    if (unsureReply.test(clause.trim())) return true;
    const plain = clause.replace(hedge, 'can').replace(softener, '').replace(/\s+/g, ' ').trim();
    const kind = sceneTurn(plain, { expectsTime: true }).choice.kind;
    return kind !== 'other' && kind !== 'uncertain';
  }
  return choice.kind !== 'other';
}
function holdForReason(s: string) {
  const reason = (holdThenReason.exec(s) ?? reasonThenHold.exec(s))?.[1];
  return reason !== undefined && !reason.split(/\s*,\s*/).some(answers);
}
/** A request to pause the call. Unlike holdRequested, which the stop rules also use, it accepts a reason. */
export const pauseRequested = (s: string) => holdRequested(s) || holdForReason(s);
const retryLead = /(?:(?:please|let me|let's|(?:can|could|may) (?:we|i|you)|i(?:'d like| want) to|okay|actually|sorry)[, ]+)*/;
const retryRequest = new RegExp(`^${retryLead.source}(?:rewind|retry|try (?:it |that )?again|redo (?:it|that|this)|do (?:it|that|this) again|(?:a )?do[- ]over|start (?:over|again)|go back to (?:the |that )?checkpoint|replay(?: the checkpoint)?|i(?:'d| would) like another (?:go|try))(?:[, ]+(?:from (?:the|that) checkpoint|please|now))?[.!? ]*$`);
const retryAtReflection = new RegExp(`^${retryLead.source}(?:again|go back(?: to (?:the|that|your) question)?)(?:[, ]+please)?[.!? ]*$`);
export function retryRequested(s: string, choosingEnding = false) {
  if (choosingEnding && retryAtReflection.test(s)) return true;
  return s.split(/[.!?;]/).some(sentence =>
    !/^\s*(?:if|when|suppose)\b/.test(sentence) && retryRequest.test(sentence.trim()));
}
const repeatRequest = /^(?:(?:sorry|please|can you|could you|would you)[, ]+)*(?:repeat(?: (?:it|that|yourself|(?:the|your) (?:last )?(?:line|part|question|checkpoint)|what you (?:just )?said))?|say (?:(?:that|it) )?again|run that by me again|one more time|again|pardon(?: me)?|come again|what (?:did you (?:just )?say|was that)|i (?:didn't|did not|couldn't|could not) (?:catch|hear) (?:that|you|the question))(?: for me)?(?:[, ]+please)?[.!? ]*$/;
export const repeatRequested = (s: string) => repeatRequest.test(s);
/** An explicit return to the question can follow an unrelated story in the same transcript. */
export function repeatQuestionRequested(s: string) {
  const request = /\b(?:what (?:was|is) (?:the|your) (?:last |original )?question|what(?:'s| was) (?:it|that) (?:you (?:asked|were asking)|again)|what (?:did you (?:just )?ask(?: me)?|were you asking(?: me)?|am i (?:supposed|meant) to answer)|where were we|(?:repeat|restate|rephrase|go back to) (?:the|your|that) (?:last |original )?question|remind me (?:of (?:the|your) question|what you (?:just asked|were asking))|(?:ask|say) (?:me )?(?:the|your|that) question again)(?: (?:again|for me|please))?[,!.? ]*$/;
  const match = request.exec(s);
  return !!match && !/\b(?:don't|do not|no need to|not asking (?:you )?to)\s*$/.test(s.slice(0, match.index));
}
export const helpRequested = (s: string) => /^(?:(?:okay|sorry|please|coach)[, ]+)*(?:(?:an? |another )?example|help(?: me)?(?: (?:with this|answer|out))?|(?:can|could|would) (?:i (?:get|have)|you (?:give|show) me) (?:an? |another )?example(?: (?:of|for) (?:an answer|what to say))?|(?:give|show) me (?:an? |another )?example|(?:can|could) you help(?: me)?(?: (?:with this|answer))?|what (?:can|should|could|do) i say(?: (?:here|next|to that))?|(?:i (?:don't|do not) know|i'm not sure) (?:how to answer|what to say)|i(?:'m| am) (?:lost|stuck))(?:[, ]+please)?[.!? ]*$/.test(s);
const keepRequest = /^(?:(?:yes|okay|ok|please|and|then|let's|(?:can|could) (?:we|i|you)|i(?:'ll| will)|i(?:'d like| want) to|that's fine|i(?:'m| am) (?:done|finished))[,;.!? ]+)*(?:keep(?: (?:this|that|it|the|my)(?: (?:ending|one|attempt|take|version|choice))?)?|save (?:this|that|it|the|my)(?: (?:ending|one|attempt|take|version|choice))?)(?:[, ]+please)?[.!? ]*$/;
export const keepRequested = (s: string) => keepRequest.test(s);
const asksChoice = (s: string) => /\b(?:did we (?:ever |actually )?(?:agree|decide|settle|arrange)|(?:we|i) agreed (?:on|to)|what (?:did (?:you and i|i)|have we) (?:decide|agree)|did (?:you|i) (?:commit|agree)|what(?:'s| is| was) (?:our|the agreed) (?:plan|time)|(?:remind|tell) me what we (?:decided|agreed))\b/.test(s);
export function isAbsence(s: string) {
  const words = normalize(s).replace(/^(?:(?:hi|hello|hey|sorry|morgan)[, ]+)+/, '');
  if (/^(?:if|what if|for example|suppose|let's say|should i say|how (?:do|should) i say|do you think)\b/.test(words)) return false;
  const ill = /^(?:i(?:'m| am| feel| have been|'ve been) (?:(?:really|too|very|feeling|still) )?(?:sick(?! (?:and tired )?of\b)|unwell|ill|under the weather|not (?:feeling )?well|running a (?:fever|temperature))|i(?:'ve got| have(?: got)?| caught| came down with| woke up with) (?:a |the )?(?:(?:bad|high) )?(?:cold|flu|fever|stomach bug|migraine|food poisoning))\b/;
  const missingWork = /^(?:i (?:can't|cannot|won't(?: be able to)?|will not(?: be able to)?)|i(?:'m| am) (?:unable to|not (?:able|going) to)) (?:come in|make (?:it(?: in| to work)?|my shift|the shift)|get in|be (?:there|in)|work)(?: (?:today|this (?:morning|evening)))?(?:$| as\b)/;
  const sickDay = /^(?:i(?:'m| am) calling (?:in sick|out (?:sick|today))|i (?:need|have) to (?:call (?:in sick|out (?:sick|today))|miss (?:my|the|today's) shift)|i need (?:a|another) sick day)\b/;
  return words.split(/(?:[,.;!?]+|\b(?:and(?= i\b)|but|because)\b)/).some(part => {
    const statement = part.trim().replace(/^(?:(?:today|right now|unfortunately|i think|i'm afraid|i(?:'m| am) calling to (?:let you know|tell you)(?: that)?) )+/, '');
    return ill.test(statement) || missingWork.test(statement) || sickDay.test(statement) ||
      /^(?:sick|unwell|ill|not (?:feeling )?well)(?: today)?$/.test(statement);
  });
}
export const startsScene = (s: string) => /\b(?:start|begin|ready|let's (?:go|do (?:it|this))|talk to morgan|straight (?:in|away))\b/.test(s);
export const wantsExample = (s: string) => /\b(?:example|show me how|demonstrat\w*|sample)\b/.test(s);
export function unfinished(s: string) {
  if (assent.test(s) || acknowledgedCan.test(s)) return false;
  // In a time question the object of “at” or “by” can already be at the start of the sentence.
  if (asksCheckinTime(s) && /\b(?:call|ring|phone|check in|check back)(?: (?:you|back|in))* (?:at|by)[?.! ]*$/.test(s)) return false;
  if (/^(?:i|we) (?:can|could|will) (?:call|check in|ring)(?: you)?[. …]*$/.test(s)) return true;
  return /(?:\b(?:i|we|i'm|i'll|can|could|would|will|don't|do not|can't|cannot|to|at|by|and|but|because|uh|um)|\.{3}|…)[.,!? ]*$/.test(s);
}

const requestLead = /(?:(?:please|(?:can|could|would) (?:you|we)|(?:can|could) i (?:have|get)|i(?:'d| would) like(?: you to)?|i need(?: you to)?|i want(?: you to)?|give me|allow me|use|go back to|a (?:little|bit of))\s+)*/;
const slower = /(?:(?:speak|talk|go)\s+)?(?:(?:a little|a bit)\s+)?(?:more\s+)?(?:slower|slowly)|slow (?:it )?down(?: (?:a bit|a little))?/;
const normalPace = /(?:(?:speak|talk|go) at (?:a |your )?)?(?:normal|regular) (?:pace|speed)|speed (?:back )?up/;
const normalWait = /(?:normal|usual) wait|no extra (?:thinking )?time/;
const extraWait = /(?:extra|more) (?:thinking )?time(?: to think)?|time to think|wait longer/;
const preferenceRequest = new RegExp(`\\b${requestLead.source}(?:(${slower.source})|(${normalPace.source})|(${normalWait.source})|(${extraWait.source}))(?: for me)?\\b`, 'g');
const slowerReadback = /\b(?:(?:please|could you|can you)\s+)*(?:give me|i(?:'d| would) like|can i (?:have|get)) a slower read[- ]?back\b/g;

/** Keep the rest of a combined request available for scene interpretation. */
export function preferences(s: string) {
  const changes: Partial<Preferences> = {};
  const commandStarts = (before: string) => !before || /(?:[,.!?;]|\b(?:and|but|also|then|actually))$/.test(before);
  const withReadback = s.replace(slowerReadback, (match, offset: number) => {
    if (!commandStarts(s.slice(0, offset).trimEnd())) return match;
    changes.pace = 'slow';
    return 'read it back';
  });
  const remainder = withReadback.replace(preferenceRequest, (match, slow, normal, usualWait, _extra, offset: number) => {
    const before = withReadback.slice(0, offset).trimEnd();
    const commandBoundary = commandStarts(before);
    const modifiesReadback = (slow || normal) && /\b(?:say|read|repeat) (?:it|that|this|(?:the|our) (?:time|plan|decision)|(?:the|your) question)(?: (?:back|again|to me))*$/.test(before);
    if (!commandBoundary && !modifiesReadback) return match;
    if (slow || normal) changes.pace = slow ? 'slow' : 'normal';
    else changes.wait = usualWait ? 'normal' : 'extra';
    return ' ';
  });
  if (remainder === s) return { changes, content: s };
  const content = remainder.replace(/^(?:[\s,;.!?]|(?:and|also|then|but|please)\b)+|(?:[\s,;.!?]|\b(?:and|also|then|but|please))+$/g, '').trim();
  return { changes, content: content === 'actually' ? '' : content };
}

const hours = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];
const spokenMinutes: Record<string, number> = { half: 30, quarter: 15, fifteen: 15, thirty: 30, 'forty-five': 45, 'forty five': 45 };
const clock = /\b(?:(noon|midnight)|(?:(half|quarter) past )?(1[0-2]|0?[1-9]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::([0-5]\d)|[ -](fifteen|thirty|forty[- ]five))?(?:\s*o'clock)?(?:\s*(a\.?m\.?|p\.?m\.?))?)\b/g;
const singleClock = new RegExp(clock.source);
function clockParts(match: RegExpMatchArray) {
  const [, named, past, h, minute, spokenMinute, meridiem] = match;
  if (named) return { hour: 12, minute: 0, period: named === 'noon' ? 'PM' : 'AM' };
  const spoken = past || spokenMinute;
  return {
    hour: /^\d+$/.test(h) ? Number(h) : hours.indexOf(h) || 12,
    minute: spoken ? spokenMinutes[spoken] : Number(minute ?? 0),
    period: meridiem?.replace(/\./g, '').toUpperCase(),
  };
}
function clockTime(match: RegExpMatchArray) {
  if (match[1]) return match[1];
  const { hour, minute, period } = clockParts(match);
  if (minute) return `${hour}:${String(minute).padStart(2, '0')}${period ? ' ' + period : ''}`;
  return hours[hour % 12] + (period ? ' ' + period : ' o’clock');
}

/** A bare clock time can refer to the active time. An explicit AM or PM qualifies it. */
export function resolveTimeReference(mentioned: string, active: string) {
  const reference = clockParts(normalize(active).match(singleClock)!);
  const named = clockParts(normalize(mentioned).match(singleClock)!);
  if (reference.hour !== named.hour || reference.minute !== named.minute) return;
  if (reference.period && named.period && reference.period !== named.period) return;
  return reference.period || !named.period ? active : mentioned;
}

const correction = /\b(?:actually|on second thought|i mean|scratch that|changed my mind)\b/;
const revisionBoundary = /(?:^|[,;.!?]\s*|\s+(?:and|but)\s+)(?:actually|on second thought|i mean|scratch that|(?:i )?changed my mind)\b[, ]*|\s+but\s+(?=(?:i|we|can|could|may|let's|please|leave|keep|how about|what about|maybe|perhaps)\b)|[,;]\s*(?=(?:maybe|perhaps)\b)/;
type Choice =
  | { kind: 'defer' | 'askTime' | 'readback' | 'changeTime' | 'assent' | 'other' }
  | { kind: 'uncertain'; revised: boolean }
  | { kind: 'withdraw'; times: string[] }
  | { kind: 'time'; time: string };

const openEnding = /(?:it |that |things |tomorrow(?:'s shift)? )?(?:open|undecided)/;
const openAction = new RegExp(`(?:(?:leave|keep) ${openEnding.source}|(?:decide|figure (?:it|that) out) later)`);
const openTopic = new RegExp(`\\b(?:${openAction.source}|(?:leaving|keeping|left|kept) ${openEnding.source}|deciding later)\\b`);
const openLead = /(?:let's|let us|(?:i|we)(?:'ll| will)|we (?:can|should)|(?:can|could|may|shall) (?:i|we)|i(?:'d| would) (?:like to|prefer to|rather)|i (?:want|prefer|choose|need) to|i'm going to)/;
const chooseOpen = new RegExp(`^(?:(?:okay|ok|yes|yeah|sure|well|please|just|no time (?:yet|for now))[, ]+)*(?:(?:${openLead.source} (?:just )?)?${openAction.source}|(?:how|what) about ${openTopic.source})(?: (?:for now|instead|then|after all))?(?:[, ]+(?:please|thanks))?[.!? ]*$`);
const noSchedule = /^(?:(?:let's|can we|could we|i(?:'d| would) (?:like|prefer) to) )(?:not (?:fix|set|pick|choose) (?:a|the) (?:check[- ]in )?time)(?: (?:right now|now|yet|today|for now))?[.!? ]*$/;
// These phrases refer to leaving the shift undecided only while Morgan is asking about it.
const waitAndSee = /^(?:(?:let's|let us|can we|could we|i(?:'ll| will| could)|we (?:could|can)) (?:just )?(?:wait and see|play it by ear|see how i(?: feel|'m feeling| am feeling)(?: tomorrow)?(?: and (?:get back to you|let you know))?)|(?:i (?:don't|do not) know(?: yet)?[, ]+)?(?:can|could) i let you know)(?: (?:later|for now))?[.!? ]*$/;
const unclearAnswer = /^(?:(?:that|it) should (?:be (?:fine|okay|ok)|work(?: for me)?)|let's (?:just )?leave it(?: there)?|i(?:'ll| will) (?:let you know|get back to you|call(?: you)? back) (?:tomorrow(?: (?:morning|afternoon|evening))?|in the (?:morning|afternoon|evening)))[.!? ]*$/;
const bareNegative = /^(?:no|nope|not yet|not today|not (?:right )?now)(?:[, ]+(?:thanks|thank you))?[.! ]*$/;
const decline = /^(?:(?:no|sorry|please)[, ]+)*(?:i(?:'d| would)? (?:rather not|prefer not to|can't|cannot|won't|don't want to|do not want to|am not ready to) (?:call(?: you)?(?: back)?|check in|say (?:when|for sure)|(?:promise|commit|agree)(?: (?:to )?(?:a |the )?(?:check[- ]in )?time)?|(?:pick|set|choose|give you) (?:a |the )?(?:check[- ]in )?time)(?: (?:today|tomorrow|yet|now|right now|at|until later))?|no (?:time yet|check[- ]in))(?:[.! ]*$| (?=\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve))/;
const negativeLead = /^(?:(?:i|we) (?:(?:really |just )?(?:can't|cannot|can not|won't|will not|can no longer|don't want to|do not want to)|(?:am|are) (?:unable|not able) to)|(?:there(?:'s| is) )?no (?:way|chance|possibility) (?:that )?(?:i|we) (?:can|could|will|could ever)) /;

function rejectsTime(words: string, decisionMade?: boolean) {
  const clause = words.trim().replace(/^(?:(?:no,|sorry|well)[, ]+)+/, '')
    .replace(clock, '@').replace(/[.,!? ]+$/, '');
  if (/^(?:(?:any time|anything) (?:but|except) @|(?:definitely )?not (?:at )?@)(?: works?(?: for me)?)?$/.test(clause)) return true;
  if (/^(?:@|that time|the (?:agreed |check[- ]in )?time) (?:no longer works|(?:won't|doesn't|will not|does not) work)(?: for (?:me|us))?(?: after all| any ?more)?$/.test(clause)) return true;
  if (/^(?:i )?(?:take|withdraw) (?:the |my |our )(?:offer|check[- ]in|commitment)(?: back)?$/.test(clause)) return true;
  if (!decisionMade && /^(?:i take (?:it|that) back|that (?:won't|doesn't) work(?: for me)?)$/.test(clause)) return true;
  if (!negativeLead.test(clause)) return false;
  const action = clause.replace(negativeLead, '');
  return /^(?:(?:do|make|manage)(?: it)?(?: (?:at )?@| that (?:time|check[- ]in))|(?:call(?: (?:you|back))*|check (?:in|back)(?: with you)?|ring(?: you)?|phone(?: you)?|commit(?: to)?)(?: (?:at )?@| (?:to )?that time)?)(?: (?:today|tomorrow|after all|any ?more|instead))?$/.test(action);
}
const tentative = /\b(?:might|maybe|perhaps|possibly|probably|not sure|unsure|(?:don't|do not) know|haven't decided|know more|clearer picture|better (?:idea|sense)|if|depending|we'll see|i guess)\b/;
const timeLead = /^(?:what (?:time|hour)|when|how late)\b/;
function asksCheckinTime(clause: string) {
  const question = clause.replace(/^(?:(?:so|well|okay|please)[, ]+)+/, '').replace(/[.!? ]+$/, '');
  if (timeLead.test(question)) {
    const rest = question.replace(timeLead, '').trim();
    if (!rest || /^(?:(?:would|will|could) )?(?:works?|suits?|is (?:good|best)|be (?:good|best))(?: (?:better|best))?(?: (?:for )?(?:you|us))?$/.test(rest)) return true;
    if (/^(?:should|can|could|shall|do|would|will) (?:i|we|you (?:want|like) me to) (?:call|ring|phone|check (?:in|back)|reach you|follow up|talk)\b/.test(rest)) return true;
  }
  return /^(?:(?:what(?:'s| would be| is)|is there|do you have|have you got|could you (?:give me|suggest)|please (?:pick|suggest)|suggest|pick|give me) )a (?:(?:good|specific|particular|preferred|check[- ]in) )?time(?: in mind| for (?:our|the) (?:call|check[- ]in))?$/.test(question);
}

function asksTimeChange(clause: string) {
  const action = clause.replace(/^(?:(?:please|(?:can|could|would|may|shall) (?:i|we|you)|let's|i(?:'d like| want| need) to|how about|what about|is there)[, ]+)+/, '')
    .replace(/[.!? ]+$/, '');
  return /^(?:reschedule|(?:reschedule|change|switch|move) (?:it|that|(?:the |our )?(?:check[- ]in )?time(?: we agreed on)?)|(?:(?:pick|suggest|try|choose|call at|check in at) )?(?:a |an )?(?:different|another|other|new|alternative) (?:check[- ]in )?time)(?: instead)?$/.test(action);
}
const assent = /^(?:(?:yes|yeah|yep|sure|okay|ok|alright|all right|no problem|of course|definitely|certainly|sounds (?:good|great|fine)|fine (?:by|with) me|that(?:'s| is) (?:fine|good|great)(?: (?:by|with) me)?|(?:that |it )?works(?: for me)?|agreed|absolutely|(?:i|we) (?:agree|will|can do (?:that|it))|i(?:'d| would) (?:like|love) to|(?:i'll|we'll) do (?:that|it)|will do|can do)[,.! ]*)+$/;
const acknowledgedCan = /^(?:yes|yeah|sure|ok(?:ay)?)[, ]+(?:i|we) can[.! ]*$/;
const canCheckIn = /^(?:(?:yes|yeah|sure|ok(?:ay)?)[, ]+)?(?:i|we)(?:'ll| will| can) (?:check (?:in|back)(?: with you)?|call(?: you)?(?: back)?|ring(?: you)?)(?: (?:later(?: (?:today|on))?|today|tomorrow))?[.! ]*$/;
const checkInThen = /^(?:(?:yes|yeah|sure|ok(?:ay)?)[, ]+)?(?:i|we)(?:'ll| will| can) (?:check (?:in|back)(?: with you)?|call(?: you)?(?: back)?|ring(?: you)?) then[.! ]*$/;
const chooseExplained = /^(?:(?:yes|yeah|sure|ok(?:ay)?|please)[, ]+)*(?:(?:let's|let us|i(?:'ll| will)|i(?:'d| would) (?:like to|rather)) )?(?:do that|go with that(?: option)?|(?:choose|take) that option)(?: (?:instead|then|for now))?[.! ]*$/;

type ExplainedOption = 'open' | 'time';
interface SceneContext {
  expectsAvailability?: boolean;
  expectsTime?: boolean;
  decisionMade?: boolean;
  explainedOption?: ExplainedOption;
}

// Match the entire clause around its single clock expression. An embedded “I can call”
// in a refusal, a quote or a hypothetical cannot authorize Morgan to accept a proposal.
const undertaking = /^(?:(?:(?:i|we)(?:'ll| will| can| could| want to|'d rather| would rather)|(?:can|could|may|shall) (?:i|we)|let's|let me) (?:call(?: (?:you|back))*|give you a call|check (?:back|in)(?: with you)?|ring(?: (?:you|back))*|phone(?: you)?|do|make it|update you|get (?:back|in touch)(?: with you)?)|(?:i'm|i am|we're|we are) (?:free|available)|talk to you)(?: (?:today|tomorrow|later))?(?: at)?$/;
const suggestion = /^(?:how about|what about|(?:can|could|shall) we (?:do|say|try)|let's (?:do|say|try|make it)|make it|(?:(?:can|could) we |let's )?(?:change|move|switch) (?:it|that|(?:the |our )?(?:check[- ]in )?time(?: we agreed on)?) to)$/;
const timeWorks = /^(?:works?(?: for me)?|would work(?: for me)?|suits me|is (?:fine|good|ok(?:ay)?)(?: for me)?)$/;
const betterTime = /^(?:is|would be) (?:better|easier|best)(?: for me)?$/;

export function interpretChoice(words: string, context: SceneContext = {}): Choice {
  const normalized = normalize(words).replace(/\bi'm not ready to\b/g, 'i am not ready to');
  const clauses = normalized.split(revisionBoundary);
  const clause = clauses.pop()!.trim();
  const matches = [...clause.matchAll(clock)];
  const onlyClock = matches.length === 1 ? matches[0] : undefined;
  // Do not interpret two minute values ("quarter past four thirty") as one time.
  const time = onlyClock && !(onlyClock[2] && (onlyClock[4] || onlyClock[5])) ? clockTime(onlyClock) : undefined;
  // An unclear replacement does not reinstate a time the preceding clause explicitly rejected.
  const preceding = clauses.at(-1) ?? '';
  const beforeTime = time ? clause.slice(0, matches[0].index).replace(/^(?:(?:yes|yeah|sure|okay|ok|well|please|sorry|actually|no wait|sounds good|alright|all right)[, ]+)+/, '').trim() : '';
  const afterTime = time ? clause.slice(matches[0].index! + matches[0][0].length).replace(/^,\s*(?=please\b)|[,.!? ]+$/g, '').trim() : '';
  const correctsTime = !!time && !afterTime && undertaking.test(beforeTime.replace(/ (?:around|about|by|after|before)$/, ''));
  const uncertain: Choice = rejectsTime(preceding, context.decisionMade) || decline.test(preceding)
    ? { kind: 'withdraw', times: [...preceding.matchAll(clock)].map(clockTime) }
    : { kind: 'uncertain', revised: correction.test(normalized) && correctsTime };

  if (chooseOpen.test(clause) || noSchedule.test(clause)) return { kind: 'defer' };
  if (context.expectsAvailability || context.expectsTime) {
    if (waitAndSee.test(clause)) return { kind: 'defer' };
    if (unclearAnswer.test(clause)) return { kind: 'uncertain', revised: false };
  }
  if (tentative.test(clause)) return uncertain;
  if (chooseExplained.test(clause)) {
    if (context.explainedOption === 'open') return { kind: 'defer' };
    if (context.explainedOption === 'time') return { kind: context.decisionMade ? 'changeTime' : 'askTime' };
    return { kind: 'uncertain', revised: false };
  }
  if (bareNegative.test(clause)) return context.decisionMade ? { kind: 'other' } : { kind: 'uncertain', revised: false };
  const declined = decline.test(clause);
  const rejected = rejectsTime(clause, context.decisionMade);
  if (matches.length && (declined || rejected)) return { kind: 'withdraw', times: matches.map(clockTime) };
  if (declined) return { kind: 'defer' };
  if (rejected) return { kind: 'withdraw', times: [] };
  if (!matches.length && asksTimeChange(clause)) return { kind: 'changeTime' };
  if (time) {
    const bare = !beforeTime || beforeTime === 'at';
    if (context.expectsTime && (bare || beforeTime === 'i meant') && /^(?:|please|then|instead)$/.test(afterTime)) return { kind: 'time', time };
    if ((undertaking.test(beforeTime) || suggestion.test(beforeTime)) && /^(?:|instead|please|today)$/.test(afterTime)) return { kind: 'time', time };
    if (/^(?:would|does|will)$/.test(beforeTime) && /^work(?: for you)?$/.test(afterTime)) return { kind: 'time', time };
    if (context.expectsTime && ((bare && betterTime.test(afterTime)) ||
        (/^i(?:'d| would)? prefer$/.test(beforeTime) && !afterTime) ||
        (beforeTime === 'is' && /^(?:ok(?:ay)?|good|fine)(?: (?:for|with) you)?$/.test(afterTime)))) return { kind: 'time', time };
    if (bare && timeWorks.test(afterTime)) return { kind: 'time', time };
  }
  if (asksChoice(clause)) return { kind: 'readback' };
  if (asksCheckinTime(clause)) return { kind: 'askTime' };
  if (matches.length) {
    // A time on its own is an incomplete choice outside a time question. “My bus leaves at five”
    // is a different subject entirely, so the current question still needs an answer.
    const bareTimes = /^(?:(?:at|by|around|about|before|after) )?@(?: (?:or|and) (?:at )?@)*[.!? ]*$/.test(clause.replace(clock, '@'));
    if (bareTimes || correctsTime || uncertain.kind === 'withdraw') return uncertain;
    return { kind: 'other' };
  }
  if (context.expectsAvailability && canCheckIn.test(clause)) return { kind: 'assent' };
  if (context.expectsTime && checkInThen.test(clause)) return { kind: 'assent' };
  const answer = clause.replace(/^(?:mhm|mm-hm)[, ]+/, '').replace(/[, ]+(?:please|thanks|thank you)[.! ]*$/, '');
  if (assent.test(answer) || acknowledgedCan.test(answer)) return { kind: 'assent' };
  return uncertain.kind === 'withdraw' || uncertain.revised || /\buncertain\b/.test(clause) ? uncertain : { kind: 'other' };
}

const readBackRequest = /^(?:(?:please|can you|could you|would you|will you)\s+)*(?:(?:repeat|read|say) (?:it|that|this|(?:the|our) (?:time|plan|decision)) back(?: to me)?|(?:repeat|read back) (?:what we (?:decided|agreed(?: on)?)|(?:the|our) (?:time|plan|decision)))(?:[, ]+please)?[.!? ]*$/;
const questionLead = /^(?:what|how|why|when|would|will|could|can|does|do|is|are|if|explain|tell me|help me understand|i (?:wonder|want to know)|i'd like to (?:know|understand))\b/;
const asksAboutPossibility = /^(?:what (?:if|happens? if|would happen|(?:would|does) (?:it|that) mean)|how would (?:it|that) work|would it mean|explain|(?:can|could) you explain)\b/;
const clauseSeparator = /([.!?;,]\s+(?:(?:and(?: then)?|then)\s+)?|\s+(?:and(?: then)?|then)\s+|\s+(?=(?:can|could|would) you (?:repeat|read)\b))/;

/** The scene supplies no roster, exact shift times, or sick-leave policy. */
export function sideAnswer(s: string) {
  const words = normalize(s);
  if (questionLead.test(words) && /\bshift\b/.test(words) &&
      /\b(?:start(?:s|ing)?|begins?|scheduled for)\b/.test(words)) {
    return 'I don’t have the shift start time here.';
  }
  if (/^(?:what (?:if|happens? if)|what should i do if) (?:i'm|i am|i feel) still (?:sick|ill|unwell) tomorrow[.!? ]*$/.test(words)) {
    return 'You can tell me how you’re feeling when we discuss tomorrow’s shift.';
  }
  if (/^(?:(?:is it (?:okay|ok|alright) if|can|could|may) i (?:text|message) you|can we (?:text|message))(?: instead(?: of (?:calling|a call))?)?[.!? ]*$/.test(words)) {
    return 'We’re practicing a phone check-in. I don’t have a policy on texting.';
  }
  if (/^(?:will|does|could|would) (?:this|calling in sick) (?:affect|change) my (?:pay|wages)[.!? ]*$/.test(words)) {
    return 'I don’t have information about sick pay here.';
  }
  if (/^(?:should|must|do) i (?:need to )?(?:contact|email|call|notify) (?:hr|human resources)[.!? ]*$/.test(words)) {
    return 'I don’t have an HR notification policy here.';
  }
  if (/^(?:can|could|should) (?:someone (?:swap|trade) shifts with me|i (?:swap|trade) shifts(?: with someone)?)[.!? ]*$/.test(words)) {
    return 'I don’t have the roster to confirm a shift swap.';
  }
  if (/^(?:do (?:i|you) need|must i|am i required)\b/.test(words) &&
      /\b(?:medical details|(?:my |the )?symptoms|diagnosis|doctor's note)\b/.test(words)) {
    if (words.includes("doctor's note")) return 'I don’t have a policy on doctor’s notes here.';
    return 'In this rehearsal, you can simply tell me you’re unwell and can’t come in.';
  }
}

/** A question about the call controls gets the coach’s explanation. */
export function controlsAnswer(s: string) {
  const words = normalize(s);
  if (!asksAboutControls(words)) return;
  // A question about another way to leave (“what does ‘I need to go’ mean?”) hears that it ends the call too.
  const exit = namedExit(words);
  const other = exit && !/^(?:stop|end)(?: (?:the|this) (?:call|practice))?$/.test(exit) ? 'Other ways of saying you want to leave, like that one, end it too. ' : '';
  return 'Coach here. Saying “give me a moment” pauses so you can think. Saying stop ends the practice call. ' + other +
    'You can also say repeat, ask for extra thinking time, or say try again.';
}

const filler = /^(?:(?:okay|ok|thanks|thank you|so|well|and|actually|please|hmm+|um+|uh+|right|i see|got it)[,.!?… ]*)*$/;
// A coordinated clause that opens another request or question (“…start, and can we leave tomorrow open?”).
// Coordinated nouns (“start and end”, “my symptoms and a doctor’s note”) stay in one question.
const nextClause = /(?:i|we|can|could|would|will|may|shall|should|let's|let us|leave|keep|make|how about|what about|maybe|perhaps|do|does|is|are|what|when|who|where|why|how)\b/;
const coordinated = new RegExp(`(,?\\s+(?:and|but)(?: then)?\\s+(?=${nextClause.source})|,\\s+(?=${nextClause.source}))`);

/** Answer each grounded side question and keep the learner’s other words, including a coordinated request, for the scene. */
export function sideQuestions(s: string) {
  const answers: string[] = [];
  const rest: string[] = [];
  const answer = (found?: string) => { if (found && !answers.includes(found)) answers.push(found); };
  for (const piece of normalize(s).split(/(?<=[.!?;])\s+|,?\s+(?=(?:actually|on second thought|scratch that|anyway)\b)/)) {
    // Separators sit at odd indices. A side question answers only its own clause when one clause matches.
    const parts = piece.split(coordinated);
    const found = parts.map((part, i) => i % 2 ? undefined : sideAnswer(part));
    if (parts.length > 1 && found.some(Boolean)) {
      let kept = '';
      for (let i = 0; i < parts.length; i += 2) {
        if (found[i]) answer(found[i]);
        else kept += (kept ? parts[i - 1] : '') + parts[i];
      }
      if (kept) rest.push(kept);
      continue;
    }
    const whole = sideAnswer(piece);
    if (whole) answer(whole);
    else rest.push(piece);
  }
  if (!answers.length) return { answer: '', rest: s };
  const remaining = rest.join(' ').trim();
  return { answer: answers.join(' '), rest: filler.test(remaining) ? '' : remaining };
}

export function sideQuestion(s: string) {
  const words = normalize(s);
  return /^(?:who(?:'s| is| will)?|what|how|why|can|could|do|does|will|are|is|am|should|would|when)\b/.test(words) &&
    /\b(?:cover(?:s|age|ing)?|your (?:role|job)|who (?:are you|am i (?:talking|speaking) to)|replacement|sick (?:pay|leave)|my (?:pay|wages)|hr|human resources|policy|doctor's note|schedule|shifts?)\b/.test(words) &&
    !/\b(?:call|check in|check back|phone|ring)\b/.test(words);
}

/** Identify requests for information separately from the words that can change a choice. */
export function sceneTurn(words: string, context: SceneContext = {}) {
  const parts = normalize(words).split(clauseSeparator);
  let content = '';
  let readBack = false;
  let explanation = '';
  let explainedOption: ExplainedOption | undefined;
  let inOptionQuestion = false;
  for (let i = 0; i < parts.length; i += 2) {
    const separator = parts[i - 1] ?? '';
    const clause = parts[i].trim();
    if (/^[.!?;]/.test(separator) || /^(?:actually|on second thought|let's|please)\b/.test(clause)) inOptionQuestion = false;
    const question = clause.replace(/^(?:(?:actually|so|please)[, ]+)+/, '');
    if (openTopic.test(question) && !chooseOpen.test(question) &&
        (questionLead.test(question) || /^(?:leaving|keeping|deciding)\b/.test(question))) {
      explanation = openExplanation;
      explainedOption = 'open';
      inOptionQuestion = true;
    } else if (asksAboutPossibility.test(question) &&
        (singleClock.test(question) || /\b(?:call(?:ed|ing)?|check[ -]in|check(?:ing)? in|time)\b/.test(question))) {
      explanation = timeExplanation;
      explainedOption = 'time';
      inOptionQuestion = true;
    } else if (readBackRequest.test(question) || repeatRequested(question) ||
        (asksChoice(question) && questionLead.test(question) && interpretChoice(clause, context).kind === 'readback')) {
      readBack = true;
    } else if (!inOptionQuestion) {
      // “If we leave tomorrow open, I can call at six” describes one possibility.
      content += (content ? separator : '') + clause;
    }
  }
  if ((readBack || explanation) && /^(?:actually|please|okay|ok|so|well)?[,.!? ]*$/.test(content)) content = '';
  return { choice: interpretChoice(content, context), readBack, explanation, explainedOption };
}
