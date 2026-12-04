import { WebSocket } from 'ws';
import type { MorganResult, MorganTurn } from '../model/morgan.ts';
import type { EndReason, Recap, ReplyRef, SessionCommand, SessionEvent, TextChunk } from '../session/contract.ts';
import { Rehearsal, Run, type Speech } from '../session/rehearsal.ts';

export { greeting } from '../session/script.ts';
export type Respond = (turn: MorganTurn, signal: AbortSignal) => AsyncIterable<TextChunk, MorganResult | void>;
type Diagnostic =
  | ({ type: 'reply.started' | 'speech.dropped' } & ReplyRef)
  | ({ type: 'model.finished'; status: MorganResult['status']; model: string; estimatedCostUsd: number | null } & ReplyRef)
  | { type: 'signature.checked'; route: 'voice' | 'end' | 'relay'; valid: boolean }
  | { type: 'relay.error'; runId: string; code?: number }
  | { type: 'call.duration'; runId: string; seconds: number };
export type VoiceRecord = SessionEvent | SessionCommand | Diagnostic;
export type Observe = (record: VoiceRecord) => void;

export function redactedRecord(record: VoiceRecord) {
  if (record.type === 'reply.planned') {
    const { text, accepts, ...safe } = record;
    return { ...safe, textLength: text.length, ...(accepts && { proposalSeq: accepts.proposalSeq }) };
  }
  if (record.type === 'time.proposed' && record.by === 'morgan') {
    const { throughText, ...safe } = record;
    return safe;
  }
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

export type SceneOptions = { recap?: Recap; queueCoach?: (ready: () => void) => void };
type Outbound = { speech: Speech; sent: string; played: string; last: boolean };
const voiceIds = { morgan: 'UgBBYS2sOqTuMpoF3BR0', coach: '21m00Tcm4TlvDq8ikWAM' };

export class RelaySession {
  readonly #run: Run;
  readonly #observe: Observe;
  readonly #socket: WebSocket;
  readonly #respond: Respond;
  readonly #scene: Rehearsal;
  readonly #history: Outbound[] = [];
  #active?: { reply: Outbound; controller: AbortController };
  #closed = false;
  #voice?: string;
  #deadline?: NodeJS.Timeout;

  constructor(run: Run, observe: Observe, socket: WebSocket, respond: Respond, stop: (ending: EndReason) => void, options: SceneOptions) {
    this.#run = run;
    this.#observe = observe;
    this.#socket = socket;
    this.#respond = respond;
    const end = (reason: EndReason) => {
      if (this.#closed) return;
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'end' }));
      stop(reason);
    };
    this.#scene = new Rehearsal(run, {
      speak: speech => this.#start(speech), cancel: () => this.#cancel(), end,
      alreadySent: (text, exceptReplyId) => this.#history.some(reply =>
        reply.speech.ref.replyId !== exceptReplyId && reply.sent.includes(text)),
      queueCoach: options.queueCoach ?? setImmediate,
      startRecapDeadline: () => { this.#deadline = setTimeout(() => end({ reason: 'recap_timeout' }), 30_000).unref(); },
    }, options.recap);
  }

  get attemptId() { return this.#scene.attemptId; }
  start() { this.#scene.start(); }

  #start(speech: Speech) {
    const reply = { speech, sent: '', played: '', last: false };
    const controller = new AbortController();
    this.#history.push(reply);
    this.#active = { reply, controller };
    this.#observe({ type: 'reply.started', ...speech.ref });
    if (speech.turn) void this.#answer(reply, speech.turn, controller.signal);
    else void this.#send(reply, { ...speech.ref, text: speech.text!, last: true }).catch(() => this.#socket.terminate());
  }

  #cancel() {
    if (!this.#active) return;
    const { reply, controller } = this.#active;
    this.#active = undefined;
    controller.abort();
    if (!reply.last || reply.played !== reply.sent) this.#observe({ type: 'speech.cancel', ...reply.speech.ref });
  }

  release() {
    this.#closed = true;
    clearTimeout(this.#deadline);
    this.#scene.interrupt();
    this.#history.length = 0;
  }

  finish(end: EndReason) {
    this.release();
    this.#scene.finish(end);
    this.#socket.close(1000);
  }

  async #send(reply: Outbound, chunk: TextChunk) {
    const speech = reply.speech;
    const { ref } = speech;
    if (this.#active?.reply !== reply || !this.#scene.current(speech) || reply.last || this.#socket.readyState !== WebSocket.OPEN ||
        chunk.runId !== ref.runId || chunk.attemptId !== ref.attemptId || chunk.replyId !== ref.replyId) {
      this.#observe({ type: 'speech.dropped', runId: chunk.runId, attemptId: chunk.attemptId, replyId: chunk.replyId });
      return;
    }
    // The voice settings apply to subsequent speech. Keep the checkpoint words untouched.
    const speed = speech.pace === 'slow' ? '0.8' : '1.0';
    const voice = voiceIds[speech.speaker] + '-flash_v2-' + speed + '_0.5_0.75';
    if (this.#voice !== voice) {
      this.#socket.send(JSON.stringify({ type: 'language', ttsLanguage: 'en-US', ttsProvider: 'ElevenLabs', voice }));
      this.#voice = voice;
    }
    reply.sent += chunk.text;
    reply.last = chunk.last;
    if (chunk.last && speech.turn) this.#scene.planned(speech, reply.sent);
    const flushed = new Promise<void>((resolve, reject) => {
      this.#socket.send(JSON.stringify({ type: 'text', token: chunk.text, last: chunk.last }), error => error ? reject(error) : resolve());
    });
    this.#observe({ type: 'speech.send', pace: speech.pace, ...chunk });
    await flushed;
  }

  async #answer(reply: Outbound, turn: MorganTurn, signal: AbortSignal) {
    try {
      const iterator = this.#respond(turn, signal)[Symbol.asyncIterator]();
      try {
        let step = await iterator.next();
        while (!step.done) {
          await this.#send(reply, step.value);
          if (signal.aborted) break;
          step = await iterator.next();
        }
        if (step.done && step.value) {
          const result = step.value;
          this.#observe({ type: 'model.finished', ...turn.ref, status: result.status,
            model: result.returnedModel ?? result.requestedModel, estimatedCostUsd: result.estimatedCostUsd });
        }
      } finally {
        await iterator.return?.();
      }
    } catch {
      if (!signal.aborted) {
        this.#observe({ type: 'relay.error', runId: this.#run.id });
        this.#socket.terminate();
      }
    }
  }

  #playback(words: string, interrupted: boolean, durationMs?: number) {
    // Relay supplies words, with no reply ID. Ambiguous or non-contiguous reports cannot establish a fact.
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
    // Attribution of a fact needs a unique reply. An interrupt can still yield the floor
    // when the current reply is among the candidates, or Relay supplied no recognizable words.
    const active = this.#active?.reply;
    const interruptsActive = interrupted && active && (matches.length === 0 || matches.includes(active));
    this.#scene.playback(reply?.speech, { playedText: prefix, durationMs,
      status: interrupted ? 'interrupted' : complete ? 'complete' : 'partial' });
    if (interruptsActive) this.#scene.interrupt();
  }

  receive(message: Record<string, unknown>) {
    if (this.#closed) return;
    switch (message.type) {
      case 'prompt':
        if (message.last === true && typeof message.voicePrompt === 'string') this.#scene.caller(message.voicePrompt);
        return;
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
        this.#observe({ type: 'relay.error', runId: this.#run.id, code: typeof message.code === 'number' ? message.code : undefined });
        this.release();
        this.#socket.close(1011, 'Relay error');
    }
  }
}
