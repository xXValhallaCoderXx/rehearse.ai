import type { DialogueTurn, MorganTurn } from '../model/morgan.ts';
import * as coachText from './coach.ts';
import type { CoachDriver, CoachHooks, CoachTag } from './coach.ts';
import type { AttemptEvent, Decision, EndReason, EventData, KeptEnding, PendingQuestion, Playback, Preferences, Recap, ReplyRef,
  SessionEvent, TimeProposal } from './contract.ts';
import * as script from './script.ts';

export type Speech = {
  ref: ReplyRef; speaker: 'coach' | 'morgan' | 'role'; pace: Preferences['pace']; basis: number;
  text?: string; turn?: MorganTurn; accepts?: { proposalSeq: number; throughText: string };
  coachAfter?: boolean; recap?: boolean; returnTo?: PendingQuestion;
  /** Student-led preview only: the named role this reply speaks, and the hooks that tag and guard a coach stream. */
  role?: string; coach?: CoachHooks;
  /** Student-led preview only: while this reply plays, it may claim words it shares with earlier replies. */
  preferActive?: boolean;
};

type Output = {
  speak: (speech: Speech) => void;
  alreadySent: (text: string, exceptReplyId?: string) => boolean;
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
const morganOpening = 'Hi, this is Morgan, your shift supervisor. What’s up?';
/** 'open' is the student’s own practice in the opt-in student-led preview. The baseline never enters it. */
type Phase = 'intro' | 'absence' | 'followup' | 'reflection' | 'open';
type OpenPractice = { role: string; checkpoint?: { checkpointId: string; text: string; role: string }; said: number[] };

export class Rehearsal {
  readonly #run: Run;
  readonly #output: Output;
  readonly #recap: Recap;
  /** Undefined for the baseline. Every student-led branch below checks it. */
  readonly #coach?: CoachDriver;
  #open?: OpenPractice;
  #openCheckpoints = 0;
  #before?: Speech;
  #attempt = 1;
  #nextReply = 1;
  #phase: Phase = 'intro';
  #checkpoint?: { checkpointId: string; text: string };
  #preferences: Preferences = { pace: 'normal', wait: 'normal' };
  #proposal?: TimeProposal & { seq: number };
  #decision?: Decision & { seq: number };
  #question?: PendingQuestion;
  /** Played words through the offered time in the reply that asks the pending offer. */
  #offerThrough?: string;
  /** Morgan’s offer that a later reply superseded. Its earlier playback cannot settle a bare assent. */
  #detoured?: PendingQuestion;
  #helpQuestion?: PendingQuestion;
  #explainedOption?: 'open' | 'time';
  #acceptingReply?: Speech;
  #current?: Speech;
  #last?: Speech;
  #coachQueuedFor?: Speech;
  #kept?: KeptEnding;
  #held = false;
  #detours = 0;
  #fragment = '';
  #ended = false;
  #dialogue: (DialogueTurn & { replyId?: string })[] = [];

  constructor(run: Run, output: Output, recap: Recap = previewRecap, coach?: CoachDriver) {
    this.#run = run;
    this.#output = output;
    this.#recap = recap;
    this.#coach = coach;
  }

  get attemptId() { return 'A' + this.#attempt; }
  get #basis() { return this.#decision?.seq ?? this.#proposal?.seq ?? 0; }

  start() {
    this.#record({ type: 'session.started', preferences: this.#preferences });
    this.#ask('coach', 'start', this.#coach?.greeting ?? script.greeting);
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
    this.#before = this.#last;
    this.#last = speech;
    if (speaker === 'morgan') this.#dialogue.push({ role: 'assistant', content: '', replyId: ref.replyId });
    return speech;
  }

  #say(speaker: Speech['speaker'], text: string,
       details: Partial<Pick<Speech, 'accepts' | 'recap' | 'coachAfter' | 'returnTo' | 'role' | 'preferActive'>> = {}) {
    const speech = this.#new(speaker);
    Object.assign(speech, details, { text });
    // Morgan asks only through #ask, #offer and #resumeOffer. Whatever she states here, such as a readback
    // or an explanation of an option, is what a following “okay” answers, so it supersedes her offer.
    if (speaker === 'morgan') this.#detour(this.#question);
    this.planned(speech, text);
    this.#output.speak(speech);
    return speech;
  }

  #setQuestion(question: PendingQuestion, offerThrough?: string) {
    // Coach help temporarily takes the floor. Morgan’s question keeps its original evidence.
    if (question.expects === 'help') this.#helpQuestion = question;
    else {
      this.#question = question;
      this.#offerThrough = offerThrough;
      this.#helpQuestion = this.#detoured = undefined;
    }
    this.#record({ type: 'question.asked', ...question });
  }

  #ask(speaker: PendingQuestion['speaker'], expects: PendingQuestion['expects'], text: string, prefix = '',
       evidence?: Pick<PendingQuestion, 'proposalSeq' | 'playbackSeq'>) {
    const speech = this.#new(speaker);
    this.planned(speech, prefix + text);
    this.#setQuestion({ speaker, expects, text, replyId: speech.ref.replyId, ...evidence });
    this.#output.speak(speech);
  }

  planned(speech: Speech, text: string) {
    speech.text = text;
    this.#record({ type: 'reply.planned', speaker: speech.speaker, replyId: speech.ref.replyId,
      pace: speech.pace, text, ...(speech.role && { role: speech.role }), ...(speech.accepts && { accepts: speech.accepts }) });
    // Student-led preview: the first complete line of a role is the checkpoint that rewind restores word for word.
    const open = this.#open;
    if (open && !open.checkpoint && speech.turn && speech.speaker === 'role' && speech.role === open.role && this.current(speech)) {
      open.checkpoint = { checkpointId: 'O' + ++this.#openCheckpoints, text, role: open.role };
      this.#record({ type: 'checkpoint.saved', checkpointId: open.checkpoint.checkpointId, text });
    }
  }

  #answer(callerText: string, instruction: string, coachAfter = false, returnTo?: PendingQuestion) {
    // The last dialogue entry is the current caller turn. The model receives that turn separately.
    const history = this.#dialogue.slice(0, -1).filter(t => t.content).map(({ role, content }) => ({ role, content }));
    const speech = this.#new('morgan');
    const absence = this.#checkpoint ? 'You accepted today’s absence.' : 'The caller is speaking to you before their shift.';
    const pending = !this.#decision && this.#proposal ? ` There is a pending ${this.#proposal.by} proposal for ${this.#proposal.time}.` : '';
    const sceneFacts = `This is a rehearsal of calling in sick before a shift. The follow-up concerns tomorrow’s shift. ${absence} Current choice: ${script.readback(this.#decision)}${pending} ${instruction} ` +
      'Only the assistant words in the dialogue have attributable playback. The application handles offers, agreements, and coaching.';
    speech.turn = { ref: speech.ref, sceneFacts, history, callerText };
    speech.coachAfter = coachAfter;
    speech.returnTo = this.#detour(returnTo);
    this.#output.speak(speech);
  }

  /**
   * A reply that is not Morgan’s question starts: a side answer or controls explanation that will return to
   * the question, or a statement from Morgan. From now on her offer must be resumed and heard again, even if
   * the reply is cut short. Coach housekeeping (“Of course. Take your time.”) leaves the offer standing.
   */
  #detour(returnTo?: PendingQuestion) {
    if (returnTo?.expects === 'offer') this.#detoured = returnTo;
    return returnTo;
  }

  #propose(proposal: TimeProposal) {
    this.#proposal = { ...proposal, seq: this.#record({ type: 'time.proposed', ...proposal }) };
    this.#question = this.#helpQuestion = undefined;
    this.#decision = undefined;
    this.#acceptingReply = undefined;
    return this.#proposal;
  }

  #offer(prefix = '', distinguish = false) {
    let wording = script.offer;
    if (distinguish) {
      const fresh = script.freshOffers.find(line => !this.#output.alreadySent(line.throughText));
      if (!fresh) {
        this.#proposal = undefined;
        return this.#ask('morgan', 'time', 'What time would work for you?', prefix);
      }
      wording = { ...script.offer, ...fresh };
    }
    const speech = this.#new('morgan');
    const { time, throughText, text } = wording;
    const proposal = this.#propose({ by: 'morgan', time, throughText: prefix + throughText, replyId: speech.ref.replyId });
    speech.basis = this.#basis;
    this.planned(speech, prefix + text);
    this.#setQuestion({ speaker: 'morgan', expects: 'offer', text, replyId: speech.ref.replyId, proposalSeq: proposal.seq }, prefix + throughText);
    this.#output.speak(speech);
  }

  /** Resume a heard offer after a detour in words Relay can attribute. Its playback must be heard again. */
  #resumeOffer(question: PendingQuestion, prefix: string) {
    const wording = [script.offer, ...script.freshOffers].find(line => !this.#output.alreadySent(prefix + line.throughText));
    if (!wording) return this.#offer(prefix, true);
    const speech = this.#new('morgan');
    this.planned(speech, prefix + wording.text);
    this.#setQuestion({ speaker: 'morgan', expects: 'offer', text: wording.text, replyId: speech.ref.replyId,
      proposalSeq: question.proposalSeq }, prefix + wording.throughText);
    this.#output.speak(speech);
  }

  #decide(decision: Decision) {
    this.#decision = { ...decision, seq: this.#record({ type: 'decision.recorded', ...decision }) };
    this.#acceptingReply = undefined;
    this.#question = this.#helpQuestion = undefined;
    this.#detours = 0;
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
    if (!speech || speech.ref.attemptId !== this.attemptId) return;
    const proposal = this.#proposal;
    if (!this.#kept && !this.#decision && proposal) {
      const question = this.#question;
      // A late report of an offer that a detour has since superseded cannot establish that it was heard.
      if (proposal.by === 'morgan' && question?.expects === 'offer' && question.proposalSeq === proposal.seq &&
          question !== this.#detoured &&
          question.playbackSeq === undefined && question.replyId === speech.ref.replyId && this.#offerThrough &&
          report.playedText.startsWith(this.#offerThrough)) {
        question.playbackSeq = seq;
        this.#record({ type: 'question.heard', replyId: speech.ref.replyId, proposalSeq: proposal.seq, playbackSeq: seq });
      }
      if (this.current(speech) && proposal.by === 'caller' && speech.accepts?.proposalSeq === proposal.seq && report.playedText.startsWith(speech.accepts.throughText)) {
        this.#decide({ outcome: 'agreed', time: proposal.time, proposalSeq: proposal.seq, playbackSeq: seq, utteranceSeq: proposal.utteranceSeq });
        this.#acceptingReply = speech;
      }
    }
    if (!this.current(speech) || report.status !== 'complete') return;
    if (speech.recap) {
      this.#output.end({ reason: 'completed' });
    } else if (speech.coachAfter && this.#coachQueuedFor !== speech) {
      this.#coachQueuedFor = speech;
      this.#output.queueCoach(() => {
        if (!this.current(speech) || this.#kept) return;
        this.#phase = 'reflection';
        this.#ask('coach', 'reflection', script.reflection);
      });
    } else if (speech.returnTo && this.#question === speech.returnTo && !this.#held && !this.#kept) {
      this.#repeatQuestion('', true, true);
    }
  }

  #replay(utteranceSeq: number) {
    const open = this.#open?.checkpoint;
    if (this.#open && !open) return this.#say('coach', 'There’s nothing to try again yet. You can keep going, or ask me for words.', { preferActive: true });
    if (!this.#checkpoint && !open) return this.#say('coach', 'You can start with Morgan now, or ask for an example.');
    const fromAttemptId = this.attemptId;
    this.#attempt++;
    this.#phase = 'followup';
    this.#proposal = this.#decision = this.#acceptingReply = this.#question = this.#helpQuestion = this.#explainedOption = undefined;
    this.#fragment = '';
    this.#held = false;
    this.#detours = 0;
    this.#dialogue = [];
    if (open) {
      // Student-led preview: the role speaks its stored checkpoint line again in a new attempt.
      this.#phase = 'open';
      this.#open = { role: open.role, checkpoint: open, said: [] };
      this.#record({ type: 'attempt.replayed', fromAttemptId, checkpointId: open.checkpointId, utteranceSeq });
      return this.#say('role', open.text, { role: open.role, preferActive: true });
    }
    this.#open = undefined;
    const checkpoint = this.#checkpoint!;
    this.#record({ type: 'attempt.replayed', fromAttemptId, checkpointId: checkpoint.checkpointId, utteranceSeq });
    this.#ask('morgan', 'availability', checkpoint.text);
  }

  /**
   * A literal repeat keeps the offer’s playback evidence. Resuming after a detour (a side answer,
   * coach help or an unrelated remark) needs the restated offer to be heard before a bare assent counts.
   */
  #repeatQuestion(prefix = '', distinguish = false, resume = false) {
    const question = this.#question;
    if (!question) {
      if (this.#decision) return this.#ask('coach', 'reflection', script.reflection, prefix);
      if (this.#proposal?.by === 'caller') return this.#acceptCaller(this.#proposal, prefix);
      return this.#ask('morgan', 'choice', script.clarify, prefix);
    }
    if (question.expects === 'offer') {
      if (this.#resumeNeeded(question) || (question.playbackSeq && resume)) return this.#resumeOffer(question, prefix);
      if (!question.playbackSeq) return this.#offer(prefix, distinguish);
      return this.#ask(question.speaker, 'offer', question.text, prefix,
        { proposalSeq: question.proposalSeq, playbackSeq: question.playbackSeq });
    }
    this.#ask(question.speaker, question.expects, question.text, prefix);
  }

  /**
   * Morgan must resume her offer, and the learner must hear the resumption through the time, before a bare
   * assent counts: a later reply superseded the offer after it was heard, or Morgan restated an offer she
   * made earlier and no playback of the restatement reached the time.
   */
  #resumeNeeded(question?: PendingQuestion) {
    const proposal = this.#proposal;
    if (question?.expects !== 'offer' || proposal?.by !== 'morgan' || question.proposalSeq !== proposal.seq) return false;
    if (question === this.#detoured && question.playbackSeq !== undefined) return true;
    return question.playbackSeq === undefined && question.replyId !== proposal.replyId;
  }

  #repeat() {
    const last = this.#last;
    if (last?.speaker === 'coach' && this.#question?.speaker === 'morgan') return this.#repeatQuestion('', true);
    if (this.#question?.expects === 'offer' && this.#question.replyId === last?.ref.replyId) return this.#repeatQuestion();
    if (last?.accepts && this.#proposal?.by === 'caller' && !this.#decision) return this.#acceptCaller(this.#proposal);
    const played = this.#dialogue.find(t => t.replyId === last?.ref.replyId)?.content;
    const text = last?.text || played;
    if (last && text) return this.#say(last.speaker, text, { coachAfter: last.coachAfter,
      ...(last.role && { role: last.role }), ...(last.preferActive && { preferActive: true }) });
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
    const open = this.#open;
    if (!open) return this.#say('coach', this.#recap(this.#kept), { recap: true });
    // Student-led preview: quote only what the student said to the role in the kept attempt.
    const said = evidence.flatMap(e => e.type === 'caller.utterance' && open.said.includes(e.seq) ? [e.text] : []);
    this.#say('coach', coachText.openRecap(open.role, said, text => this.#output.alreadySent(text)), { recap: true, preferActive: true });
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
    this.#proposal = this.#decision = this.#question = this.#helpQuestion = this.#acceptingReply = undefined;
    this.#phase = 'followup';
    this.#detours = 0;
  }

  #help(prefix = '') {
    const example = this.#decision
      ? 'You could say “keep this ending” or “try again.”'
      : 'For example, you could name a time to call, or say “leave tomorrow open.”';
    this.#ask('coach', 'help', 'Coach here. ' + example + ' Would you like an example, to try again, or to stop?', prefix);
  }

  #example() {
    const text = this.#decision
      ? 'For example, you could say “keep this ending” to hear the recap, or “try again” to return to Morgan’s question.'
      : 'For example, you could say “I can check in at five” or “I’d like to leave tomorrow open.” What would you like to say to Morgan?';
    this.#ask('coach', 'help', text);
  }

  #recover(clarify: boolean, prefix = '') {
    this.#detours = Math.min(2, this.#detours + 1);
    if (this.#detours === 2) return this.#coach ? this.#coachTurn(this.#turn.text, this.#turn.seq, prefix) : this.#help(prefix);
    if (clarify) return this.#ask('morgan', 'choice', script.clarify, prefix);
    return this.#repeatQuestion(prefix, true, true);
  }

  /** With an ending chosen and no question pending, a detour reply hands back to the coach. */
  get #coachAfterDetour() { return !!this.#decision && !this.#question; }

  #controls(text: string) {
    if (this.#open) return this.#say('coach', text, { preferActive: true });
    if (this.#phase === 'intro') return this.#ask('coach', 'start', text + ' Would you like an example, or are you ready to start with Morgan?');
    this.#say('coach', text, { returnTo: this.#detour(this.#question), coachAfter: this.#coachAfterDetour });
  }

  caller(raw: string) {
    const words = raw.trim();
    if (!words || this.#ended) return;
    const normalized = script.normalize(words);
    const choosingEnding = !this.#kept && this.#question?.expects === 'reflection';
    if (script.stopRequested(normalized, this.#fragment, choosingEnding)) {
      const utteranceSeq = this.#record({ type: 'caller.utterance', text: words });
      return this.#output.end({ reason: 'stop', utteranceSeq });
    }
    if (this.#kept) return;
    this.interrupt();
    const { changes, content } = script.preferences(script.joinControlFragment(normalized, this.#fragment));
    const retry = script.retryRequested(content, choosingEnding);
    const repeat = script.repeatRequested(content);
    const repeatQuestion = script.repeatQuestionRequested(content);
    const keep = script.keepRequested(content) && (!!this.#checkpoint || !!this.#open?.checkpoint);
    const hold = script.pauseRequested(content);
    const resume = this.#held && /^(?:(?:okay|ok)[, ]+)?(?:go on|continue|carry on|go ahead|i'm ready)[.! ]*$/.test(content);
    if (retry || repeat || repeatQuestion || keep || hold || resume || !content) {
      const seq = this.#utterance(words, changes);
      if (retry) return this.#replay(seq);
      if (keep) return this.#keep(seq);
      if (hold) { this.#held = true; return; }
      if (resume || repeatQuestion || repeat) {
        this.#held = false;
        this.#fragment = '';
        // Student-led preview: in the student’s own practice, or straight after a coach reply, the last reply is the question.
        const coachLed = !!this.#open || !!this.#last?.coach;
        if (repeatQuestion) {
          if (!repeat) this.#detours = Math.max(1, this.#detours);
          return coachLed ? this.#repeat() : this.#repeatQuestion('', true);
        }
        if (resume) return coachLed ? this.#repeat() : this.#repeatQuestion('', true);
        return this.#repeat();
      }
      if (this.#held) return;
      return this.#say('coach', 'Of course. Take your time.');
    }
    const continuing = this.#held || !!this.#fragment;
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
    this.#turn = { text: callerText, seq };
    const controls = script.controlsAnswer(s);
    if (controls) return this.#controls(controls);
    if (this.#open) {
      // Student-led preview: the student’s own practice, after every control above has had its turn. Choosing the
      // planned practice hands over to Morgan’s scene before the model is asked anything.
      if (this.#choosesPlanned(s)) {
        this.#open = undefined;
        this.#phase = 'absence';
        this.#detours = 0;
        return this.#ask('morgan', 'absence', morganOpening);
      }
      // Declining a switch is said to the coach, not the role, so the recap does not quote it.
      const keepRole = coachText.declinesSwitch(s);
      if (!keepRole) this.#open.said.push(seq);
      return this.#coachTurn(callerText, seq, '', keepRole);
    }
    if (this.#phase === 'intro' || this.#phase === 'absence') {
      if (script.isAbsence(s)) {
        this.#dialogue.push({ role: 'user', content: callerText });
        this.#phase = 'followup';
        this.#checkpoint = { checkpointId: 'C1', text: script.checkpointLine };
        this.#record({ type: 'checkpoint.saved', ...this.#checkpoint });
        this.#detours = 0;
        return this.#ask('morgan', 'availability', this.#checkpoint.text);
      }
      if (this.#coach) {
        // Student-led preview: only a whole request to begin opens Morgan’s scene. The coach works out the rest.
        // Greeting Morgan counts only before Morgan has answered.
        if (coachText.wantsToStart(s) || this.#choosesPlanned(s, this.#phase === 'intro')) {
          this.#phase = 'absence';
          this.#detours = 0;
          return this.#ask('morgan', 'absence', morganOpening);
        }
        if (this.#phase === 'intro' || script.wantsExample(s)) return this.#coachTurn(callerText, seq);
      } else {
        if (script.wantsExample(s)) return this.#ask('coach', 'start', 'For example, “Hi Morgan, I’m sick and can’t come in today.” You can use your own words. Say start when you’re ready.');
        if (script.startsScene(s)) {
          this.#phase = 'absence';
          return this.#ask('morgan', 'absence', morganOpening);
        }
        if (this.#phase === 'intro') return this.#ask('coach', 'start', 'Would you like an example, or are you ready to start with Morgan?');
      }
      this.#dialogue.push({ role: 'user', content: callerText });
      if (this.#detours++ > 0) {
        if (this.#coach) return this.#coachTurn(callerText, seq);
        return this.#say('coach', 'You can tell Morgan why you called, ask me for an example, or stop.');
      }
      return this.#answer(callerText, 'Respond briefly as the supervisor using the known facts. Leave the question to the application.', false, this.#question);
    }
    this.#dialogue.push({ role: 'user', content: callerText });
    const pending = this.#question;
    const explainedOption = this.#explainedOption;
    this.#explainedOption = undefined;
    if (script.helpRequested(s)) return this.#coach ? this.#coachTurn(callerText, seq) : this.#example();
    // Answer a grounded side question, then apply any choice the learner made in the same turn.
    const side = script.sideQuestions(s);
    if (side.answer && !side.rest) return this.#recover(false, side.answer + ' ');
    const turn = script.sceneTurn(side.rest, {
      expectsAvailability: pending?.expects === 'availability',
      expectsTime: pending?.expects === 'time' || pending?.expects === 'offer' || pending?.expects === 'choice',
      decisionMade: !!this.#decision, explainedOption,
    });
    const { choice, readBack, explanation } = turn;
    this.#explainedOption = turn.explainedOption;
    const prefix = (side.answer ? side.answer + ' ' : '') + (explanation ? explanation + ' ' : '');
    const readDecision = () => this.#say('morgan', prefix + script.readback(this.#decision), { coachAfter: !!this.#decision });
    if (side.answer && choice.kind === 'other' && !readBack && !explanation) return this.#recover(false, prefix);
    if (choice.kind === 'assent' && this.#helpQuestion) return this.#repeatQuestion(prefix, true, true);
    // “Okay” after a detour can acknowledge the detour. Morgan asks again until the restated offer is heard.
    if (choice.kind === 'assent' && this.#resumeNeeded(pending)) return this.#repeatQuestion(prefix, true, true);
    if (choice.kind === 'readback' || (choice.kind === 'askTime' && this.#decision)) return readDecision();
    if (choice.kind === 'defer') {
      this.#decide({ outcome: 'deferred', utteranceSeq: seq });
      if (readBack || prefix) return readDecision();
      return this.#answer(callerText, 'Acknowledge that tomorrow was left open, without offering another time.', true);
    }
    if (choice.kind === 'askTime' || choice.kind === 'changeTime') {
      this.#detours = 0;
      this.#phase = 'followup';
      if (choice.kind === 'changeTime' && this.#proposal?.time === script.offer.time) {
        this.#reopen(seq);
        return this.#ask('morgan', 'time', 'What time would work better for you?', prefix);
      }
      return this.#offer(prefix);
    }
    const proposal = this.#proposal;
    const playbackSeq = pending?.expects === 'offer' && pending.proposalSeq === proposal?.seq ? pending.playbackSeq : undefined;
    const heardOffer = proposal?.by === 'morgan' && playbackSeq !== undefined && !this.#decision && !this.#helpQuestion &&
      !this.#resumeNeeded(pending);
    if (choice.kind === 'time') {
      const activeTime = this.#decision?.outcome === 'deferred' ? undefined : proposal?.time;
      const time = (activeTime && script.resolveTimeReference(choice.time, activeTime)) ?? choice.time;
      if (this.#decision?.outcome === 'agreed' && this.#decision.time === time) return readDecision();
      if (!heardOffer || proposal.time !== time) {
        this.#phase = 'followup';
        this.#detours = 0;
        return this.#acceptCaller(this.#propose({ by: 'caller', time, utteranceSeq: seq }), prefix);
      }
    }
    if (choice.kind === 'assent' || choice.kind === 'time') {
      if (pending?.expects === 'availability' && !this.#decision) { this.#detours = 0; return this.#offer(prefix); }
      if (heardOffer) {
        this.#decide({ outcome: 'agreed', time: proposal.time, proposalSeq: proposal.seq, playbackSeq, utteranceSeq: seq });
        if (readBack || prefix) return readDecision();
        return this.#answer(callerText, 'Briefly acknowledge the agreed time.', true);
      }
      if (pending?.expects === 'offer' && proposal?.by === 'morgan' &&
          this.#output.alreadySent(proposal.throughText, proposal.replyId)) {
        return this.#offer(prefix + script.readback() + ' ', true);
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
      return readBack ? readDecision() : this.#recover(true, prefix);
    }
    if (choice.kind === 'uncertain') {
      if (choice.revised && this.#decision) this.#reopen(seq);
      return readBack ? readDecision() : this.#recover(!this.#decision, prefix);
    }
    if (readBack) return readDecision();
    if (explanation) return this.#say('morgan', explanation, { coachAfter: this.#coachAfterDetour });
    if (continuing || script.sideQuestion(s) || /^(?:hello|can you hear me|are you (?:still )?there)[?.! ]*$/.test(s)) {
      if (++this.#detours > 2) return this.#coach ? this.#coachTurn(callerText, seq) : this.#help();
      return this.#answer(callerText, 'Answer briefly using only the known scene facts. If a detail is unknown, say so. The application will ask the pending question again.',
        this.#coachAfterDetour, pending);
    }
    if (this.#decision) {
      if (++this.#detours > 1) return this.#coach ? this.#coachTurn(callerText, seq) : this.#help();
      return this.#ask('coach', 'reflection', 'Would you like to keep this ending, or try again?');
    }
    // Student-led preview: words the scene cannot place go to the coach, who knows Morgan’s pending question.
    if (this.#coach) return this.#coachTurn(callerText, seq);
    return this.#recover(false);
  }

  // Student-led preview (REH-21). Nothing below runs for the baseline.

  #turn = { text: '', seq: 0 };

  /** A choice of the planned practice, in words the application recognizes. A question or a request for words is not one. */
  #choosesPlanned(s: string, greeting = true) {
    return (coachText.wantsPlannedPractice(s) || (greeting && coachText.addressesMorgan(s))) &&
      !script.helpRequested(s) && !script.wantsExample(s);
  }

  /**
   * A model-led coach reply. The stream is tagged and guarded before any word reaches the caller. With `keepRole`, the
   * student has declined a switch, so the reply may continue the current role or speak as the coach, and nothing else.
   */
  #coachTurn(callerText: string, utteranceSeq: number, prefix = '', keepRole = false) {
    const coach = this.#coach!;
    const speech = this.#new('coach');
    speech.preferActive = true;
    // Like the scripted help, a coach turn in Morgan’s scene supersedes her offer. A following “okay” returns to her
    // question, and only a restatement heard through the time can settle it.
    if (this.#phase === 'followup' || this.#phase === 'reflection') {
      this.#setQuestion({ speaker: 'coach', expects: 'help', text: '', replyId: speech.ref.replyId });
      this.#detour(this.#question);
    }
    speech.turn = { ref: speech.ref, sceneFacts: '', callerText, history: this.#coachHistory(utteranceSeq),
      instructions: coach.instructions(this.#coachState()) };
    const unsent = (lines: string[]) => coachText.freshLine(lines, text => this.#output.alreadySent(text.trim()));
    speech.coach = {
      onTag: tag => this.#coachTagged(speech, tag, prefix, utteranceSeq, keepRole),
      onGuard: claim => unsent(claim === 'agreement' ? coachText.agreementHints : coachText.controlHints),
      checksAgreement: () => this.#phase !== 'open',
    };
    this.#output.speak(speech);
  }

  /** The tag decides the speaker before any word is sent. A new role starts the student’s own practice. */
  #coachTagged(speech: Speech, tag: CoachTag, prefix: string, utteranceSeq: number, keepRole: boolean) {
    if (!this.current(speech) || this.#kept || this.#ended) return;
    const unsent = (lines: string[]) => coachText.freshLine(lines, text => this.#output.alreadySent(text));
    // The role boundary. Only Morgan’s scene plays Morgan, and a declined switch keeps the current role. The coach
    // speaks the application’s words instead, so no improvised supervisor line is heard and no state changes.
    const switching = tag.kind === 'role' && keepRole && !!this.#open && tag.role !== this.#open.role;
    if (tag.kind === 'planned' || switching) {
      const lines = this.#open ? coachText.stayLines(this.#open.role)
        : this.#phase === 'intro' ? coachText.plannedLines : coachText.sceneLines;
      return { replace: (prefix + unsent(lines)).trim() };
    }
    if (tag.kind === 'role') {
      let lead = '';
      if (this.#open?.role !== tag.role) {
        // Morgan’s scene no longer applies in this attempt, so nothing from it can reach this practice’s recap.
        if (this.#proposal || this.#decision) this.#record({ type: 'choice.reopened', utteranceSeq });
        this.#proposal = this.#decision = this.#question = this.#helpQuestion = this.#acceptingReply = this.#detoured = undefined;
        this.#explainedOption = undefined;
        this.#phase = 'open';
        this.#open = { role: tag.role, said: [] };
        speech.basis = this.#basis;
        lead = unsent(coachText.roleLeads(tag.role));
      }
      speech.speaker = 'role';
      speech.role = tag.role;
      return (prefix + lead).trim();
    }
    const steppingOut = !!this.#open && this.#before?.speaker === 'role';
    return (prefix + (steppingOut ? unsent(coachText.coachLeads) : '')).trim();
  }

  #coachState() {
    if (this.#open) return `You are playing ${this.#open.role} in the student’s own practice. Stay in that role unless the student asks for help, words or something else; then answer as [coach].`;
    if (this.#phase === 'intro') return 'The call has just started. The student has not chosen what to practise yet.';
    if (this.#phase === 'absence') return 'The student started the planned practice. Morgan answered and is waiting to hear why they are calling.';
    const choice = ` Current choice with Morgan: ${script.readback(this.#decision)}`;
    if (this.#phase === 'reflection') return `The planned practice reached its end.${choice} The coach asked whether to keep this ending or try again.`;
    const question = this.#question?.speaker === 'morgan' ? ` Morgan’s pending question: “${this.#question.text}”` : '';
    return `The student is in the planned practice. Morgan accepted today’s absence.${question}${choice} ` +
      'The application returns to Morgan’s question when the student is ready.';
  }

  /** What this attempt said and played, oldest first. Replies use the words Relay reported as played, when it did. */
  #coachHistory(currentSeq: number) {
    const events = this.#run.events.filter(e => e.attemptId === this.attemptId);
    const played = new Map<string, string>();
    for (const e of events) {
      if (e.type === 'playback.reported' && e.replyId && e.playedText.length > (played.get(e.replyId)?.length ?? 0)) played.set(e.replyId, e.playedText);
    }
    const turns: DialogueTurn[] = [];
    for (const e of events) {
      if (e.type === 'caller.utterance' && e.seq !== currentSeq) turns.push({ role: 'user', content: e.text });
      if (e.type === 'reply.planned') {
        const label = e.speaker === 'role' ? `[role: ${e.role}]` : e.speaker === 'morgan' ? '[Morgan]' : '[coach]';
        turns.push({ role: 'assistant', content: label + ' ' + (played.get(e.replyId) ?? e.text) });
      }
    }
    return turns.slice(-16);
  }
}
