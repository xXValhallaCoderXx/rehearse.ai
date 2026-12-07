# Session events v1

Run these commands from a clean checkout with Node 24.21.0. The fixtures use Node built-ins and synthetic caller turns. Each runner invocation prints one JSON object per fixture with events, outbound commands, dropped chunks and the final state.

```sh
node --test test/session-contract.test.ts
node test/fixtures/run.ts replay-open
node test/fixtures/run.ts
```

| Component | Interface and ownership |
| --- | --- |
| Scene · REH-6 | Record Morgan’s planned words and proposals, interpret final caller utterances, and record an evidence-backed agreement or deferral. |
| Session and replay · REH-7 | Allocate run-local attempt and reply IDs, order events, save the checkpoint, preserve session preferences, and select the active and kept attempts. Own stop and cancellation. |
| Recap · REH-8 | Read the kept attempt’s proposal, decision and supporting events. Distinguish agreement, explicit deferral and uncertainty. |
| Transport · REH-18 | Report observed speech and disconnect evidence. Apply pace on speech dispatch, cancel queued speech, and correlate provider reports to outbound replies. |
| Contract · REH-14 | [Event and command types](../src/session/contract.ts), [fake streaming responder](../src/session/fake-responder.ts) and [importable fixture runner](../test/fixtures/run.ts). Route changes to the REH-4 integrator. |

The [reference driver](../test/fixtures/session.ts) starts at the saved calling-in-sick checkpoint. Fixture steps supply the scene interpretation of each utterance explicitly. Consumers can import `runFixture(name)` or drive a `FixtureSession` with their own `TextResponder`.

## Evidence for a time

Every event has `v`, an anonymous `runId` and a session-wide `seq`. A proposal and explicit acceptance must refer to the same time and attempt. The scene marks the spoken prefix through the significant words as `throughText`. A correlated playback report can establish those words even if the rest of the reply was interrupted. Sending the last text chunk establishes only that all text was sent.

| Fixture | Evidence | Exact kept recap |
| --- | --- | --- |
| `agreed` | Morgan’s four-o’clock offer plays and the caller explicitly accepts it. | You agreed to check in at four o’clock. |
| `open` | The caller hears the offer and explicitly defers. | Tomorrow is open. |
| `interrupted` | Morgan plans four. Only “Could you check in at” plays. The caller says “Okay.” | I couldn’t confirm a check-in time. |
| `five-pending` / `five-agreed` | “I can call at five” proposes five. Morgan plans “Yes, five works.” Playback through “Yes,” leaves five pending. Playback covering the acceptance confirms five. | Pending · I couldn’t confirm a check-in time. Agreed · You agreed to check in at five o’clock. |
| `unattributed` | The reported words contain four, but the adapter cannot identify the reply. | I couldn’t confirm a check-in time. |

For example, `agreed` records these events. References are sequence numbers within the run.

```jsonl
{"v":1,"runId":"agreed","seq":5,"attemptId":"A1","type":"time.proposed","by":"morgan","replyId":"R1","time":"four o’clock","throughText":"Could you check in at four o’clock"}
{"v":1,"runId":"agreed","seq":6,"attemptId":"A1","type":"playback.reported","replyId":"R1","status":"complete","playedText":"Could you check in at four o’clock?"}
{"v":1,"runId":"agreed","seq":7,"attemptId":"A1","type":"caller.utterance","text":"Yes, I’ll check in at four."}
{"v":1,"runId":"agreed","seq":8,"attemptId":"A1","type":"decision.recorded","outcome":"agreed","time":"four o’clock","proposalSeq":5,"playbackSeq":6,"utteranceSeq":7}
```

## Reply identity, replay and ending a call

The application binds `{runId, attemptId, replyId}` before invoking the responder. Each chunk carries that identity through the queue to dispatch. The transport associates the outbound talk cycle with the reply and reports its cumulative spoken prefix. Twilio’s interruption message supplies `utteranceUntilInterrupt` and `durationUntilInterruptMs`. When attribution is ambiguous, emit `playback.reported` with both IDs null and retain the run ID. A report’s arrival order alone cannot establish which attempt spoke. [Twilio WebSocket messages](https://www.twilio.com/docs/voice/conversationrelay/websocket-messages)

In `replay-open`, A1 agrees to four and requests slower speech. `attempt.replayed` at sequence 13 activates A2. It cancels R2, restores C1 and issues R3 with the exact stored words at slow pace. A queued A1 chunk is dropped at dispatch. After A2 defers, a delayed interruption for A1/R2 arrives at sequence 19. It remains in A1’s history. A2’s decision still references its own utterance at sequence 16. Morgan finishes the slow A2 reply, the caller keeps A2 and the coach says “Tomorrow is open.” Session pace and extra wait survive the rewind.

| Input | End reason | Fixture |
| --- | --- | --- |
| Explicit spoken stop, including during replay | `stop` cites the caller utterance | `stop` |
| Confirmed call ending | `hangup` includes `endedBy`; use `unknown` unless evidence identifies the caller | `hangup` |
| Unexplained socket close | `transport_lost` | `transport-lost` |
| Kept recap finishes playing | `completed` | `agreed`, `open`, `replay-open` |

Stop, hang-up and transport loss abort generation, cancel outstanding playback and close once. Late chunks and duplicate close reports produce no further speech or redial. A network failure stays distinct in feasibility reporting. [Twilio connection-drop guidance](https://www.twilio.com/docs/voice/conversationrelay/best-practices#handling-connection-drops)


## Live rehearsal

The preview uses the experiment plan’s checkpoint and provisional coach script. REH-1 owns the final read-aloud and wording. [Experiment plan](https://linear.app/xxvalhallaxx/document/mvp-experiment-plan-and-decision-criteria-9a0216fc2e91)

`Rehearsal` owns the intro, absence, follow-up and coach reflection. Each attempt records the question awaiting an answer in `question.asked`, with its speaker, expected answer, reply ID and any proposal reference. When attributable playback reaches an offered time, `question.heard` links the proposal to that playback report. Morgan’s free replies receive the current choice, caller turns from this attempt and attributable, cumulatively played Morgan words. The application supplies the checkpoint, offers, acceptance of a caller’s proposal, factual readback and controls. [Scene](../src/session/rehearsal.ts) · [Provisional script](../src/session/script.ts)

“Sure” at the checkpoint moves on to choosing a time. “Five” in response to a request for a time creates a caller proposal. A coach acknowledgment or a request for extra time preserves the outstanding question and its evidence. “Repeat the question” returns to that question in the asking speaker’s voice at the current pace, and a literal repeat keeps the offer’s playback evidence. A side question can receive a brief answer before the same question resumes. Words in the same turn that follow or precede the side question still change the choice. “What time does tomorrow’s shift start? Actually, leave tomorrow open” answers the question and leaves tomorrow open. When Morgan resumes a heard offer after a detour, she uses words Relay can attribute. A bare assent settles the offer only after playback of that restatement reaches the time. Until then, “Okay” can acknowledge the detour, and Morgan asks again. An ending chosen before a detour still hands back to the coach once the detour reply plays. Continued uncertainty brings in the coach with an example and the choice to retry or stop. During an explicit thinking pause, the caller has the floor. With extra thinking time, an unfinished final stays in `caller.fragment` until a continuation completes one `caller.utterance`.

“Try again” restores the checkpoint question in a new attempt and carries pace and wait preferences forward. If two attempts sent the same words, even an earlier full playback report can arrive again. Such a report stays unattributed. A short assent then prompts a distinguishable offer or a request for the learner’s own time. Settling the new offer requires playback in this attempt followed by fresh assent.

When the coach offers help, the session records the coach’s question and retains Morgan’s underlying question. Saying “Okay” to the coach returns to Morgan. The learner can answer the same offer once Morgan’s restatement has played through the time.

A reminder reads back the recorded time. The learner can comment on the exercise or ask what an option means and still keep the recorded decision. An explicit choice such as “leave tomorrow open” changes it, as does “do that” immediately after Morgan explains that option. A correction and a request to read it back in the same turn produce one reply with the updated choice. A request for slower speech in that turn applies to the reply.

A withdrawal can use a shorter form of the agreed time. After agreement on four PM, “I cannot do four” reopens the choice, while “I cannot do four AM” leaves four PM in place. When the period of an agreement is unknown and the withdrawal could refer to it, Morgan reopens the choice and asks for clarification.

If an offer is interrupted before the time plays, a caller who independently names the time makes a new proposal. It becomes an agreement when Morgan’s acceptance plays. When a caller proposes the same time again, Morgan uses wording that Relay can distinguish from earlier replies. The second agreement cites playback from its own attempt.

The Relay adapter matches reported words to a unique, contiguous prefix of a sent reply. Matching text from multiple replies leaves attribution unknown. An interruption whose words match only earlier replies leaves the current reply playing. Before sending a chunk, applying playback to a choice, or issuing queued coaching, the application checks the originating reply, attempt and proposal or decision. A slower dispatch selects the same speaker’s ElevenLabs Flash v2 voice at 0.8 speed using a Relay language message. Normal speed is 1.0. Coach and Morgan have distinct voices. [Voice configuration](https://www.twilio.com/docs/voice/conversationrelay/voice-configuration) · [Relay messages](https://www.twilio.com/docs/voice/conversationrelay/websocket-messages)

### REH-8 handoff

Pass a synchronous `recap(ending: KeptEnding): string` to `createApp` to supply the spoken recap. The first keep freezes `runId`, `attemptId`, `keepSeq`, the latest proposal, the current decision and the selected attempt’s events through the keep. A deferred decision can retain the offer it declined. A reopened choice has a null decision. For agreement, look up the cited proposal, caller utterance and playback sequence in `evidence`. The default preview uses the published fixture wording. The snapshot lives in call memory. Runtime logging emits redacted events. [Types](../src/session/contract.ts)

A clear spoken exit ends any stage immediately as `stop`, including a hold, replay or recap. A softened request such as “If you don’t mind, please stop the call” is still an exit. A hypothetical (“If I stumble, end the call”) or a question about the controls (“What’s the difference between pause and stop?”) is not. The coach answers a question about the controls and the pending question resumes. It cancels active and queued speech and closes the session once. A connected call ends as `completed` after full, attributed playback of its own recap. The first keep starts one 30-second deadline. Expiry ends the connected call as `recap_timeout`. `recap.delivery` cites the keep sequence and reports `confirmed` on completion or `unconfirmed` on stop, hang-up, transport loss or expiry. The existing disconnect grace period distinguishes signed hang-up from transport loss.

Run `npm test` to exercise both ending orders, partial and stale playback, delayed generation and coaching, detours and question recovery, thinking time, pace and terminal delivery through the signed adapter.

## Student-led preview (REH-21)

The student-led coach is an opt-in preview for comparison with the scripted rehearsal. The shared line never serves it. `createApp` serves the baseline unless it is given `coach`, or `assignArm`. Only `src/server.ts` sets `assignArm`, and only when the deployment sets `REHEARSE_PREVIEW_ARMS=paired`. Paired calls alternate the two arms in pairs, the first arm of each pair at random. The TwiML is the same for both arms. Neither arm is announced. `arm.assigned` is logged at connect.

| | Scripted baseline | Student-led preview |
| --- | --- | --- |
| Shared student context ([`eval/reh-21/context.json`](../eval/reh-21/context.json)) | Not read | Read once into the coach greeting and instructions |
| Model, voices, turn settings | `gpt-5.4-mini`; Morgan and coach Flash v2 voices; Relay defaults | The same. A practice role speaks in Morgan’s voice. |
| Coach replies | Fixed wording | Model replies, at most two short sentences. The coach can ask one clarifying question, offer a phrase, or play a named role. |
| Morgan’s scene, times and agreements | Application | The same application paths |

The coach replaces only the scripted coaching turns: the greeting, the introduction except a whole request to start, help and example requests, and the words the scene cannot place. A coach turn during Morgan’s scene supersedes her pending offer, as the scripted help does. A following “okay” returns to Morgan, and only a restatement heard through the time can settle it.

Each coach reply starts with a tag, `[coach]` or `[role: the …]`. The tag is resolved before any word is sent, and never sent. A malformed tag, or a role named Morgan, falls back to the coach. A new role starts the student’s own practice (`open`). It clears Morgan’s proposal and decision in that attempt, and records `choice.reopened` when there was one. The application says “I’ll be the …” before the role’s first words. The first complete role line is the checkpoint (`O1`, `O2`, …) that “try again” replays word for word in a new attempt. The coach releases words one phrase at a time. A phrase that claims an application action (“I’ll end the call”, “we agreed on four” outside a role-play) is replaced by fixed words that name the control, and the reply ends. `guard.replaced` records the claim type.

Stop, pause, repeat, pace, try again and keep run before the coach and are unchanged. A keep in the student’s own practice gives a fixed recap. It quotes only the last thing the student said to the role in the kept attempt. Diagnostics record token counts and estimated cost for each finished model reply, `model.cancelled` for one that ended unpriced, and no words or role names.

`REHEARSE_TEST_ARM=student-led npm test` runs the signed suites against the preview. The greeting keeps its scripted wording, and coach turns are answered by a stand-in with the scripted help’s content. `test/golden.test.ts` checks that the baseline still reproduces wire frames and session events recorded on the baseline commit. `npm run eval:reh21` replays fixed student turns against both arms with the real model.
