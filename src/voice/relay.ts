import { WebSocket } from 'ws';
import { sickCallFacts } from '../model/morgan.ts';
import type { MorganResult, MorganTurn } from '../model/morgan.ts';
import type { EndReason, EventData, ReplyRef, SessionCommand, SessionEvent, TextChunk } from '../session/contract.ts';

export const greeting = 'This is an AI practice call. I’m Morgan, your shift supervisor. ' +
  'You’re covered today. Could you check in at four about tomorrow’s shift?';

export type Respond = (turn: MorganTurn, signal: AbortSignal) => AsyncIterable<TextChunk, MorganResult | void>;
type Diagnostic =
  | ({ type: 'reply.started' | 'speech.dropped' } & ReplyRef)
  | ({ type: 'model.finished'; status: MorganResult['status']; model: string; estimatedCostUsd: number | null } & ReplyRef)
  | { type: 'signature.checked'; route: 'voice' | 'end' | 'relay'; valid: boolean }
  | { type: 'relay.configured'; runId: string; turnDetection: 'semantic'; speechTimeoutMs: number }
  | { type: 'relay.error'; runId: string; code?: number }
  | { type: 'call.duration'; runId: string; seconds: number };
export type VoiceRecord = SessionEvent | SessionCommand | Diagnostic;
export type Observe = (record: VoiceRecord) => void;

export function redactedRecord(record: VoiceRecord) {
  if ('text' in record) {
    const { text, ...safe } = record;
    return { ...safe, textLength: text.length };
  }
  if ('playedText' in record) {
    const { playedText, ...safe } = record;
    return { ...safe, playedLength: playedText.length };
  }
  return record;
}

export class Run {
  readonly id: string;
  readonly observe: Observe;
  #seq = 0;

  constructor(id: string, observe: Observe) {
    this.id = id;
    this.observe = observe;
  }

  event(data: EventData) {
    const seq = ++this.#seq;
    this.observe({ ...data, v: 1, runId: this.id, seq });
    return seq;
  }
}

type Outbound = { ref: ReplyRef; sent: string; played: string; last: boolean };

export class RelaySession {
  readonly #run: Run;
  readonly #socket: WebSocket;
  readonly #respond: Respond;
  readonly #stop: (ending: EndReason) => void;
  readonly #history: Outbound[] = [];
  #active?: { reply: Outbound; controller: AbortController };
  #closed = false;

  constructor(run: Run, socket: WebSocket, respond: Respond, stop: (ending: EndReason) => void) {
    this.#run = run;
    this.#socket = socket;
    this.#respond = respond;
    this.#stop = stop;
  }

  start() {
    this.#run.event({ type: 'session.started', attemptId: 'A1', preferences: { pace: 'normal', wait: 'normal' } });
    const { reply } = this.#newReply();
    void this.#send(reply, { ...reply.ref, text: greeting, last: true }).catch(() => this.#socket.terminate());
  }

  #newReply() {
    this.#cancel();
    const ref = { runId: this.#run.id, attemptId: 'A1', replyId: 'R' + (this.#history.length + 1) };
    const reply = { ref, sent: '', played: '', last: false };
    this.#history.push(reply);
    this.#active = { reply, controller: new AbortController() };
    this.#run.observe({ type: 'reply.started', ...ref });
    return this.#active;
  }

  #cancel() {
    if (!this.#active) return;
    const { reply, controller } = this.#active;
    this.#active = undefined;
    controller.abort();
    this.#run.observe({ type: 'speech.cancel', ...reply.ref });
  }

  release() {
    this.#closed = true;
    this.#cancel();
    this.#history.length = 0;
  }

  close() {
    this.release();
    this.#socket.close(1000);
  }

  async #send(reply: Outbound, chunk: TextChunk) {
    const { ref } = reply;
    if (this.#active?.reply !== reply || reply.last || this.#socket.readyState !== WebSocket.OPEN ||
        chunk.runId !== ref.runId || chunk.attemptId !== ref.attemptId || chunk.replyId !== ref.replyId) {
      this.#run.observe({ type: 'speech.dropped', runId: chunk.runId, attemptId: chunk.attemptId, replyId: chunk.replyId });
      return;
    }
    reply.sent += chunk.text;
    reply.last = chunk.last;
    if (chunk.last) {
      this.#run.event({ type: 'reply.planned', ...ref, speaker: 'morgan', pace: 'normal', text: reply.sent });
    }
    const frame = JSON.stringify({ type: 'text', token: chunk.text, last: chunk.last });
    // Hand off at most one frame per pull; Relay itself cuts already-buffered audio on barge-in.
    const flushed = new Promise<void>((resolve, reject) => {
      this.#socket.send(frame, error => error ? reject(error) : resolve());
    });
    this.#run.observe({ type: 'speech.send', pace: 'normal', ...chunk });
    await flushed;
  }

  async #answer(reply: Outbound, callerText: string, signal: AbortSignal) {
    try {
      const stream = this.#respond({ ref: reply.ref, sceneFacts: sickCallFacts, callerText }, signal);
      const iterator = stream[Symbol.asyncIterator]();
      try {
        let step = await iterator.next();
        while (!step.done) {
          await this.#send(reply, step.value);
          if (signal.aborted) break;
          step = await iterator.next();
        }
        if (step.done && step.value) {
          const result = step.value;
          this.#run.observe({ type: 'model.finished', ...reply.ref, status: result.status,
            model: result.returnedModel ?? result.requestedModel, estimatedCostUsd: result.estimatedCostUsd });
        }
      } finally {
        await iterator.return?.();
      }
    } catch {
      if (!signal.aborted) {
        this.#run.observe({ type: 'relay.error', runId: this.#run.id });
        this.#socket.terminate();
      }
    }
  }

  #playback(words: string, interrupted: boolean, durationMs?: number) {
    // Interrupt text starts at the beginning of a talk cycle. tokensPlayed can be a sentence fragment.
    const matches = words.trim() ? this.#history.filter(reply =>
      interrupted ? reply.sent.startsWith(words) : reply.sent.includes(words)) : [];
    let reply = matches.length === 1 ? matches[0] : undefined;
    let prefix = words;
    if (reply && !interrupted) {
      const start = reply.sent.indexOf(words);
      const gap = reply.sent.slice(reply.played.length, start);
      if (start !== reply.sent.lastIndexOf(words) || gap.trim()) reply = undefined;
      else prefix = reply.sent.slice(0, start + words.length);
    }
    if (reply && prefix.length > reply.played.length) reply.played = prefix;
    const complete = reply?.last && prefix === reply.sent;
    const ids = reply ? { attemptId: reply.ref.attemptId, replyId: reply.ref.replyId } :
      { attemptId: null, replyId: null };
    this.#run.event({ type: 'playback.reported', ...ids, playedText: prefix, durationMs,
      status: interrupted ? 'interrupted' : complete ? 'complete' : 'partial' });
    if (interrupted && (!reply || reply === this.#active?.reply)) this.#cancel();
    else if (complete && reply === this.#active?.reply) this.#active = undefined;
  }

  receive(message: Record<string, unknown>) {
    if (this.#closed) return;
    switch (message.type) {
      case 'prompt': {
        const words = message.voicePrompt;
        if (message.last !== true || typeof words !== 'string' || !words.trim()) return;
        const utteranceSeq = this.#run.event({ type: 'caller.utterance', attemptId: 'A1', text: words });
        if (/^(?:please\s+)?stop(?:[,\s]+please)?[.!?]*$/i.test(words.trim())) {
          this.#cancel();
          this.#socket.send(JSON.stringify({ type: 'end' }));
          this.#stop({ reason: 'stop', utteranceSeq });
          return;
        }
        const { reply, controller } = this.#newReply();
        void this.#answer(reply, words, controller.signal);
        return;
      }
      case 'interrupt': {
        const ms = message.durationUntilInterruptMs;
        this.#playback(typeof message.utteranceUntilInterrupt === 'string' ? message.utteranceUntilInterrupt : '',
          true, typeof ms === 'number' && Number.isFinite(ms) && ms >= 0 ? ms : undefined);
        return;
      }
      case 'info':
        if (message.name === 'tokensPlayed' && typeof message.value === 'string') this.#playback(message.value, false);
        return;
      case 'error':
        this.#run.observe({ type: 'relay.error', runId: this.#run.id,
          code: typeof message.code === 'number' ? message.code : undefined });
        this.release();
        this.#socket.close(1011, 'Relay error');
    }
  }
}
