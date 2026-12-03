import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createMorganResponder, sickCallFacts } from './morgan.ts';

async function main() {
  const args = process.argv.slice(2);
  const cancel = args[0] === '--cancel';
  if (cancel) args.shift();
  if (args.length !== 1 || !args[0].trim()) {
    console.error('Usage: npm run morgan:live -- [--cancel] "fictional caller words"');
    return 2;
  }
  const [callerText] = args;
  for (const file of ['.env.local', '.env']) {
    if (existsSync(file)) process.loadEnvFile(file);
  }
  if (!process.env.OPENAI_API_KEY?.trim()) {
    console.error('Missing OPENAI_API_KEY in the server environment.');
    return 2;
  }

  const ref = { runId: randomUUID(), attemptId: 'A1', replyId: 'R1' };
  const controller = new AbortController();
  const stream = createMorganResponder()({ ref, sceneFacts: sickCallFacts, callerText }, controller.signal);
  const startedAt = new Date().toISOString();
  let chunksAfterAbort = 0;
  let next = await stream.next();
  while (!next.done) {
    if (controller.signal.aborted) chunksAfterAbort++;
    else if (cancel && next.value.text && !next.value.last) controller.abort();
    next = await stream.next();
  }
  const result = next.value;
  console.log(JSON.stringify({
    provider: 'openai', startedAt, runId: ref.runId, callerText,
    region: process.env.RAILWAY_REPLICA_REGION || process.env.MORGAN_TEST_REGION || null,
    revision: process.env.RAILWAY_GIT_COMMIT_SHA || null,
    deployment: process.env.RAILWAY_DEPLOYMENT_ID || null,
    ...result,
    ...(cancel && { abortedAfterTextDelta: controller.signal.aborted, chunksAfterAbort }),
  }, null, 2));
  const passed = cancel
    ? controller.signal.aborted && result.status === 'cancelled' && chunksAfterAbort === 0
    : result.status === 'completed';
  return passed ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch {
  console.error('Could not run the Morgan check. Check the server environment and local env-file access.');
  process.exitCode = 1;
}
