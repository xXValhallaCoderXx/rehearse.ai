import { randomInt, randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import { createCoachDriver, type CoachDriver } from '../session/coach.ts';
import type { EndReason } from '../session/contract.ts';
import { Run } from '../session/rehearsal.ts';
import { RelaySession } from './relay.ts';
import type { Observe, Respond, SceneOptions } from './relay.ts';

export type Arm = 'scripted' | 'student-led';

/**
 * The opt-in preview alternates the two arms in pairs, so a listener who calls twice hears both. The first arm
 * of each pair is random, and neither is ever announced.
 */
export function pairedArms(random: (n: number) => number = randomInt) {
  const queue: Arm[] = [];
  return (): Arm => {
    if (!queue.length) queue.push(...(random(2) ? ['student-led', 'scripted'] as const : ['scripted', 'student-led'] as const));
    return queue.shift()!;
  };
}

type Call = { run: Run; phase: 'invited' | 'live' | 'disconnected'; session?: RelaySession; timer?: NodeJS.Timeout };

export class Calls {
  readonly #entries = new Map<string, Call>();
  readonly #observe: Observe;
  readonly #respond: Respond;
  readonly #graceMs: number;
  readonly #options: SceneOptions;
  readonly #assignArm?: () => Arm;
  #coach?: CoachDriver;

  constructor(observe: Observe, respond: Respond, graceMs: number, options: SceneOptions, assignArm?: () => Arm) {
    this.#observe = observe;
    this.#respond = respond;
    this.#graceMs = graceMs;
    this.#options = options;
    this.#assignArm = assignArm;
  }

  /** Without an arm assigner every call uses the configured options, which select the baseline in production. */
  #sceneOptions(runId: string): SceneOptions {
    const arm = this.#assignArm?.();
    if (!arm) return this.#options;
    this.#observe({ type: 'arm.assigned', runId, arm });
    if (arm === 'scripted') return { ...this.#options, coach: undefined };
    return { ...this.#options, coach: this.#options.coach ?? (this.#coach ??= createCoachDriver()) };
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
    const session = new RelaySession(call.run, this.#observe, socket, this.#respond, end => this.#finish(callSid, call, end),
      this.#sceneOptions(call.run.id));
    call.session = session;
    socket.once('close', () => {
      if (call.phase !== 'live' || this.#entries.get(callSid) !== call) return;
      session.release();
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
    if (!call.session) return;
    call.session.finish(end);
    this.#observe({ type: 'session.close', runId: call.run.id, attemptId: call.session.attemptId, ...end });
    call.session = undefined;
  }
}
