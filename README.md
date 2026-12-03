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
