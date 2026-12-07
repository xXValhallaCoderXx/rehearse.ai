import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import test, { after } from 'node:test';
import { record, scenarios } from './fixtures/golden.ts';

// Set REHEARSE_GOLDEN_WRITE to a path to record the traces instead of checking them. Record only on the pinned baseline.
const writeTo = process.env.REHEARSE_GOLDEN_WRITE;
const golden = writeTo ? undefined : JSON.parse(readFileSync(new URL('./fixtures/golden-baseline.json', import.meta.url), 'utf8'));
const recorded: Record<string, unknown> = {};

for (const { name, steps } of scenarios) {
  test('the baseline reproduces the pinned golden trace: ' + name, async t => {
    const trace = await record(t, steps);
    if (writeTo) recorded[name] = trace;
    else assert.deepEqual(trace, golden.traces[name]);
  });
}

after(() => {
  if (writeTo) writeFileSync(writeTo, JSON.stringify({ source: process.env.REHEARSE_GOLDEN_SOURCE, traces: recorded }, null, 1) + '\n');
});
