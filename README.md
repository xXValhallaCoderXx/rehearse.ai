# Rehearse

Rehearse is a phone rehearsal prototype. This service provides the HTTP foundation for a practice call with Morgan, a fictional supervisor.

## Run locally

From the repository root, with nvm installed:

```sh
nvm install
nvm use
npm ci
npm run dev
```

Node 24.21.0 includes npm 11.19.0. Startup and tests require no credentials or environment file. The service listens on all interfaces, on port 3000 by default. Set `PORT` in the process environment to override it.

From a second terminal:

```sh
curl -i http://127.0.0.1:3000/health
```

Expect HTTP 200 and `{"status":"ok"}`.

## Test and run the compiled service

Stop the development server with Ctrl-C, then run:

```sh
npm run typecheck
npm test
npm run build
npm start
```

Pull requests target `main`. Coordinate shared package, lockfile and CI changes with the REH-13 owner during bootstrap.

For credential-free rehearsal traces and the interfaces shared by voice, scene, replay and recap, see the [v1 session contract](docs/session-contract.md).

## Run a live Morgan turn

From the project root, install dependencies with `npm ci` and build once with `npm run build`. Supply the project's scoped `OPENAI_API_KEY` in the server environment. The local check also reads the ignored `.env.local` or `.env`. On the host, use the service's runtime secret store. Set `OPENAI_MODEL` to override the default `gpt-5.4-mini`. Each invocation makes one streaming Responses request, capped at 128 output tokens. The REH-17 checks share a US$1 budget. [OpenAI model and standard text rates](https://developers.openai.com/api/docs/models/gpt-5.4-mini)

```sh
npm run morgan:live -- 'Four might work. Actually, can I leave tomorrow open?'
```

Replace the quoted argument with a teammate’s exact fictional caller words to try another turn. Each turn starts after Morgan has accepted today’s absence and offered four as a possible check-in. Read her actual reply before judging the caller’s choice. The command prints the exact exchange, requested and returned model, first speakable phrase and elapsed milliseconds, token usage, available rate-limit headers, and estimated US dollars. The timer starts at request dispatch and stops at the first word-bearing phrase ending in punctuation, or at successful completion for an unpunctuated reply. A null cost means billing is pending. Set `MORGAN_TEST_REGION` if you know the local execution region.

Insert `--cancel` before the quoted words to abort on the first text delta. A successful cancellation reports `cancelled` and zero further chunks. A timeout after ten seconds or a quota error yields one recovery line and a failure exit code. The output records recovery speech separately from Morgan’s generated words. Normal startup, tests and CI use no project credentials.

Run the same command inside the deployed service to verify its OpenAI access. The report includes Railway’s region, deployment ID and Git SHA when supplied by the runtime. For scene integration, create `const respond = createMorganResponder()` and iterate `respond({ ref, sceneFacts, callerText }, signal)`. The iterator yields v1 `TextChunk` values and returns the run evidence at completion. [Morgan adapter](src/model/morgan.ts) · [Streaming event reference](https://developers.openai.com/api/docs/guides/streaming-responses)

## Inbound practice call

On the pinned runtime, run `npm ci && npm run build`. Supply `TWILIO_AUTH_TOKEN` from the account that owns the dedicated number, plus the existing `OPENAI_API_KEY`, in an ignored local env file or the Railway service Variables. Set `PUBLIC_BASE_URL` to the externally reachable HTTPS origin. The webhook and WebSocket upgrade use that origin for signature validation behind the tunnel or Railway proxy.

For a local call, start `cloudflared tunnel --url http://127.0.0.1:3000`. Set `PUBLIC_BASE_URL` to the HTTPS origin it prints and start the built service from the worktree:

```sh
PORT=3000 node --env-file=.env dist/server.js
```

On the dedicated number, set the primary voice webhook (**A call comes in** in the legacy Console) to **HTTP POST** at `https://<public-host>/twilio/voice`. The TwiML supplies `wss://<public-host>/twilio/relay/` and the signed `/twilio/voice/end` callback. Use `npm start` on Railway with the hosted HTTPS origin and runtime secrets. [Twilio number configuration](https://www.twilio.com/docs/voice/quickstart/server)

The coach offers an example or an immediate start. Tell Morgan you’re calling in sick to reach the checkpoint. Ask for a time, propose another, or leave tomorrow open. Ask “What did we decide?” to hear the current choice. After the coach’s reflection, say “Keep this ending” or “Try again.” Rewind restores the checkpoint and the caller’s preferred pace and thinking time. “Hold on” gives the caller the floor. “Stop, please” ends the call.

Each connected call uses one service process. Full recap playback ends the rehearsal. A connected call without that confirmation ends 30 seconds after the first keep. After a socket disconnect, speech stops immediately and the service waits up to 30 seconds for the signed end callback. The live integration and the immutable REH-8 handoff are described in the [session contract](docs/session-contract.md#live-rehearsal).

Run the scene and replay acceptance cases through a signed local webhook and WebSocket with `node --test test/rehearsal.test.ts`. The suite measures the split and straight-through turns with a fake responder and exercises the real 30-second recap deadline.

Run the credential-free HTTP and WebSocket emulation with `node --test test/voice.test.ts`. Print one synthetic redacted trace with:

```sh
REH_TRACE=1 node --test --test-name-pattern='signed Relay turn' test/voice.test.ts
```

The trace includes anonymous run, attempt and reply IDs, confirmed playback lengths, cancellation and the terminal event. Handset testing supplies Morgan’s audible words and the time from the caller’s last syllable to first audio.
