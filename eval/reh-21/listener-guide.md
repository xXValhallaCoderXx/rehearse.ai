# REH-21 listening guide

Use this guide for two things on the REH-21 preview line:

- the owner's own calls, which measure audible delay
- short sessions with a willing learner and teacher

The guide never names the two coaches, and nobody should say which is which until all feedback is written down.

## Before a session

- **Line.** Call only the TwiML app **Rehearse AI – REH-21 preview**: Twilio Console › Voice › TwiML Apps › “Test call with Twilio Client”. Never use the shared **Rehearse AI** app. It stays on the reviewed baseline.
- **Content.** Keep everything fictional. Nobody gives a real name, school, workplace, phone number or health detail. Make up a situation, or use the prepared goal: calling Morgan to say you're sick, then settling tomorrow's check-in.
- **Recording.** Nothing is recorded. The service logs event types, lengths and timings, never the words. Twilio call recording isn't turned on for this app. Tell the participants this before starting.
- **Order.** The preview chooses the coach for each call. Calls come in pairs, one with each coach, and each pair starts with a randomly chosen coach. Make two calls in a row, and call them “first call” and “second call”.
- **Stopping.** The participant can say “stop” at any time, and can stop the session altogether without giving a reason.

## During each call (about 3 minutes)

Ask the participant to try at least one of these, in their own words:

1. Start the prepared practice, or bring up something different.
2. Ask for help finding a phrase.
3. Correct the coach when it guesses wrong, such as “No, that's not what I meant.”
4. Ask to wait, then carry on.
5. Finish or stop.

## Questions after both calls

Write down the answers in the participant's words. Keep the learner's and the teacher's answers separate.

1. In which call did the coach understand what you meant? What made that clear or unclear?
2. When the coach got something wrong, was it easy to correct? In which call?
3. Did you have enough room to answer, or did you feel rushed or talked over?
4. Which call would you rather practise with again, and why?
5. Anything confusing, uncomfortable or wrong?

## Owner check: audible delay

The goal is to measure, for each coach, how long it takes from the moment you **stop speaking** to the **first word you hear**.

- Make at least one call with each coach. Each pair of calls covers both.
- In each call, time at least five turns with a phone stopwatch.
- Note whether each reply came from the coach's own words or the app's fixed lines. The fixed lines repeat word for word, such as “Coach here…” or the greeting.

| Call | Turn | What you said | Delay (s) | Notes |
| --- | --- | --- | --- | --- |
| first | 1 | | | |
| … | | | | |

These are stopwatch estimates, and the results will say so. The server's first-text times come from the service logs and are reported separately. Any turn you don't time is reported as “not measured”.

## Reporting

The answers are reported as **human feedback**, apart from the synthetic results. Each answer names its role (learner, teacher or owner) and its call order (first or second call). After the answers are written down, the owner can match each call to its coach in the Railway logs, using the `arm.assigned` record at the call's start time.
