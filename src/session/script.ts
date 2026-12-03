import type { Decision, Preferences } from './contract.ts';

// Provisional experiment script, pending the REH-1 read-aloud.
export const greeting = 'I’m your practice coach. This is an AI rehearsal for calling in sick. ' +
  'You can ask for an example or start with Morgan now. Say repeat, ask for extra thinking time, or say stop at any point.';
export const checkpointLine =
  'Thanks for letting me know. I’ll mark you out today. Could you check in later about tomorrow’s shift?';
export const offer = { time: 'four o’clock', text: 'Could you check in at four o’clock?', throughText: 'Could you check in at four' };
export const reflection = 'Coach here. What did you and Morgan decide? You can keep this ending or try again.';
export const clarify = 'Would you like to choose a check-in time, or leave tomorrow open?';

export function recapWording(decision?: Decision | null) {
  if (decision?.outcome === 'agreed') return `You agreed to check in at ${decision.time}.`;
  return decision?.outcome === 'deferred' ? 'Tomorrow is open.' : 'I couldn’t confirm a check-in time.';
}

export function readback(decision?: Decision) {
  if (decision?.outcome === 'agreed') return `We agreed to check in at ${decision.time}.`;
  return decision?.outcome === 'deferred' ? 'We left tomorrow open.' : 'We haven’t agreed on a check-in time.';
}

export const normalize = (words: string) => words.toLowerCase().replace(/[’‘]/g, "'").trim();
export const stopRequested = (s: string) => /^(?:(?:okay|please|i(?:'d like| want) to|can we|let's)[, ]+)*stop(?: (?:the |this )?(?:call|practice|rehearsal|here|now))?(?:[, ]+please)?[.!?]*$/i.test(s);
export const holdRequested = (s: string) => /^(?:please[, ]+)?(?:hold on|hang on|one moment|just a (?:second|moment)|give me a (?:second|moment)|wait(?: a (?:second|moment))?|pause)(?:[, ]+please)?[.!?…]*$/.test(s);
export const retryRequested = (s: string) => /\b(?:rewind|retry|try (?:it |that )?again|start (?:over|again)|go back to (?:the |that )?checkpoint|replay(?: the checkpoint)?)\b/.test(s) && !/\b(?:don't|do not|no need to)\b/.test(s);
export const repeatRequested = (s: string) => /\b(?:repeat|say (?:that|it) again|run that by me again|one more time)\b/.test(s);
export const keepRequested = (s: string) => /^(?:(?:yes|okay|please|let's|i(?:'d like| want) to)[, ]+)*keep(?: (?:this|that|it|the|my)(?: (?:ending|one|attempt|take|version|choice))?)?(?:[, ]+please)?[.!?]*$/.test(s);
export const asksChoice = (s: string) => /\b(?:did we (?:ever |actually )?(?:agree|decide|settle|arrange)|(?:we|i) agreed (?:on|to)|what (?:did (?:you and i|i)|have we) (?:decide|agree)|did (?:you|i) (?:commit|agree)|what(?:'s| is| was) (?:our|the agreed) (?:plan|time)|(?:remind|tell) me what we (?:decided|agreed))\b/.test(s);
export const isAbsence = (s: string) => /\b(?:sick|unwell|ill|under the weather|not (?:feeling )?well|(?:can't|cannot|won't|unable to|not able to) (?:be (?:there|in)|(?:come|make it|get) in|make (?:it|my shift|the shift)|work today)|(?:miss|missing) (?:my|the|today's) shift|call(?:ing)? (?:in|out))\b/.test(s);
export const startsScene = (s: string) => /\b(?:start|begin|ready|let's (?:go|do (?:it|this))|talk to morgan|straight (?:in|away))\b/.test(s);
export const wantsExample = (s: string) => /\b(?:example|show me how|demonstrat\w*|sample)\b/.test(s);
export const unfinished = (s: string) => !/^(?:yes|sure|okay)[, ]+i can[.! ]*$/.test(s) && /(?:\b(?:i|we|i'm|i'll|can|could|would|will|to|at|by|and|but|because|uh|um)|\.{3}|…)[.,!? ]*$/.test(s);

export function preferences(s: string): Partial<Preferences> {
  const change: Partial<Preferences> = {};
  if (/\b(?:slower|slowly|slow down|slow it down)\b/.test(s)) change.pace = 'slow';
  if (/\b(?:normal (?:pace|speed)|regular speed|speed (?:back )?up)\b/.test(s)) change.pace = 'normal';
  if (/\b(?:(?:extra|more) (?:thinking )?time|time to think|wait longer)\b/.test(s)) change.wait = 'extra';
  if (/\b(?:normal wait|usual wait|no extra (?:thinking )?time)\b/.test(s)) change.wait = 'normal';
  return change;
}

const hours = ['twelve', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven'];
const clock = /\b(1[0-2]|0?[1-9]|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?::([0-5]\d)|[ -](fifteen|thirty|forty[- ]five))?(?:\s*o'clock)?(?:\s*(a\.?m\.?|p\.?m\.?))?\b/g;
function clockTime(match: RegExpMatchArray) {
  const [, h, minute, spokenMinute, meridiem] = match;
  const hour = /^\d+$/.test(h) ? hours[Number(h) % 12] : h;
  const period = meridiem?.replace(/\./g, '').toUpperCase();
  if (minute && minute !== '00') return `${hours.indexOf(hour) || 12}:${minute}${period ? ' ' + period : ''}`;
  if (spokenMinute) return `${hours.indexOf(hour) || 12}:${spokenMinute === 'fifteen' ? '15' : spokenMinute === 'thirty' ? '30' : '45'}${period ? ' ' + period : ''}`;
  return hour + (period ? ' ' + period : ' o’clock');
}

export const correction = /\b(?:actually|on second thought|i mean|scratch that|changed my mind)\b/;
export const withdrawal = /\b(?:(?:won't|doesn't|will not|does not|no longer) work|(?:can't|cannot|can no longer) make (?:it|that|the time)|take (?:it|that) back)\b/;
type Choice = { kind: 'defer' | 'askTime' | 'assent' | 'uncertain' | 'other' } | { kind: 'time'; time: string };

const leaveOpen = /\b(?:leave|keep) (?:it |that |things |tomorrow(?:'s shift)? )?(?:open|undecided)|\b(?:decide|figure (?:it|that) out) later/;
const decline = /\b(?:rather not|prefer not|can't|cannot|won't|don't want to|not ready to) (?:say|promise|commit|agree|call|check in|pick|set)|\b(?:no time yet|no check[- ]in)|^(?:no|nope|not yet|not today|not right now)(?: thanks)?[.! ]*$/;
const tentative = /\b(?:might|maybe|perhaps|possibly|probably|not sure|unsure|know more|clearer picture|better (?:idea|sense)|if|depending|we'll see|i guess)\b/;
const askTime = /\b(?:what time|when (?:should|can|could|would|do|shall)|(?:suggest|pick|give me|have) a time|time (?:in mind|would (?:suit|work))|how late|(?:a good|a particular|a specific|a preferred) time|what hour)\b/;
const assent = /^(?:(?:yes|yeah|yep|sure|okay|ok|alright|all right|sounds good|that's fine|that(?:'s good| works(?: for me)?)|works for me|agreed|absolutely|i agree|i will|i can do that)[,.! ]*)+$/;
const alternative = /\b(?:how about|what about|could we (?:do|say)|let's (?:do|say|make it))\b/;
const undertaking = /\b(?:(?:i|we)(?:'ll| will| can| could)|(?:can|could|may|shall) (?:i|we)|let's) (?:call(?: you)?(?: back)?|check (?:back|in)|ring(?: you)?|phone(?: you)?|do|make it|update you|get (?:back|in touch))\b/;
const timeWorks = /\b(?:works(?: for me)?|is (?:fine|good)|would work|suits me|is (?:okay|ok))\b/;

export function interpretChoice(words: string): Choice {
  // Consider the revised clause, including a replacement time in “not four, but I can call at five.”
  const s = normalize(words).split(correction).at(-1)!.trim().replace(/^[:, ]+/, '');
  const revised = s.split(/\bbut (?=(?:i|we) (?:can|will) (?:check|call|do|make))/).at(-1)!;
  if (tentative.test(revised)) return { kind: 'uncertain' };
  if (leaveOpen.test(revised) && !/\b(?:don't|not|never) (?:want to )?(?:leave|keep)\b/.test(revised)) return { kind: 'defer' };
  if (decline.test(revised)) return { kind: 'defer' };
  if (askTime.test(revised)) return { kind: 'askTime' };
  if (assent.test(revised)) return { kind: 'assent' };

  const match = [...revised.matchAll(clock)];
  if (match.length) {
    // Accept a clock expression only when the surrounding words actually propose or assent to it.
    // Modifiers we cannot preserve (e.g. “quarter to five” or “five-ish”) get clarification.
    const position = match[0].index!;
    const before = revised.slice(0, position);
    const after = revised.slice(position + match[0][0].length);
    const approximate = /\b(?:around|between|about|before|after|by|past|to|until|over)\s*$/.test(before) &&
      !/(?:what|how) about\s*$/.test(before);
    const unsupported = !/^(?:[.!?, ]*|\s+(?:(?:would work|works?|suits me|is (?:fine|good|ok(?:ay)?))(?: for me)?|instead|please|today)[.!?, ]*)$/.test(after);
    const negative = /\b(?:not|never|don't|can't|cannot|won't|couldn't|wouldn't|doesn't|instead of)\b/.test(revised);
    const time = match.length === 1 ? clockTime(match[0]) : undefined;
    if (time && !approximate && !unsupported && !negative &&
        (alternative.test(before) || undertaking.test(before) || timeWorks.test(after))) return { kind: 'time', time };
    return { kind: 'uncertain' };
  }
  if (withdrawal.test(s) || correction.test(normalize(words)) || /\b(?:not|uncertain)\b/.test(s)) return { kind: 'uncertain' };
  return { kind: 'other' };
}
