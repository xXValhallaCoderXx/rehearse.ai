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
