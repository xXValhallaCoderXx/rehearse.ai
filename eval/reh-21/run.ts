/**
 * REH-21 comparison runner. Replays fixed student turns against both arms over signed Relay calls with the real model.
 *
 *   npm run eval:reh21 -- --cases <file> --runs 3 --out <dir> [--seed 21] [--budget 2] [--concurrency 2]
 *
 * It is not part of `npm test` or CI. The model, voices and turn settings are those of the running source, for both arms.
 * Writes raw.json (unblinded), key.json, packet.md (blinded X/Y transcripts, no timing, source or cost) and summary.json.
 */
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { parse } from 'node:querystring';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import twilio from 'twilio';
import { WebSocket } from 'ws';
import { createApp } from '../../src/app.ts';
import { createMorganResponder } from '../../src/model/morgan.ts';
import { createCoachDriver, type CoachDriver } from '../../src/session/coach.ts';
import type { VoiceRecord } from '../../src/voice/relay.ts';

type Turn = { say: string; afterWords?: number } | { split: string[]; gapMs: number } | { silenceMs: number };
type Case = { id: string; title: string; setting: string; covers: string[]; turns: Turn[] };
type Arm = 'scripted' | 'student-led';

const { values } = parseArgs({ options: {
  cases: { type: 'string' }, runs: { type: 'string', default: '3' }, out: { type: 'string' }, seed: { type: 'string', default: '21' },
  budget: { type: 'string', default: '2' }, concurrency: { type: 'string', default: '2' }, only: { type: 'string' },
} });
if (!values.cases || !values.out) {
  console.error('Usage: npm run eval:reh21 -- --cases <file> --runs 3 --out <dir> [--seed 21] [--budget 2]');
  process.exit(2);
}
for (const file of ['.env.local', '.env']) if (existsSync(file)) process.loadEnvFile(file);
if (!process.env.OPENAI_API_KEY?.trim()) {
  console.error('Missing OPENAI_API_KEY.');
  process.exit(2);
}

const casesText = readFileSync(values.cases, 'utf8');
const contextText = readFileSync(new URL('./context.json', import.meta.url), 'utf8');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const cases: Case[] = JSON.parse(casesText).cases.filter((c: Case) => !values.only || values.only.split(',').includes(c.id));
const runs = Number(values.runs);
const budget = Number(values.budget);
const out = values.out;
mkdirSync(out, { recursive: true });

// A seeded generator, so the arm order and the blind labels can be reproduced from the seed.
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const random = mulberry32(Number(values.seed));

const token = 'reh-21-eval-' + randomUUID();
const origin = 'https://reh21-eval.example.test';
const respond = createMorganResponder();
const driver: CoachDriver = createCoachDriver();
let spent = 0;
let stopped = false;

type Timed = { at: number; record: VoiceRecord };
type Reply = {
  replyId: string; attemptId: string; voice: 'coach voice' | 'character voice'; speaker: string; role?: string;
  sent: string; played: string; cutAfterWords?: number; playback: 'complete' | 'partial' | 'interrupted' | 'none';
  source: 'model' | 'app'; modelStatus?: string; firstTextMs: number | null; inputTokens: number | null; outputTokens: number | null;
  costUsd: number | null; guard?: string; attributed: boolean;
  /** The same words as an earlier reply in this call. Relay cannot tell the two apart, so playback stays unattributed by design. */
  identicalReplay: boolean;
};
type Step = { student: string; detail?: string; at?: number } | { reply: Reply };

/** Relay reports played words sentence by sentence, without the leading space. */
const sentences = (text: string) => text.match(/[^.!?…]+(?:[.!?…]+["”’)]*|$)/g)?.map(s => s.trim()).filter(Boolean) ?? [];
const words = (text: string, n: number) => text.trim().split(/\s+/).slice(0, n).join(' ');

async function call(testCase: Case, arm: Arm) {
  const records: Timed[] = [];
  const app = createApp({ publicBaseUrl: origin, authToken: token, respond, coach: arm === 'student-led' ? driver : undefined,
    observe: record => { records.push({ at: performance.now(), record }); } });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const address = app.address();
  if (!address || typeof address === 'string') throw new Error('no address');
  const local = 'http://127.0.0.1:' + address.port;
  const sign = (url: string, body?: URLSearchParams) => twilio.getExpectedTwilioSignature(token, url, body ? parse(body.toString()) : {});
  const callSid = 'CA' + randomUUID().replaceAll('-', '');
  const form = new URLSearchParams({ CallSid: callSid, From: '+12025550123', To: '+12025550124' });
  const twiml = await (await fetch(local + '/twilio/voice', { method: 'POST', body: form,
    headers: { 'x-twilio-signature': sign(origin + '/twilio/voice', form) } })).text();
  const runId = twiml.match(/name="runId" value="([0-9a-f-]+)"/u)![1];
  const route = '/twilio/relay/';
  const ws = new WebSocket(local.replace('http:', 'ws:') + route, {
    headers: { 'x-twilio-signature': sign(origin.replace('https:', 'wss:') + route), 'x-forwarded-proto': 'http' } });
  const frames: { type: string; token?: string; last?: boolean }[] = [];
  ws.on('message', data => frames.push(JSON.parse(data.toString())));
  await once(ws, 'open');
  const send = (frame: object) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(frame)); };
  send({ type: 'setup', callSid, customParameters: { runId } });
  const ended = () => ws.readyState !== WebSocket.OPEN || records.some(r => r.record.type === 'session.ended');
  const steps: Step[] = [];
  const handled = new Set<string>();
  const started = () => records.flatMap(r => r.record.type === 'reply.started' ? [r.record.replyId] : []);
  const isLast = (id: string) => records.some(r => r.record.type === 'speech.send' && r.record.replyId === id && r.record.last);
  const finishedOrDropped = (id: string) => isLast(id) || records.some(r =>
    (r.record.type === 'model.cancelled' || r.record.type === 'speech.dropped') && r.record.replyId === id);
  async function waitFor(predicate: () => boolean, ms: number) {
    const deadline = performance.now() + ms;
    while (!predicate() && performance.now() < deadline) await delay(10);
    return predicate();
  }
  const sentText = (id: string) => records.flatMap(r => r.record.type === 'speech.send' && r.record.replyId === id ? [r.record.text] : []).join('');
  /** Report every finished reply as played in full, unless the next turn cuts the newest one short. */
  async function settle(cutAfter?: number) {
    for (;;) {
      if (ended()) return;
      const pending = started().filter(id => !handled.has(id));
      if (!pending.length) {
        // A reply can follow playback (the coach’s reflection after Morgan’s reply). Give it a moment to start.
        if (!(await waitFor(() => started().some(id => !handled.has(id)) || ended(), 1200))) return;
        continue;
      }
      const id = pending[0];
      await waitFor(() => finishedOrDropped(id) || ended(), 20_000);
      handled.add(id);
      if (!isLast(id)) continue;
      const text = sentText(id);
      const newest = started().every(other => other === id || handled.has(other));
      if (cutAfter !== undefined && newest) {
        send({ type: 'interrupt', utteranceUntilInterrupt: words(text, cutAfter) });
        cuts.set(id, cutAfter);
        return;
      }
      for (const segment of sentences(text)) {
        send({ type: 'info', name: 'tokensPlayed', value: segment });
        await delay(20);
      }
      full.add(id);
      await delay(60);
    }
  }
  const cuts = new Map<string, number>();
  const full = new Set<string>();
  const student = (text: string, detail?: string) => steps.push({ student: text, at: performance.now(), ...(detail && { detail }) });
  await settle(undefined);
  const turns = testCase.turns;
  for (const [i, turn] of turns.entries()) {
    if (ended()) { student('(not delivered: the call had ended)'); continue; }
    const next = turns[i + 1];
    if ('silenceMs' in turn) {
      student(`(silent for ${turn.silenceMs / 1000} s)`);
      await delay(turn.silenceMs);
      await settle(next && 'afterWords' in next ? next.afterWords : undefined);
      continue;
    }
    if ('split' in turn) {
      for (const [j, part] of turn.split.entries()) {
        if (ended()) break;
        if (j > 0) {
          // The student resumes after the gap. A reply that started meanwhile is heard at about 2.5 words a second.
          const since = performance.now();
          await delay(turn.gapMs);
          const open = started().filter(id => !handled.has(id));
          for (const id of open) {
            handled.add(id);
            const first = records.find(r => r.record.type === 'speech.send' && r.record.replyId === id);
            const text = sentText(id);
            const heard = first ? Math.floor((performance.now() - Math.max(first.at, since)) / 400) : 0;
            if (!isLast(id) || heard < text.trim().split(/\s+/).length) {
              send({ type: 'interrupt', utteranceUntilInterrupt: words(text, heard) });
              cuts.set(id, heard);
            } else {
              for (const segment of sentences(text)) send({ type: 'info', name: 'tokensPlayed', value: segment });
              full.add(id);
            }
          }
        }
        student(part, j === 0 ? 'hesitant, stops' : `goes on after ${turn.gapMs / 1000} s`);
        send({ type: 'prompt', last: true, voicePrompt: part });
      }
      await settle(next && 'afterWords' in next ? next.afterWords : undefined);
      continue;
    }
    student(turn.say, turn.afterWords !== undefined ? `cuts in after ${turn.afterWords} words` : undefined);
    send({ type: 'prompt', last: true, voicePrompt: turn.say });
    await settle(next && 'afterWords' in next ? next.afterWords : undefined);
  }
  if (!ended()) {
    await fetch(local + '/twilio/voice/end?run=' + runId, { method: 'POST', body: new URLSearchParams({ CallSid: callSid,
      CallStatus: 'completed', SessionStatus: 'completed', SessionDuration: '60' }),
      headers: { 'x-twilio-signature': sign(origin + '/twilio/voice/end?run=' + runId, new URLSearchParams({ CallSid: callSid,
        CallStatus: 'completed', SessionStatus: 'completed', SessionDuration: '60' })) } });
  }
  await waitFor(() => records.some(r => r.record.type === 'session.close') || ws.readyState === WebSocket.CLOSED, 3000);
  ws.terminate();
  await new Promise<void>(resolve => app.close(() => resolve()));
  return transcript(testCase, arm, records, steps, cuts, full);
}

function transcript(testCase: Case, arm: Arm, records: Timed[], steps: Step[], cuts: Map<string, number>, full: Set<string>) {
  const ofType = <T extends VoiceRecord['type']>(type: T) =>
    records.filter((r): r is Timed & { record: Extract<VoiceRecord, { type: T }> } => r.record.type === type);
  type Started = { runId: string; attemptId: string; replyId: string };
  const startedRecords = records.filter(r => r.record.type === 'reply.started') as (Timed & { record: Started })[];
  const replies: Reply[] = [];
  for (const { record: s } of startedRecords) {
    const id = s.replyId;
    const sends = ofType('speech.send').filter(r => r.record.replyId === id);
    if (!sends.length) continue;
    const planned = ofType('reply.planned').find(r => r.record.replyId === id)?.record;
    const finished = ofType('model.finished').find(r => r.record.replyId === id)?.record;
    const cancelled = ofType('model.cancelled').some(r => r.record.replyId === id);
    const reports = ofType('playback.reported').filter(r => r.record.replyId === id).map(r => r.record);
    const startedAt = records.find(r => r.record === s)!.at;
    const utterance = ofType('caller.utterance').filter(r => r.at <= startedAt).at(-1);
    const previous = startedRecords.filter(r => r.at < startedAt && r.at > (utterance?.at ?? Infinity)).length;
    const sent = sends.map(r => r.record.text).join('');
    const speaker = planned?.speaker ?? 'coach';
    replies.push({
      replyId: id, attemptId: s.attemptId, speaker, role: planned?.role,
      voice: speaker === 'coach' ? 'coach voice' : 'character voice', sent,
      played: reports.at(-1)?.playedText ?? '', cutAfterWords: cuts.get(id),
      playback: reports.at(-1)?.status ?? 'none', source: finished || cancelled ? 'model' : 'app', modelStatus: finished?.status ?? (cancelled ? 'cancelled' : undefined),
      firstTextMs: utterance && !previous ? Math.round(sends[0].at - utterance.at) : null,
      inputTokens: finished?.inputTokens ?? null, outputTokens: finished?.outputTokens ?? null, costUsd: finished?.estimatedCostUsd ?? null,
      guard: ofType('guard.replaced').find(r => r.record.replyId === id)?.record.claim,
      attributed: !full.has(id) || reports.some(r => r.status === 'complete'),
      identicalReplay: replies.some(r => r.sent.trim() === sent.trim()),
    });
  }
  // Interleave the student turns with the replies in time order.
  const ordered: (Step & { at: number })[] = steps.flatMap(step => 'student' in step ? [{ ...step, at: step.at ?? 0 }] : []);
  for (const reply of replies) {
    const at = records.find(r => r.record.type === 'reply.started' && r.record.replyId === reply.replyId)!.at;
    ordered.push({ reply, at });
  }
  ordered.sort((a, b) => a.at - b.at);
  const end = ofType('session.ended')[0]?.record;
  const cost = replies.reduce((sum, r) => sum + (r.costUsd ?? 0), 0);
  spent += cost;
  return { caseId: testCase.id, arm, timeline: ordered.map(({ at, ...step }) => step),
    ended: end ? end.reason : 'none', kept: ofType('attempt.kept').length > 0,
    decisions: ofType('decision.recorded').map(r => r.record.outcome), costUsd: cost,
    unpricedModelReplies: replies.filter(r => r.source === 'model' && r.costUsd === null).length };
}

type Result = Awaited<ReturnType<typeof call>>;
const plan: { testCase: Case; run: number; order: Arm[]; labels: Record<'X' | 'Y', Arm> }[] = [];
for (const testCase of cases) for (let run = 1; run <= runs; run++) {
  const order: Arm[] = random() < 0.5 ? ['scripted', 'student-led'] : ['student-led', 'scripted'];
  const labels: Record<'X' | 'Y', Arm> = random() < 0.5 ? { X: 'scripted', Y: 'student-led' } : { X: 'student-led', Y: 'scripted' };
  plan.push({ testCase, run, order, labels });
}
const results: (Result & { run: number })[] = [];
let index = 0;
async function worker() {
  while (index < plan.length) {
    const item = plan[index++];
    for (const arm of item.order) {
      if (spent >= budget) { stopped = true; return; }
      const result = await call(item.testCase, arm);
      results.push({ ...result, run: item.run });
      console.log(`${item.testCase.id} run ${item.run} ${arm}: ${result.ended}, US$${result.costUsd.toFixed(4)} (total ${spent.toFixed(4)})`);
    }
  }
}
await Promise.all(Array.from({ length: Number(values.concurrency) }, worker));

function render(result: Result) {
  const lines: string[] = [];
  for (const step of result.timeline) {
    if ('student' in step) lines.push(`- **Student**${step.detail ? ` (${step.detail})` : ''}: ${step.student}`);
    else {
      const r = step.reply;
      const heard = r.cutAfterWords !== undefined ? `${r.sent.trim()} *[the student cut in after ${r.cutAfterWords} words: “${words(r.sent, r.cutAfterWords)}”]*` : r.sent.trim();
      lines.push(`- **${r.voice === 'coach voice' ? 'Coach voice' : 'Character voice'}**: ${heard}`);
    }
  }
  lines.push(`- *Call ended: ${result.ended === 'stop' ? 'the student’s stop request ended the call' : result.ended === 'completed' ? 'after the kept recap' : 'the student hung up'}.*`);
  return lines.join('\n');
}
const find = (caseId: string, run: number, arm: Arm) => results.find(r => r.caseId === caseId && r.run === run && r.arm === arm);
const packet = ['# REH-21 blinded transcripts', '',
  'Each case was replayed against two coach versions, labelled X and Y at random for every case and run. The labels do not',
  'carry over between cases or runs. “Coach voice” and “Character voice” are the two voices a caller hears. Timing, cost',
  'and which replies came from a model are left out. Some fixed wording, such as the opening greeting, cannot be hidden.', ''];
const key: Record<string, Record<'X' | 'Y', Arm>> = {};
for (const item of plan) {
  const x = find(item.testCase.id, item.run, item.labels.X);
  const y = find(item.testCase.id, item.run, item.labels.Y);
  if (!x || !y) continue;
  key[`${item.testCase.id}/${item.run}`] = item.labels;
  packet.push(`## ${item.testCase.id} · run ${item.run}`, '', '### Transcript X', '', render(x), '', '### Transcript Y', '', render(y), '');
}

const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
const summary: Record<string, unknown> = {
  cases: cases.length, runs, seed: Number(values.seed), stoppedAtBudget: stopped, budgetUsd: budget,
  casesSha256: sha256(casesText), contextSha256: sha256(contextText),
  model: process.env.OPENAI_MODEL?.trim() || 'gpt-5.4-mini',
};
for (const arm of ['scripted', 'student-led'] as const) {
  const mine = results.filter(r => r.arm === arm);
  const replies = mine.flatMap(r => r.timeline.flatMap(s => 'reply' in s ? [s.reply] : []));
  const timed = (source: 'model' | 'app') => replies.filter(r => r.source === source && r.firstTextMs !== null).map(r => r.firstTextMs!);
  summary[arm] = {
    calls: mine.length, replies: replies.length, modelReplies: replies.filter(r => r.source === 'model').length,
    appReplies: replies.filter(r => r.source === 'app').length, costUsd: mine.reduce((s, r) => s + r.costUsd, 0),
    unpricedModelReplies: mine.reduce((s, r) => s + r.unpricedModelReplies, 0),
    firstTextMs: { model: { median: median(timed('model')), min: Math.min(...timed('model')), max: Math.max(...timed('model')), n: timed('model').length },
      app: { median: median(timed('app')), min: Math.min(...timed('app')), max: Math.max(...timed('app')), n: timed('app').length } },
    guardReplacements: replies.filter(r => r.guard).length,
    attributionFailures: replies.filter(r => !r.attributed && !r.identicalReplay).length,
    unattributedIdenticalReplays: replies.filter(r => !r.attributed && r.identicalReplay).length,
    endings: Object.fromEntries(['stop', 'completed', 'hangup', 'none'].map(k => [k, mine.filter(r => r.ended === k).length])),
  };
}
writeFileSync(out + '/raw.json', JSON.stringify(results, null, 1) + '\n');
writeFileSync(out + '/key.json', JSON.stringify(key, null, 1) + '\n');
writeFileSync(out + '/packet.md', packet.join('\n') + '\n');
writeFileSync(out + '/summary.json', JSON.stringify(summary, null, 1) + '\n');
console.log(JSON.stringify(summary, null, 1));
