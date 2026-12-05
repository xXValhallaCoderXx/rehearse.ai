import OpenAI from 'openai';
import type { ReplyRef, TextChunk } from '../session/contract.ts';

export const defaultModel = 'gpt-5.4-mini';
export const sickCallFacts = 'You have accepted the employee’s absence from today’s shift. ' +
  'You have offered four o’clock as a possible time to check in about tomorrow’s shift.';
const role = 'Play Morgan, the employee’s fictional shift supervisor in a phone rehearsal. ' +
  'Reply directly in one or two short, natural sentences. Use only what the conversation establishes. ' +
  'Confirm an arrangement only after the caller clearly accepts it. If their answer is tentative, ask one neutral question and wait. ' +
  'When they correct themselves, give one brief acknowledgment of their final choice and end the reply there. ' +
  'Leave earlier offers and next steps out of that acknowledgment. ' +
  'Accept the absence without asking for health details.';
const recovery = 'Let’s pause here.';

export type DialogueTurn = { role: 'user' | 'assistant'; content: string };
/** `instructions` replaces Morgan’s role and scene facts, for the opt-in student-led coach. */
export type MorganTurn = { ref: ReplyRef; sceneFacts: string; callerText: string; history?: DialogueTurn[]; instructions?: string };

type Status = 'completed' | 'cancelled' | 'timeout' | 'quota' | 'rate_limited' |
  'authentication_failed' | 'permission_denied' | 'model_unavailable' | 'incomplete' | 'provider_error';

export type MorganResult = {
  status: Status;
  requestedModel: string;
  returnedModel: string | null;
  morganText: string;
  firstSpeakablePhrase: { text: string; elapsedMs: number } | null;
  usage: OpenAI.Responses.ResponseUsage | null;
  estimatedCostUsd: number | null;
  rateLimits: { requests: string | null; tokens: string | null } | null;
  recoveryLine: string | null;
};

function serverClient() {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey) throw new Error('Missing OPENAI_API_KEY in the server environment.');
  return new OpenAI({ apiKey, baseURL: 'https://api.openai.com/v1', logLevel: 'off' });
}

function failureStatus(code?: string | null, status?: number): Status {
  if (code === 'insufficient_quota' || code === 'billing_hard_limit_reached') return 'quota';
  if (status === 429 || code === 'rate_limit_exceeded') return 'rate_limited';
  if (status === 401) return 'authentication_failed';
  if (status === 403) return 'permission_denied';
  if (status === 404 || code === 'model_not_found') return 'model_unavailable';
  return 'provider_error';
}

// Standard text rates per million tokens. Keep an unknown model or tier pending billing.
function estimatedCost(response: OpenAI.Responses.Response) {
  const usage = response.usage;
  if (!usage || !/^gpt-5\.4-mini(?:-\d{4}-\d{2}-\d{2})?$/.test(response.model) ||
      (response.service_tier && response.service_tier !== 'default')) return null;
  const cached = usage.input_tokens_details?.cached_tokens;
  if (typeof cached !== 'number') return null;
  return ((usage.input_tokens - cached) * 0.75 + cached * 0.075 + usage.output_tokens * 4.5) / 1_000_000;
}

/** Each pull streams text for the supplied reply. The iterator returns evidence when it finishes. */
export function createMorganResponder({
  client = serverClient(),
  model = process.env.OPENAI_MODEL?.trim() || defaultModel,
  timeoutMs = 10_000,
}: { client?: OpenAI; model?: string; timeoutMs?: number } = {}) {
  return async function* respond(
    { ref, sceneFacts, callerText, history, instructions }: MorganTurn, signal: AbortSignal,
  ): AsyncGenerator<TextChunk, MorganResult> {
    const result: MorganResult = {
      status: 'incomplete', requestedModel: model, returnedModel: null, morganText: '',
      firstSpeakablePhrase: null, usage: null, estimatedCostUsd: null, rateLimits: null, recoveryLine: null,
    };
    if (signal.aborted) return { ...result, status: 'cancelled' };

    const deadline = AbortSignal.timeout(timeoutMs);
    const active = AbortSignal.any([signal, deadline]);
    const started = performance.now();
    try {
      const { data: events, response } = await client.responses.create({
        model, stream: true, store: false, max_output_tokens: 128, service_tier: 'default',
        instructions: instructions ?? role + '\n' + sceneFacts, input: history?.length ? [...history, { role: 'user', content: callerText }] : callerText,
      }, { signal: active, maxRetries: 0 }).withResponse();
      result.rateLimits = {
        requests: response.headers.get('x-ratelimit-limit-requests'),
        tokens: response.headers.get('x-ratelimit-limit-tokens'),
      };
      for await (const event of events) {
        if (active.aborted) break;
        if (event.type === 'response.output_text.delta' && event.delta) {
          result.morganText += event.delta;
          if (!result.firstSpeakablePhrase) {
            const phrase = result.morganText.match(/^[\s\S]*?[\p{L}\p{N}][\s\S]*?[,;:.!?…—]/u)?.[0];
            if (phrase) result.firstSpeakablePhrase = { text: phrase.trim(), elapsedMs: performance.now() - started };
          }
          yield { ...ref, text: event.delta, last: false };
          if (active.aborted) break;
        } else if (event.type === 'response.created') {
          result.returnedModel = event.response.model;
        } else if (event.type === 'response.completed' || event.type === 'response.incomplete' ||
                   event.type === 'response.failed') {
          result.returnedModel = event.response.model;
          result.usage = event.response.usage ?? null;
          result.estimatedCostUsd = estimatedCost(event.response);
          if (event.type === 'response.completed' && /[\p{L}\p{N}]/u.test(result.morganText)) {
            result.status = 'completed';
            result.firstSpeakablePhrase ??= { text: result.morganText.trim(), elapsedMs: performance.now() - started };
          } else if (event.type === 'response.failed') {
            result.status = failureStatus(event.response.error?.code);
          }
          break;
        } else if (event.type === 'error') {
          result.status = failureStatus(event.code);
          break;
        }
      }
    } catch (error) {
      result.status = error instanceof OpenAI.APIError ? failureStatus(error.code, error.status) : 'provider_error';
    }

    if (signal.aborted) return { ...result, status: 'cancelled' };
    if (deadline.aborted) result.status = 'timeout';
    if (result.status !== 'completed') result.recoveryLine = recovery;
    // Deltas have already been sent. A successful terminal marker carries no additional words.
    const separator = result.recoveryLine && /\S$/u.test(result.morganText) ? '\n' : '';
    yield { ...ref, text: separator + (result.recoveryLine ?? ''), last: true };
    return result;
  };
}
