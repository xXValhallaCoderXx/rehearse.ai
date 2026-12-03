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
