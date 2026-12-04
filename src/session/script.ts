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
export const stopRequested = (s: string) => /^(?:(?:okay|please|i(?:'d like| want) to|can we|let's)[, ]+)*stop(?: (?:the |this )?(?:call|practice|rehearsal|here|now))?(?:[, ]+please)?[.!?]*$/i.test(s);
export const holdRequested = (s: string) =>
  /^(?:(?:please|can you|could you)[, ]+)*(?:hold on|hang on|one moment|just a (?:second|moment)|(?:give me|i need) (?:a|one) (?:second|moment|minute)(?: to (?:think|answer))?|wait(?: a (?:second|moment))?|pause)(?:[, ]+please)?[.!?…]*$/.test(s);
export const retryRequested = (s: string) => /\b(?:rewind|retry|try (?:it |that )?again|start (?:over|again)|go back to (?:the |that )?checkpoint|replay(?: the checkpoint)?)\b/.test(s) && !/\b(?:don't|do not|no need to)\b/.test(s);
const repeatRequest = /^(?:(?:please|can you|could you|would you)\s+)*(?:repeat(?: (?:it|that|yourself|(?:the|your) (?:last )?(?:line|part|question|checkpoint)|what you (?:just )?said))?|say (?:that|it) again|run that by me again|one more time)(?: for me)?(?:[, ]+please)?[.!? ]*$/;
export const repeatRequested = (s: string) => repeatRequest.test(s);
export const keepRequested = (s: string) => /^(?:(?:yes|okay|please|let's|i(?:'d like| want) to)[, ]+)*keep(?: (?:this|that|it|the|my)(?: (?:ending|one|attempt|take|version|choice))?)?(?:[, ]+please)?[.!?]*$/.test(s);
const asksChoice = (s: string) => /\b(?:did we (?:ever |actually )?(?:agree|decide|settle|arrange)|(?:we|i) agreed (?:on|to)|what (?:did (?:you and i|i)|have we) (?:decide|agree)|did (?:you|i) (?:commit|agree)|what(?:'s| is| was) (?:our|the agreed) (?:plan|time)|(?:remind|tell) me what we (?:decided|agreed))\b/.test(s);
export const isAbsence = (s: string) => /\b(?:sick|unwell|ill|under the weather|not (?:feeling )?well|(?:can't|cannot|won't|unable to|not able to) (?:be (?:there|in)|(?:come|make it|get) in|make (?:it|my shift|the shift)|work today)|(?:miss|missing) (?:my|the|today's) shift|call(?:ing)? (?:in|out))\b/.test(s);
export const startsScene = (s: string) => /\b(?:start|begin|ready|let's (?:go|do (?:it|this))|talk to morgan|straight (?:in|away))\b/.test(s);
export const wantsExample = (s: string) => /\b(?:example|show me how|demonstrat\w*|sample)\b/.test(s);
export function unfinished(s: string) {
  if (/^(?:yes|sure|okay)[, ]+i can[.! ]*$/.test(s)) return false;
  // In a time question the object of “at” or “by” can already be at the start of the sentence.
  if (askTime.test(s) && /\b(?:call|ring|phone|check in|check back)(?: (?:you|back|in))* (?:at|by)[?.! ]*$/.test(s)) return false;
  return /(?:\b(?:i|we|i'm|i'll|can|could|would|will|to|at|by|and|but|because|uh|um)|\.{3}|…)[.,!? ]*$/.test(s);
}

const requestLead = /(?:(?:please|can you|could you|would you|can i have|could i have|i'd like(?: you to)?|i need(?: you to)?|i want(?: you to)?|give me|allow me|use|go back to)\s+)*/;
const slower = /(?:(?:speak|talk|go)\s+)?(?:(?:a little|a bit)\s+)?(?:more\s+)?(?:slower|slowly)|slow (?:it )?down/;
const normalPace = /(?:(?:speak|talk|go) at (?:a |your )?)?(?:normal|regular) (?:pace|speed)|speed (?:back )?up/;
const normalWait = /(?:normal|usual) wait|no extra (?:thinking )?time/;
const extraWait = /(?:extra|more) (?:thinking )?time(?: to think)?|time to think|wait longer/;
const preferenceRequest = new RegExp(`\\b${requestLead.source}(?:(${slower.source})|(${normalPace.source})|(${normalWait.source})|(${extraWait.source}))\\b`, 'g');

/** Keep the rest of a combined request available for scene interpretation. */
export function preferences(s: string) {
  const changes: Partial<Preferences> = {};
  const remainder = s.replace(preferenceRequest, (_match, slow, normal, usualWait) => {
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
const chooseOpen = new RegExp(`^(?:(?:okay|ok|yes|sure|well|please|just)[, ]+)*(?:(?:${openLead.source} (?:just )?)?${openAction.source}|(?:how|what) about ${openTopic.source})(?: (?:for now|instead))?(?:[, ]+(?:please|thanks))?[.!? ]*$`);
const decline = /\b(?:rather not|prefer not|can't|cannot|won't|don't want to|not ready to) (?:say|promise|commit|agree|call|check in|pick|set)|\b(?:no time yet|no check[- ]in)|^(?:no|nope|not yet|not today|not right now)(?: thanks)?[.! ]*$/;
const refusal = /\b(?:no (?:way|chance|possibility)|(?:any time|anything) (?:but|except)|(?:can't|cannot|can not|won't|will not|unable to|can no longer|not able to) (?:do|call|make|check|ring|phone|commit)|(?:won't|doesn't|will not|does not|no longer) work|take (?:it|that) back)\b/;
const tentative = /\b(?:might|maybe|perhaps|possibly|probably|not sure|unsure|know more|clearer picture|better (?:idea|sense)|if|depending|we'll see|i guess)\b/;
const askTime = /\b(?:what time|when (?:should|can|could|would|do|shall)|(?:suggest|pick|give me|have) a time|time (?:in mind|would (?:suit|work))|how late|(?:a good|a particular|a specific|a preferred) time|what hour)\b/;
const asksForChange = /^(?:(?:can|could|would|may|shall) (?:i|we|you)|let's|i(?:'d like| want| need) to|please|what|how about|when|is there|change|switch|move|reschedule|pick|suggest|try|choose)\b/;
const newTime = /\b(?:reschedule|(?:change|switch|move) (?:it|that|(?:the |our )?(?:check[- ]in )?time)|(?:different|another|other|new|alternative) (?:check[- ]in )?time|instead)\b/;
const assent = /^(?:(?:yes|yeah|yep|sure|okay|ok|alright|all right|sounds good|that's fine|that(?:'s good| works(?: for me)?)|works for me|agreed|absolutely|i agree|i will|i can do that)[,.! ]*)+$/;

// Match the entire clause around its single clock expression. An embedded “I can call”
// in a refusal, a quote or a hypothetical cannot authorize Morgan to accept a proposal.
const undertaking = /^(?:(?:i|we)(?:'ll| will| can| could)|(?:can|could|may|shall) (?:i|we)|let's) (?:call(?: you)?(?: back)?|check (?:back|in)(?: with you)?|ring(?: you)?|phone(?: you)?|do|make it|update you|get (?:back|in touch)(?: with you)?)(?: (?:today|tomorrow|later))?(?: at)?$/;
const suggestion = /^(?:how about|what about|could we (?:do|say)|let's (?:do|say|make it)|(?:(?:can|could) we |let's )?(?:change|move|switch) (?:it|that|(?:the |our )?(?:check[- ]in )?time(?: we agreed on)?) to)$/;
const timeWorks = /^(?:works?(?: for me)?|would work(?: for me)?|suits me|is (?:fine|good|ok(?:ay)?)(?: for me)?)$/;

export function interpretChoice(words: string): Choice {
  const normalized = normalize(words);
  const clauses = normalized.split(revisionBoundary);
  const clause = clauses.pop()!.trim();
  const matches = [...clause.matchAll(clock)];
  const time = matches.length === 1 ? clockTime(matches[0]) : undefined;
  // An unclear replacement does not reinstate a time the preceding clause explicitly rejected.
  const preceding = clauses.at(-1) ?? '';
  const uncertain: Choice = refusal.test(preceding) || decline.test(preceding)
    ? { kind: 'withdraw', times: [...preceding.matchAll(clock)].map(clockTime) }
    : { kind: 'uncertain', revised: correction.test(normalized) };

  if (tentative.test(clause)) return uncertain;
  if (chooseOpen.test(clause)) return { kind: 'defer' };
  const declined = decline.test(clause);
  if (matches.length && (declined || refusal.test(clause))) return { kind: 'withdraw', times: matches.map(clockTime) };
  if (declined) return { kind: 'defer' };
  if (refusal.test(clause)) return { kind: 'withdraw', times: [] };
  if (!matches.length && asksForChange.test(clause) && newTime.test(clause) && !/\b(?:not|don't|never)\b/.test(clause)) {
    return { kind: 'changeTime' };
  }
  if (time) {
    const match = matches[0];
    const before = clause.slice(0, match.index).replace(/^(?:(?:yes|yeah|sure|okay|ok|well|please|actually|sounds good|all right)[, ]+)+/, '').trim();
    const after = clause.slice(match.index + match[0].length).replace(/[,.!? ]+$/, '').trim();
    if ((undertaking.test(before) || suggestion.test(before)) && (!after || /^(?:instead|please|today)$/.test(after))) return { kind: 'time', time };
    if ((!before || before === 'at') && timeWorks.test(after)) return { kind: 'time', time };
  }
  if (asksChoice(clause)) return { kind: 'readback' };
  if (askTime.test(clause)) return { kind: 'askTime' };
  if (matches.length) return uncertain;
  if (assent.test(clause)) return { kind: 'assent' };
  return uncertain.kind === 'withdraw' || uncertain.revised || /\b(?:not|uncertain)\b/.test(clause) ? uncertain : { kind: 'other' };
}

const readBackRequest = /^(?:(?:please|can you|could you|would you|will you)\s+)*(?:(?:repeat|read|say) (?:it|that|this|(?:the|our) (?:time|plan|decision)) back(?: to me)?|(?:repeat|read back) (?:what we (?:decided|agreed(?: on)?)|(?:the|our) (?:time|plan|decision)))(?:[, ]+please)?[.!? ]*$/;
const questionLead = /^(?:what|how|why|when|would|will|could|can|does|do|is|are|if|explain|tell me|help me understand|i (?:wonder|want to know)|i'd like to (?:know|understand))\b/;
const asksAboutPossibility = /^(?:what (?:if|happens? if|would happen|(?:would|does) (?:it|that) mean)|how would (?:it|that) work|would it mean|explain|(?:can|could) you explain)\b/;
const clauseSeparator = /([.!?;,]\s+(?:(?:and(?: then)?|then)\s+)?|\s+(?:and(?: then)?|then)\s+|\s+(?=(?:can|could|would) you (?:repeat|read)\b))/;

/** Identify requests for information separately from the words that can change a choice. */
export function sceneTurn(words: string) {
  const parts = normalize(words).split(clauseSeparator);
  let content = '';
  let readBack = false;
  let explanation = '';
  let inOptionQuestion = false;
  for (let i = 0; i < parts.length; i += 2) {
    const separator = parts[i - 1] ?? '';
    const clause = parts[i].trim();
    if (/^[.!?;]/.test(separator) || /^(?:actually|on second thought|let's|please)\b/.test(clause)) inOptionQuestion = false;
    const question = clause.replace(/^(?:(?:actually|so|please)[, ]+)+/, '');
    if (openTopic.test(question) && !chooseOpen.test(question) &&
        (questionLead.test(question) || /^(?:leaving|keeping|deciding)\b/.test(question))) {
      explanation = openExplanation;
      inOptionQuestion = true;
    } else if (asksAboutPossibility.test(question) &&
        (singleClock.test(question) || /\b(?:call(?:ed|ing)?|check[ -]in|check(?:ing)? in|time)\b/.test(question))) {
      explanation = timeExplanation;
      inOptionQuestion = true;
    } else if (readBackRequest.test(question) || repeatRequested(question) ||
        (asksChoice(question) && questionLead.test(question) && interpretChoice(clause).kind === 'readback')) {
      readBack = true;
    } else if (!inOptionQuestion) {
      // “If we leave tomorrow open, I can call at six” describes one possibility.
      content += (content ? separator : '') + clause;
    }
  }
  if ((readBack || explanation) && /^(?:actually|please|okay|ok|so|well)?[,.!? ]*$/.test(content)) content = '';
  return { choice: interpretChoice(content), readBack, explanation };
}
