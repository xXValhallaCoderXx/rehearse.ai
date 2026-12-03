import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { EndReason } from '../session/contract.ts';
import { RelaySession, Run } from './relay.ts';
import type { Observe, Respond } from './relay.ts';

type Call = { run: Run; phase: 'invited' | 'live' | 'disconnected'; session?: RelaySession; timer?: NodeJS.Timeout };

export class Calls {
  readonly #entries = new Map<string, Call>();
  readonly #observe: Observe;
  readonly #respond: Respond;
  readonly #graceMs: number;

  constructor(observe: Observe, respond: Respond, graceMs: number) {
    this.#observe = observe;
    this.#respond = respond;
    this.#graceMs = graceMs;
  }

  invite(callSid: string) {
    const existing = this.#entries.get(callSid);
    if (existing) return existing.run.id;
    const call: Call = { run: new Run(randomUUID(), this.#observe), phase: 'invited' };
    call.timer = setTimeout(() => this.#entries.delete(callSid), 60_000).unref();
    this.#entries.set(callSid, call);
    return call.run.id;
  }

  connect(callSid: string, runId: unknown, socket: WebSocket) {
    const call = this.#entries.get(callSid);
    if (!call || call.run.id !== runId || call.phase !== 'invited') return;
    clearTimeout(call.timer);
    call.timer = undefined;
    call.phase = 'live';
    const session = new RelaySession(call.run, socket, this.#respond, end => this.#finish(callSid, call, end));
    call.session = session;
    socket.once('close', () => {
      if (call.phase !== 'live' || this.#entries.get(callSid) !== call) return;
      session.release();
      call.session = undefined;
      call.phase = 'disconnected';
      // The signed Connect action and the socket close can arrive in either order.
      call.timer = setTimeout(() => this.#finish(callSid, call, { reason: 'transport_lost' }), this.#graceMs).unref();
    });
    session.start();
    return session;
  }

  callback(callSid: string, runId: string | null, completed: boolean, duration?: number) {
    const call = this.#entries.get(callSid);
    if (!call || call.run.id !== runId) return;
    if (duration !== undefined) this.#observe({ type: 'call.duration', runId, seconds: duration });
    this.#finish(callSid, call, completed ? { reason: 'hangup', endedBy: 'unknown' } : { reason: 'transport_lost' });
  }

  #finish(callSid: string, call: Call, end: EndReason) {
    if (this.#entries.get(callSid) !== call) return;
    this.#entries.delete(callSid);
    clearTimeout(call.timer);
    call.session?.close();
    call.session = undefined;
    if (call.phase === 'invited') return;
    call.run.event({ type: 'session.ended', attemptId: 'A1', ...end });
    this.#observe({ type: 'session.close', runId: call.run.id, attemptId: 'A1', ...end });
  }
}
