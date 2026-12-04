import type { Decision, Preferences } from './contract.ts';

// Provisional experiment script, pending the REH-1 read-aloud.
export const greeting = 'I’m your practice coach. This is an AI rehearsal for calling in sick. ' +
  'You can ask for an example or start with Morgan now. Say repeat, ask for extra thinking time, or say stop at any point.';
export const checkpointLine =
  'Thanks for letting me know. I’ll mark you out today. Could you check in later about tomorrow’s shift?';
export const offer = { time: 'four o’clock', text: 'Could you check in at four o’clock?', throughText: 'Could you check in at four' };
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
const sessionTarget = /(?:(?:the |this |our |my )?(?:(?:practice|rehearsal|phone) )?(?:call|practice|rehearsal|session|exercise|conversation|role[- ]?play)|this|it)/;
const requestTo = /^(?:(?:please|just|coach|morgan|i think|(?:can|could|may) (?:we|i|you)|would you|shall we|let's|let us|i (?:want|need|have) to|i(?:'ve| have) got to|i(?:'d| would) (?:like|prefer) to|i(?:'d| would) rather|i(?:'m| am) (?:ready|going) to)\s+)*/;
const exitAction = new RegExp(`^(?:(?:stop|quit|finish|exit|end)(?: (?:${sessionTarget.source}|practicing|rehearsing|doing this))?|(?:leave|cancel|close) ${sessionTarget.source}|hang up(?: (?:on )?(?:the phone|${sessionTarget.source}))?|wrap (?:this up|it up|up)|call it (?:a day|quits))$`);
const declineToContinue = new RegExp(`^i(?:(?: don't| do not| no longer) (?:want|wish) to|(?:'d| would) (?:rather not|prefer not to)| can't| cannot) (?:(?:continue|keep going|go on|carry on|keep (?:practicing|doing this)|practice)(?: (?:with )?${sessionTarget.source})?(?: (?:any ?more|any longer))?|do this (?:any ?more|any longer))$`);
const finished = new RegExp(`^(?:(?:i'm|i am|we're|we are) (?:all )?(?:done|finished)(?: (?:with )?${sessionTarget.source})?|(?:(?:that's|that is) enough|(?:i've|i have) had enough)(?: (?:of )?${sessionTarget.source})?|(?:i'm|i am) hanging up|goodbye|bye)$`);
const pauseAfterStop = /\bstop\s*[,—–-]?\s*(?:just )?(?:(?:(?:for|give me|i need) )?(?:a|one) (?:moment|sec(?:ond)?|minute)\b|(?:and |so )?(?:let me|i (?:can|need to)) (?:think|catch my breath)\b)/;

function exitIntent(words: string) {
  let stop: boolean | undefined;
  const sentences = normalize(words).replace(/\.{2,}|…/g, ' ').replace(/\s+/g, ' ').split(/[.!?;]+/);
  for (const sentence of sentences) {
    // A hypothetical instruction or a request for thinking time can contain a bare “stop.”
    if (/^\s*(?:(?:okay|actually|sorry)[, ]+)?(?:if|when|what if|suppose|let's say)\b/.test(sentence)) {
      stop ??= false;
      continue;
    }
    const clauses = sentence.replace(pauseAfterStop, () => { stop ??= false; return ' '; })
      .replace(/\b(don't|do not|never)\s*[,—–-]\s*/g, '$1 ')
      .split(/\s*(?:[,—–]+|\b(?:and|but|because)\b|\s+(?=i(?:'m| am) (?:not comfortable|uncomfortable|overwhelmed)))\s*/);
    for (const clause of clauses) {
      const request = clause.trim().replace(/^(?:(?:okay|ok|actually|sorry|please|thanks|thank you)\s+)+/, '')
        .replace(/(?:\s+(?:right now|for now|for today|now|here|there|please|thanks|thank you))+$/, '').trim();
      const action = request.replace(requestTo, '');
      const negation = /^(?:don't|do not|never|i (?:don't|do not) (?:want|need) to|i (?:can't|cannot|shouldn't|should not)) (.+)$/.exec(action);
      if (negation && exitAction.test(negation[1])) stop = false;
      else if (exitAction.test(action) || declineToContinue.test(request) || finished.test(request)) stop = true;
    }
  }
  return stop;
}

export function stopRequested(words: string, fragment = '') {
  // An earlier final can supply the negation (“please don’t … stop”) or the request
  // (“I don’t want to … continue”). An unrelated fragment still allows an independent exit.
  return ((fragment ? exitIntent(fragment + ' ' + words) : undefined) ?? exitIntent(words)) === true;
}
export const holdRequested = (s: string) =>
  temporaryStop.test(s) ||
  /^(?:(?:please|can you|could you)[, ]+)*(?:(?:hold|hang) on(?: (?:a|one) (?:sec(?:ond)?|moment))?|one moment|just a (?:sec(?:ond)?|moment)|(?:give me|i need) (?:a|one) (?:sec(?:ond)?|moment|minute)(?: to (?:think|answer))?|let me think(?: (?:for )?a (?:second|moment|minute))?|wait(?: a (?:second|moment))?|pause)(?:[, ]+please)?[.!?…]*$/.test(s);
const temporaryStop = new RegExp(`^(?:(?:please|can you|could you)[, ]+)*${pauseAfterStop.source}(?: (?:to think|so i can think))?(?:[, ]+please)?[.!?…]*$`);
const retryRequest = /^(?:(?:please|let me|let's|(?:can|could|may) (?:we|i|you)|i(?:'d like| want) to|okay|actually|sorry)[, ]+)*(?:rewind|retry|try (?:it |that )?again|start (?:over|again)|go back to (?:the |that )?checkpoint|replay(?: the checkpoint)?)(?: (?:from (?:the|that) checkpoint|please|now))?[.!? ]*$/;
export function retryRequested(s: string) {
  return s.split(/[.!?;]/).some(sentence =>
    !/^\s*(?:if|when|suppose)\b/.test(sentence) && retryRequest.test(sentence.trim()));
}
const repeatRequest = /^(?:(?:sorry|please|can you|could you|would you)[, ]+)*(?:repeat(?: (?:it|that|yourself|(?:the|your) (?:last )?(?:line|part|question|checkpoint)|what you (?:just )?said))?|say (?:that|it) again|run that by me again|one more time)(?: for me)?(?:[, ]+please)?[.!? ]*$/;
export const repeatRequested = (s: string) => repeatRequest.test(s);
/** An explicit return to the question can follow an unrelated story in the same transcript. */
export function repeatQuestionRequested(s: string) {
  const request = /\b(?:what (?:was|is) (?:the|your) (?:last |original )?question|what(?:'s| was) (?:it|that) (?:you (?:asked|were asking)|again)|what (?:did you (?:just )?ask(?: me)?|were you asking(?: me)?|am i (?:supposed|meant) to answer)|where were we|(?:repeat|restate|rephrase|go back to) (?:the|your|that) (?:last |original )?question|remind me (?:of (?:the|your) question|what you (?:just asked|were asking))|(?:ask|say) (?:me )?(?:the|your|that) question again)(?: (?:again|for me|please))?[,!.? ]*$/;
  const match = request.exec(s);
  return !!match && !/\b(?:don't|do not|no need to|not asking (?:you )?to)\s*$/.test(s.slice(0, match.index));
}
export const helpRequested = (s: string) => /^(?:(?:okay|sorry|please|coach)[, ]+)*(?:(?:an? |another )?example|help(?: me)?(?: (?:with this|answer|out))?|(?:can|could|would) (?:i (?:get|have)|you (?:give|show) me) (?:an? |another )?example(?: (?:of|for) (?:an answer|what to say))?|(?:give|show) me (?:an? |another )?example|(?:can|could) you help(?: me)?(?: (?:with this|answer))?|what (?:can|should|could|do) i say(?: (?:here|next|to that))?|(?:i (?:don't|do not) know|i'm not sure) (?:how to answer|what to say)|i(?:'m| am) (?:lost|stuck))(?:[, ]+please)?[.!? ]*$/.test(s);
export const keepRequested = (s: string) => /^(?:(?:yes|okay|please|let's|i(?:'d like| want) to)[, ]+)*keep(?: (?:this|that|it|the|my)(?: (?:ending|one|attempt|take|version|choice))?)?(?:[, ]+please)?[.!?]*$/.test(s);
const asksChoice = (s: string) => /\b(?:did we (?:ever |actually )?(?:agree|decide|settle|arrange)|(?:we|i) agreed (?:on|to)|what (?:did (?:you and i|i)|have we) (?:decide|agree)|did (?:you|i) (?:commit|agree)|what(?:'s| is| was) (?:our|the agreed) (?:plan|time)|(?:remind|tell) me what we (?:decided|agreed))\b/.test(s);
export const isAbsence = (s: string) => /\b(?:sick|unwell|ill|under the weather|not (?:feeling )?well|(?:i(?:'ve| have)(?: got)?|i caught|i came down with) (?:a |the )?(?:flu|fever|stomach bug|migraine)|(?:can't|cannot|won't(?: be able to)?|unable to|not able to) (?:be (?:there|in)|(?:come|make it|get) in|make (?:it|my shift|the shift)|work today)|(?:miss|missing) (?:my|the|today's) shift|call(?:ing)? (?:in|out))\b/.test(s);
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
const clock = /\b(1[0-2]|0?[1-9]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::([0-5]\d)|[ -](fifteen|thirty|forty[- ]five))?(?:\s*o'clock)?(?:\s*(a\.?m\.?|p\.?m\.?))?\b/g;
const singleClock = new RegExp(clock.source);
function clockParts(match: RegExpMatchArray) {
  const [, h, minute, spokenMinute, meridiem] = match;
  return {
    hour: /^\d+$/.test(h) ? Number(h) : hours.indexOf(h) || 12,
    minute: spokenMinute ? (spokenMinute === 'fifteen' ? 15 : spokenMinute === 'thirty' ? 30 : 45) : Number(minute ?? 0),
    period: meridiem?.replace(/\./g, '').toUpperCase(),
  };
}
function clockTime(match: RegExpMatchArray) {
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
  return named.period ? mentioned : active;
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
const chooseOpen = new RegExp(`^(?:(?:okay|ok|yes|yeah|sure|well|please|just)[, ]+)*(?:(?:${openLead.source} (?:just )?)?${openAction.source}|(?:how|what) about ${openTopic.source})(?: (?:for now|instead|then|after all))?(?:[, ]+(?:please|thanks))?[.!? ]*$`);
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
const assent = /^(?:(?:yes|yeah|yep|sure|okay|ok|alright|all right|no problem|of course|definitely|certainly|sounds (?:good|great|fine)|that(?:'s| is) (?:fine|good|great)(?: (?:by|with) me)?|(?:that |it )?works(?: for me)?|agreed|absolutely|(?:i|we) (?:agree|will|can do (?:that|it))|i(?:'d| would) (?:like|love) to|(?:i'll|we'll) do (?:that|it)|will do|can do)[,.! ]*)+$/;
const acknowledgedCan = /^(?:yes|yeah|sure|ok(?:ay)?)[, ]+(?:i|we) can[.! ]*$/;
const canCheckIn = /^(?:(?:yes|yeah|sure|ok(?:ay)?)[, ]+)?(?:i|we)(?:'ll| will| can) (?:check (?:in|back)(?: with you)?|call(?: you)?(?: back)?|ring(?: you)?)(?: (?:later(?: (?:today|on))?|today|tomorrow))?[.! ]*$/;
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
const undertaking = /^(?:(?:(?:i|we)(?:'ll| will| can| could)|(?:can|could|may|shall) (?:i|we)|let's) (?:call(?: (?:you|back))*|give you a call|check (?:back|in)(?: with you)?|ring(?: (?:you|back))*|phone(?: you)?|do|make it|update you|get (?:back|in touch)(?: with you)?)|(?:i'm|i am|we're|we are) (?:free|available))(?: (?:today|tomorrow|later))?(?: at)?$/;
const suggestion = /^(?:how about|what about|(?:can|could|shall) we (?:do|say|try)|let's (?:do|say|try|make it)|make it|(?:(?:can|could) we |let's )?(?:change|move|switch) (?:it|that|(?:the |our )?(?:check[- ]in )?time(?: we agreed on)?) to)$/;
const timeWorks = /^(?:works?(?: for me)?|would work(?: for me)?|suits me|is (?:fine|good|ok(?:ay)?)(?: for me)?)$/;

export function interpretChoice(words: string, context: SceneContext = {}): Choice {
  const normalized = normalize(words);
  const clauses = normalized.split(revisionBoundary);
  const clause = clauses.pop()!.trim();
  const matches = [...clause.matchAll(clock)];
  const time = matches.length === 1 ? clockTime(matches[0]) : undefined;
  // An unclear replacement does not reinstate a time the preceding clause explicitly rejected.
  const preceding = clauses.at(-1) ?? '';
  const beforeTime = time ? clause.slice(0, matches[0].index).replace(/^(?:(?:yes|yeah|sure|okay|ok|well|please|sorry|actually|no wait|sounds good|all right)[, ]+)+/, '').trim() : '';
  const afterTime = time ? clause.slice(matches[0].index! + matches[0][0].length).replace(/[,.!? ]+$/, '').trim() : '';
  const correctsTime = !!time && !afterTime && undertaking.test(beforeTime.replace(/ (?:around|about|by|after|before)$/, ''));
  const uncertain: Choice = rejectsTime(preceding, context.decisionMade) || decline.test(preceding)
    ? { kind: 'withdraw', times: [...preceding.matchAll(clock)].map(clockTime) }
    : { kind: 'uncertain', revised: correction.test(normalized) && correctsTime };

  if (tentative.test(clause)) return uncertain;
  if (chooseOpen.test(clause)) return { kind: 'defer' };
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
  if (assent.test(clause) || acknowledgedCan.test(clause)) return { kind: 'assent' };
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
  if (/^(?:do (?:i|you) need|must i|am i required)\b/.test(words) &&
      /\b(?:medical details|(?:my |the )?symptoms|diagnosis|doctor's note)\b/.test(words)) {
    return 'In this rehearsal, you can simply tell me you’re unwell and can’t come in.';
  }
}

export function sideQuestion(s: string) {
  const words = normalize(s);
  return /^(?:who(?:'s| is| will)?|what|how|why|can|could|do|does|will|are|is|am|should|would|when)\b/.test(words) &&
    /\b(?:cover(?:age|ing)?|your (?:role|job)|who (?:are you|am i (?:talking|speaking) to)|replacement|sick (?:pay|leave)|policy|doctor's note|schedule|shift)\b/.test(words) &&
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
