import type {
  Decision, EndReason, EventData, PlannedReply, Playback, Preferences,
  ReplyRef, SessionCommand, SessionEvent, TextChunk, TextResponder, TimeProposal, TransportEnd,
} from '../../src/session/contract.ts';
import { fakeResponder } from '../../src/session/fake-responder.ts';

export const checkpointLine =
  'Thanks for letting me know. I’ll mark you out today. Could you check in later about tomorrow’s shift?';

export type StreamingReply = {
  reply: PlannedReply;
  stream: AsyncIterable<TextChunk>;
  signal: AbortSignal;
};

/** Reference driver for synthetic turns. The fixture supplies each scene interpretation explicitly. */
export class FixtureSession {
  readonly events: SessionEvent[] = [];
  readonly commands: SessionCommand[] = [];
  readonly droppedChunks: TextChunk[] = [];
  readonly runId: string;
  readonly #respond: TextResponder;
  readonly #checkpoint = { checkpointId: 'C1', text: checkpointLine };
  #attempt = 1;
  #nextReply = 1;
  #preferences: Preferences = { pace: 'normal', wait: 'normal' };
  #active?: { reply: PlannedReply; controller: AbortController; sentLast: boolean };
  #proposal?: TimeProposal & { seq: number };
  #offerPlaybackSeq?: number;
  #decision?: Decision;
  #keptAttemptId?: string;
  #recap?: string;
  #recapPlayed = false;
  #end?: EndReason;

  constructor(runId: string, respond: TextResponder = fakeResponder) {
    this.runId = runId;
    this.#respond = respond;
    this.#record({ type: 'session.started', attemptId: this.attemptId, preferences: this.#preferences });
    this.#record({ type: 'checkpoint.saved', attemptId: this.attemptId, ...this.#checkpoint });
  }

  get attemptId() { return `A${this.#attempt}`; }

  #record<T extends EventData>(data: T) {
    const event = { ...data, v: 1 as const, runId: this.runId, seq: this.events.length + 1 };
    this.events.push(event);
    return event;
  }

  caller(text: string) {
    if (this.#end || this.#keptAttemptId) throw new Error('The fixture turn is closed');
    return this.#record({ type: 'caller.utterance', attemptId: this.attemptId, text }).seq;
  }

  #cancel() {
    if (!this.#active) return;
    const { reply, controller } = this.#active;
    this.#active = undefined;
    controller.abort();
    const { runId, attemptId, replyId } = reply;
    this.commands.push({ type: 'speech.cancel', runId, attemptId, replyId });
  }

  #plan(text: string, speaker: PlannedReply['speaker'], accepts?: PlannedReply['accepts']): StreamingReply {
    if (this.#end || (this.#keptAttemptId && speaker === 'morgan')) throw new Error('The fixture turn is closed');
    this.#cancel();
    const reply: PlannedReply = {
      runId: this.runId, attemptId: this.attemptId, replyId: `R${this.#nextReply++}`,
      text, speaker, pace: this.#preferences.pace, ...(accepts && { accepts }),
    };
    this.#record({ ...reply, type: 'reply.planned' });
    const controller = new AbortController();
    this.#active = { reply, controller, sentLast: false };
    return { reply, stream: this.#respond(reply, controller.signal), signal: controller.signal };
  }

  morgan(text: string) { return this.#plan(text, 'morgan'); }

  /** Check identity at the speech boundary, even when a generator has already yielded a chunk. */
  dispatch(chunk: TextChunk) {
    const active = this.#active;
    if (!active || active.sentLast || chunk.runId !== this.runId ||
        chunk.attemptId !== this.attemptId || chunk.replyId !== active.reply.replyId) {
      this.droppedChunks.push(chunk);
      return;
    }
    this.commands.push({ ...chunk, type: 'speech.send', pace: active.reply.pace });
    active.sentLast = chunk.last;
  }

  #propose(proposal: TimeProposal) {
    this.#proposal = this.#record({ ...proposal, type: 'time.proposed', attemptId: this.attemptId });
    this.#offerPlaybackSeq = undefined;
    this.#decision = undefined;
  }

  offer(text: string, time: string, throughText: string) {
    requirePrefix(text, throughText);
    const output = this.morgan(text);
    this.#propose({ by: 'morgan', replyId: output.reply.replyId, time, throughText });
    return output;
  }

  callerProposes(text: string, time: string) {
    this.#propose({ by: 'caller', time, utteranceSeq: this.caller(text) });
  }

  morganAccepts(text: string, throughText: string) {
    requirePrefix(text, throughText);
    if (this.#proposal?.by !== 'caller') throw new Error('Expected a pending caller proposal');
    return this.#plan(text, 'morgan', { proposalSeq: this.#proposal.seq, throughText });
  }

  #decide(decision: Decision) {
    this.#decision = decision;
    this.#record({ type: 'decision.recorded', attemptId: this.attemptId, ...decision });
  }

  callerAccepts(text: string) {
    const utteranceSeq = this.caller(text);
    const proposal = this.#proposal;
    if (proposal?.by === 'morgan' && this.#offerPlaybackSeq !== undefined && !this.#decision) {
      this.#decide({
        outcome: 'agreed', time: proposal.time, proposalSeq: proposal.seq,
        playbackSeq: this.#offerPlaybackSeq, utteranceSeq,
      });
    }
  }

  callerDefers(text: string) {
    this.#decide({ outcome: 'deferred', utteranceSeq: this.caller(text) });
    this.#proposal = undefined;
  }

  playback(ref: ReplyRef | null, report: Playback) {
    if (this.#end || (ref && ref.runId !== this.runId)) return;
    // The adapter supplies an established attribution, or null. Never guess the newest reply.
    const known = ref && this.events.some(e => e.type === 'reply.planned' &&
      e.attemptId === ref.attemptId && e.replyId === ref.replyId);
    const ids = ref && known
      ? { attemptId: ref.attemptId, replyId: ref.replyId }
      : { attemptId: null, replyId: null };
    const observed = this.#record({ type: 'playback.reported', ...ids, ...report });
    const active = this.#active;
    if (!active || ids.attemptId !== this.attemptId || ids.replyId !== active.reply.replyId) return;

    const { reply } = active;
    const proposal = this.#proposal;
    const covers = (prefix: string) => reply.text.startsWith(report.playedText) && report.playedText.startsWith(prefix);
    if (proposal?.by === 'morgan' && proposal.replyId === ids.replyId) {
      this.#offerPlaybackSeq = covers(proposal.throughText) ? observed.seq : undefined;
    }
    if (proposal?.by === 'caller' && reply.accepts?.proposalSeq === proposal.seq &&
        covers(reply.accepts.throughText) && !this.#decision && !this.#keptAttemptId) {
      this.#decide({
        outcome: 'agreed', time: proposal.time, proposalSeq: proposal.seq,
        playbackSeq: observed.seq, utteranceSeq: proposal.utteranceSeq,
      });
    }
    if (report.status === 'interrupted') this.#cancel();
    if (report.status === 'complete') {
      if (reply.speaker === 'coach' && report.playedText === this.#recap) this.#recapPlayed = true;
      active.controller.abort();
      this.#active = undefined;
    }
  }

  prefer(text: string, changes: Partial<Preferences>) {
    const utteranceSeq = this.caller(text);
    this.#preferences = { ...this.#preferences, ...changes };
    this.#record({
      type: 'preferences.changed', attemptId: this.attemptId, preferences: this.#preferences, utteranceSeq,
    });
  }

  replay(text: string) {
    const utteranceSeq = this.caller(text);
    const fromAttemptId = this.attemptId;
    this.#cancel();
    this.#attempt++;
    this.#proposal = undefined;
    this.#offerPlaybackSeq = undefined;
    this.#decision = undefined;
    this.#record({
      type: 'attempt.replayed', attemptId: this.attemptId, fromAttemptId,
      checkpointId: this.#checkpoint.checkpointId, utteranceSeq,
    });
    return this.morgan(this.#checkpoint.text);
  }

  keep(text: string) {
    const utteranceSeq = this.caller(text);
    this.#keptAttemptId = this.attemptId;
    this.#record({ type: 'attempt.kept', attemptId: this.attemptId, utteranceSeq });
    switch (this.#decision?.outcome) {
      case 'agreed': this.#recap = `You agreed to check in at ${this.#decision.time}.`; break;
      case 'deferred': this.#recap = 'Tomorrow is open.'; break;
      default: this.#recap = 'I couldn’t confirm a check-in time.';
    }
    return this.#plan(this.#recap, 'coach');
  }

  #endSession(end: EndReason) {
    if (this.#end) return;
    this.#end = end;
    this.#cancel();
    this.#record({ type: 'session.ended', attemptId: this.attemptId, ...end });
    this.commands.push({ type: 'session.close', runId: this.runId, attemptId: this.attemptId, ...end });
  }

  stop(text: string) {
    if (this.#end) return;
    const utteranceSeq = this.#record({ type: 'caller.utterance', attemptId: this.attemptId, text }).seq;
    this.#endSession({ reason: 'stop', utteranceSeq });
  }

  transportEnded(input: TransportEnd) {
    this.#endSession(input.type === 'call.ended'
      ? { reason: 'hangup', endedBy: input.endedBy }
      : { reason: 'transport_lost' });
  }

  complete() {
    if (!this.#recapPlayed) throw new Error('Complete after recap playback');
    this.#endSession({ reason: 'completed' });
  }

  snapshot() {
    return {
      activeAttemptId: this.attemptId, keptAttemptId: this.#keptAttemptId ?? null,
      preferences: this.#preferences, decision: this.#decision ?? null,
      recap: this.#recap ?? null, end: this.#end ?? null,
    };
  }
}

function requirePrefix(text: string, throughText: string) {
  if (!throughText || !text.startsWith(throughText)) throw new Error('Expected a spoken prefix of the reply');
}
