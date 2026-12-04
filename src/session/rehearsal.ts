import type { DialogueTurn, MorganTurn } from '../model/morgan.ts';
import type { AttemptEvent, Decision, EndReason, EventData, KeptEnding, Playback, Preferences, Recap, ReplyRef,
  SessionEvent, TimeProposal } from './contract.ts';
import * as script from './script.ts';

export type Speech = {
  ref: ReplyRef; speaker: 'coach' | 'morgan'; pace: Preferences['pace']; basis: number;
  text?: string; turn?: MorganTurn; accepts?: { proposalSeq: number; throughText: string };
  coachAfter?: boolean; recap?: boolean;
};

type Output = {
  speak: (speech: Speech) => void;
  alreadySent: (text: string) => boolean;
  cancel: () => void;
  end: (reason: EndReason) => void;
  queueCoach: (ready: () => void) => void;
  startRecapDeadline: () => void;
};

export class Run {
  readonly id: string;
  readonly events: SessionEvent[] = [];
  readonly #observe: (event: SessionEvent) => void;

  constructor(id: string, observe: (event: SessionEvent) => void) {
    this.id = id;
    this.#observe = observe;
  }

  event(data: EventData) {
    const event: SessionEvent = { ...data, v: 1, runId: this.id, seq: this.events.length + 1 };
    this.events.push(event);
    this.#observe(event);
    return event.seq;
  }
}

const previewRecap: Recap = ending => script.recapWording(ending.decision);
type Phase = 'intro' | 'absence' | 'followup' | 'reflection';

export class Rehearsal {
  readonly #run: Run;
  readonly #output: Output;
  readonly #recap: Recap;
  #attempt = 1;
  #nextReply = 1;
  #phase: Phase = 'intro';
  #checkpoint?: { checkpointId: string; text: string };
  #preferences: Preferences = { pace: 'normal', wait: 'normal' };
  #proposal?: TimeProposal & { seq: number };
  #decision?: Decision & { seq: number };
  #offerPlaybackSeq?: number;
  #acceptingReply?: Speech;
  #current?: Speech;
  #last?: Speech;
  #coachQueuedFor?: Speech;
  #kept?: KeptEnding;
  #held = false;
  #clarifying = false;
  #fragment = '';
  #ended = false;
  #dialogue: (DialogueTurn & { replyId?: string })[] = [];

  constructor(run: Run, output: Output, recap: Recap = previewRecap) {
    this.#run = run;
    this.#output = output;
    this.#recap = recap;
  }

  get attemptId() { return 'A' + this.#attempt; }
  get #basis() { return this.#decision?.seq ?? this.#proposal?.seq ?? 0; }

  start() {
    this.#record({ type: 'session.started', preferences: this.#preferences });
    this.#say('coach', script.greeting);
  }

  #record(data: AttemptEvent) {
    return this.#run.event({ ...data, attemptId: this.attemptId });
  }

  current(speech: Speech) {
    // The acceptance that established a decision may finish its own sentence and coaching.
    return !this.#ended && this.#current === speech && speech.ref.attemptId === this.attemptId &&
      (speech.basis === this.#basis || speech === this.#acceptingReply);
  }

  interrupt() {
    this.#current = undefined;
    this.#output.cancel();
  }

  #new(speaker: Speech['speaker']): Speech {
    this.interrupt();
    const ref = { runId: this.#run.id, attemptId: this.attemptId, replyId: 'R' + this.#nextReply++ };
    const speech = { ref, speaker, pace: this.#preferences.pace, basis: this.#basis };
    this.#current = speech;
    this.#last = speech;
    if (speaker === 'morgan') this.#dialogue.push({ role: 'assistant', content: '', replyId: ref.replyId });
    return speech;
  }

  #say(speaker: Speech['speaker'], text: string, details: Partial<Pick<Speech, 'accepts' | 'recap' | 'coachAfter'>> = {}) {
    const speech = this.#new(speaker);
    Object.assign(speech, details, { text });
    this.planned(speech, text);
    this.#output.speak(speech);
  }

  planned(speech: Speech, text: string) {
    speech.text = text;
    this.#record({ type: 'reply.planned', speaker: speech.speaker, replyId: speech.ref.replyId,
      pace: speech.pace, text, ...(speech.accepts && { accepts: speech.accepts }) });
  }

  #answer(callerText: string, instruction: string, coachAfter = false) {
    // The last dialogue entry is the current caller turn. The model receives that turn separately.
    const history = this.#dialogue.slice(0, -1).filter(t => t.content).map(({ role, content }) => ({ role, content }));
    const speech = this.#new('morgan');
    const absence = this.#checkpoint ? 'You accepted today’s absence.' : 'The caller is speaking to you before their shift.';
    const pending = !this.#decision && this.#proposal ? ` There is a pending ${this.#proposal.by} proposal for ${this.#proposal.time}.` : '';
    const sceneFacts = `This is a rehearsal of calling in sick before a shift. The follow-up concerns tomorrow’s shift. ${absence} Current choice: ${script.readback(this.#decision)}${pending} ${instruction} ` +
      'Only the assistant words in the dialogue have attributable playback. The application handles offers, agreements, and coaching.';
    speech.turn = { ref: speech.ref, sceneFacts, history, callerText };
    speech.coachAfter = coachAfter;
    this.#output.speak(speech);
  }

  #propose(proposal: TimeProposal) {
    this.#proposal = { ...proposal, seq: this.#record({ type: 'time.proposed', ...proposal }) };
    this.#offerPlaybackSeq = undefined;
    this.#decision = undefined;
    this.#acceptingReply = undefined;
    this.#clarifying = false;
    return this.#proposal;
  }

  #offer(prefix = '') {
    const speech = this.#new('morgan');
    const { time, throughText, text } = script.offer;
    this.#propose({ by: 'morgan', time, throughText: prefix + throughText, replyId: speech.ref.replyId });
    speech.basis = this.#basis;
    this.planned(speech, prefix + text);
    this.#output.speak(speech);
  }

  #decide(decision: Decision) {
    this.#decision = { ...decision, seq: this.#record({ type: 'decision.recorded', ...decision }) };
    this.#acceptingReply = undefined;
    this.#clarifying = false;
  }

  #acceptCaller(proposal: TimeProposal & { seq: number }, prefix = '') {
    const throughText = prefix + script.acceptance(proposal.time, this.#output.alreadySent);
    this.#say('morgan', throughText + '.', { accepts: { proposalSeq: proposal.seq, throughText }, coachAfter: true });
  }

  playback(speech: Speech | undefined, report: Playback) {
    const ids = speech ? { attemptId: speech.ref.attemptId, replyId: speech.ref.replyId } : { attemptId: null, replyId: null };
    const seq = this.#run.event({ type: 'playback.reported', ...ids, ...report });
    if (speech?.ref.attemptId === this.attemptId && speech.speaker === 'morgan') {
      const turn = this.#dialogue.find(t => t.replyId === speech.ref.replyId);
      if (turn && report.playedText.length > turn.content.length) turn.content = report.playedText;
    }
    if (!speech || !this.current(speech)) return;
    const proposal = this.#proposal;
    if (!this.#kept && !this.#decision && proposal) {
      if (proposal.by === 'morgan' && proposal.replyId === speech.ref.replyId && report.playedText.startsWith(proposal.throughText)) {
        this.#offerPlaybackSeq ??= seq;
      }
      if (proposal.by === 'caller' && speech.accepts?.proposalSeq === proposal.seq && report.playedText.startsWith(speech.accepts.throughText)) {
        this.#decide({ outcome: 'agreed', time: proposal.time, proposalSeq: proposal.seq, playbackSeq: seq, utteranceSeq: proposal.utteranceSeq });
        this.#acceptingReply = speech;
      }
    }
    if (report.status !== 'complete') return;
    if (speech.recap) {
      this.#output.end({ reason: 'completed' });
    } else if (speech.coachAfter && this.#coachQueuedFor !== speech) {
      this.#coachQueuedFor = speech;
      this.#output.queueCoach(() => {
        if (!this.current(speech) || this.#kept) return;
        this.#phase = 'reflection';
        this.#say('coach', script.reflection);
      });
    }
  }

  #replay(utteranceSeq: number) {
    if (!this.#checkpoint) return this.#say('coach', 'You can start with Morgan now, or ask for an example.');
    const fromAttemptId = this.attemptId;
    this.#attempt++;
    this.#phase = 'followup';
    this.#proposal = this.#decision = this.#offerPlaybackSeq = this.#acceptingReply = undefined;
    this.#fragment = '';
    this.#held = this.#clarifying = false;
    this.#dialogue = [];
    this.#record({ type: 'attempt.replayed', fromAttemptId, checkpointId: this.#checkpoint.checkpointId, utteranceSeq });
    this.#say('morgan', this.#checkpoint.text);
  }

  #repeat() {
    const last = this.#last;
    if (last && !this.#decision && this.#proposal?.by === 'morgan' && this.#proposal.replyId === last.ref.replyId) return this.#offer();
    if (last?.accepts && this.#proposal?.by === 'caller' && !this.#decision) return this.#acceptCaller(this.#proposal);
    const played = this.#dialogue.find(t => t.replyId === last?.ref.replyId)?.content;
    const text = last?.text || played;
    if (last && text) return this.#say(last.speaker, text, { coachAfter: last.coachAfter });
    this.#say('coach', 'Take your time. You can carry on when you’re ready.');
  }

  #keep(utteranceSeq: number) {
    const keepSeq = this.#record({ type: 'attempt.kept', utteranceSeq });
    this.#output.startRecapDeadline();
    // Capture evidence at the keep boundary. Later playback can only enter the run history.
    const evidence = this.#run.events.filter(e => e.attemptId === this.attemptId).map(e => {
      const copy = structuredClone(e);
      if ('preferences' in copy) Object.freeze(copy.preferences);
      if (copy.type === 'reply.planned' && copy.accepts) Object.freeze(copy.accepts);
      return Object.freeze(copy);
    });
    this.#kept = Object.freeze({ runId: this.#run.id, attemptId: this.attemptId, keepSeq,
      proposal: this.#proposal ? Object.freeze({ ...this.#proposal }) : null,
      decision: this.#decision ? Object.freeze({ ...this.#decision }) : null, evidence: Object.freeze(evidence) });
    this.#say('coach', this.#recap(this.#kept), { recap: true });
  }

  finish(reason: EndReason) {
    if (this.#ended) return;
    this.#ended = true;
    this.interrupt();
    if (this.#kept) this.#record({ type: 'recap.delivery', keepSeq: this.#kept.keepSeq,
      delivery: reason.reason === 'completed' ? 'confirmed' : 'unconfirmed' });
    this.#record({ type: 'session.ended', ...reason });
  }

  #utterance(text: string, changes: Partial<Preferences>) {
    const utteranceSeq = this.#record({ type: 'caller.utterance', text });
    if (Object.keys(changes).length) {
      this.#preferences = { ...this.#preferences, ...changes };
      this.#record({ type: 'preferences.changed', preferences: this.#preferences, utteranceSeq });
    }
    return utteranceSeq;
  }

  #reopen(utteranceSeq: number) {
    if (!this.#proposal && !this.#decision) return;
    this.#record({ type: 'choice.reopened', utteranceSeq });
    this.#proposal = this.#decision = this.#offerPlaybackSeq = this.#acceptingReply = undefined;
    this.#phase = 'followup';
    this.#clarifying = false;
  }

  #clarify(prefix = '') {
    if (this.#clarifying) {
      if (prefix) this.#say('morgan', prefix.trimEnd());
      return;
    }
    this.#clarifying = true;
    this.#say('morgan', prefix + script.clarify);
  }

  caller(raw: string) {
    const words = raw.trim();
    if (!words || this.#ended) return;
    const { changes, content } = script.preferences(script.normalize(words));
    if (script.stopRequested(content)) {
      const utteranceSeq = this.#record({ type: 'caller.utterance', text: words });
      return this.#output.end({ reason: 'stop', utteranceSeq });
    }
    if (this.#kept) return;
    this.interrupt();
    const retry = script.retryRequested(content);
    const repeat = script.repeatRequested(content);
    const keep = script.keepRequested(content) && !!this.#checkpoint;
    const hold = script.holdRequested(content);
    const resume = this.#held && /^(?:(?:okay|ok)[, ]+)?(?:go on|continue|carry on|go ahead|i'm ready)[.! ]*$/.test(content);
    if (retry || repeat || keep || hold || resume || !content) {
      const seq = this.#utterance(words, changes);
      if (retry) return this.#replay(seq);
      if (keep) return this.#keep(seq);
      if (hold) { this.#held = true; return; }
      if (resume) this.#held = false;
      if (resume || repeat) return this.#repeat();
      return this.#say('coach', 'Of course. Take your time.');
    }
    this.#held = false;
    const callerText = this.#fragment ? this.#fragment + ' ' + words : words;
    const s = this.#fragment ? script.preferences(script.normalize(callerText)).content : content;
    if ((changes.wait ?? this.#preferences.wait) === 'extra' && script.unfinished(s)) {
      if (Object.keys(changes).length) this.#utterance(words, changes);
      this.#record({ type: 'caller.fragment', text: words });
      this.#fragment = callerText.replace(/[.,!?…]+$/, '');
      return;
    }
    this.#fragment = '';
    const seq = this.#utterance(callerText, changes);
    if (this.#phase === 'intro' || this.#phase === 'absence') {
      if (script.isAbsence(s)) {
        this.#dialogue.push({ role: 'user', content: callerText });
        this.#phase = 'followup';
        this.#checkpoint = { checkpointId: 'C1', text: script.checkpointLine };
        this.#record({ type: 'checkpoint.saved', ...this.#checkpoint });
        return this.#say('morgan', this.#checkpoint.text);
      }
      if (script.wantsExample(s)) return this.#say('coach', 'For example, “Hi Morgan, I’m sick and can’t come in today.” You can use your own words. Say start when you’re ready.');
      if (script.startsScene(s)) {
        this.#phase = 'absence';
        return this.#say('morgan', 'Hi, this is Morgan, your shift supervisor. What’s up?');
      }
      if (this.#phase === 'intro') return this.#say('coach', 'Would you like an example, or are you ready to start with Morgan?');
      this.#dialogue.push({ role: 'user', content: callerText });
      return this.#answer(callerText, 'Respond as the supervisor and give the caller room to explain why they called.');
    }
    this.#dialogue.push({ role: 'user', content: callerText });
    const { choice, readBack, explanation } = script.sceneTurn(s);
    const prefix = explanation ? explanation + ' ' : '';
    const readDecision = () => this.#say('morgan', prefix + script.readback(this.#decision), { coachAfter: true });
    if (choice.kind === 'readback' || (choice.kind === 'askTime' && this.#decision?.outcome === 'agreed')) return readDecision();
    if (choice.kind === 'defer') {
      this.#decide({ outcome: 'deferred', utteranceSeq: seq });
      if (readBack || explanation) return readDecision();
      return this.#answer(callerText, 'Acknowledge that tomorrow was left open, without offering another time.', true);
    }
    if (choice.kind === 'askTime' || choice.kind === 'changeTime') {
      this.#phase = 'followup';
      if (choice.kind === 'changeTime' && this.#proposal?.time === script.offer.time) {
        this.#reopen(seq);
        return this.#say('morgan', prefix + 'What time would work better for you?');
      }
      return this.#offer(prefix);
    }
    const proposal = this.#proposal;
    const heardOffer = proposal?.by === 'morgan' && this.#offerPlaybackSeq !== undefined && !this.#decision;
    if (choice.kind === 'time') {
      const activeTime = this.#decision?.outcome === 'deferred' ? undefined : proposal?.time;
      const time = (activeTime && script.resolveTimeReference(choice.time, activeTime)) ?? choice.time;
      if (this.#decision?.outcome === 'agreed' && this.#decision.time === time) return readDecision();
      if (!heardOffer || proposal.time !== time) {
        this.#phase = 'followup';
        return this.#acceptCaller(this.#propose({ by: 'caller', time, utteranceSeq: seq }), prefix);
      }
    }
    if (choice.kind === 'assent' || choice.kind === 'time') {
      const answersOffer = choice.kind === 'time' || (proposal?.by === 'morgan' && this.#last?.ref.replyId === proposal.replyId);
      if (answersOffer && !this.#decision && proposal?.by === 'morgan' && this.#offerPlaybackSeq !== undefined) {
        this.#decide({ outcome: 'agreed', time: proposal.time, proposalSeq: proposal.seq, playbackSeq: this.#offerPlaybackSeq, utteranceSeq: seq });
        if (readBack || explanation) return readDecision();
        return this.#answer(callerText, 'Briefly acknowledge the agreed time.', true);
      }
      return readDecision();
    }
    if (choice.kind === 'withdraw') {
      // Rejecting a different time does not withdraw an existing agreement.
      if (choice.times.length && proposal && !choice.times.some(time => script.resolveTimeReference(time, proposal.time))) {
        if (this.#decision) return readDecision();
      } else if (this.#decision?.outcome !== 'deferred') {
        this.#reopen(seq);
      }
      return readBack ? readDecision() : this.#clarify(prefix);
    }
    if (choice.kind === 'uncertain') {
      if (choice.revised && this.#decision) this.#reopen(seq);
      return readBack ? readDecision() : this.#clarify(prefix);
    }
    if (readBack) return readDecision();
    if (explanation) return this.#say('morgan', explanation);
    if (this.#phase === 'reflection' && !/^(?:who|what|when|can|could|why|do|how|is)\b/.test(s)) {
      return this.#say('coach', 'Would you like to keep this ending, or try again?');
    }
    this.#answer(callerText, 'Answer the caller briefly. For an unclear choice ask one neutral question. Do not make a new arrangement.');
  }
}
