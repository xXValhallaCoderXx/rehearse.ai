/** Provider-neutral v1. Sequence numbers are local to one anonymous run. */
export type Preferences = {
  pace: 'normal' | 'slow';
  wait: 'normal' | 'extra';
};

/** The application allocates this identity before asking a responder for text. */
export type ReplyRef = { runId: string; attemptId: string; replyId: string };

/**
 * throughText is the planned prefix through the words that convey the fact. In the opt-in student-led preview,
 * a `role` reply speaks a clearly named practice role in Morgan’s voice; the baseline never uses it.
 */
export type PlannedReply = ReplyRef & {
  speaker: 'morgan' | 'coach' | 'role';
  role?: string;
  text: string;
  pace: Preferences['pace'];
  accepts?: { proposalSeq: number; throughText: string };
};

export type TextChunk = ReplyRef & { text: string; last: boolean };
export type TextResponder = (reply: PlannedReply, signal: AbortSignal) => AsyncIterable<TextChunk>;

/** Cumulative provider-observed prefix of one reply, including on interruption. */
export type Playback = {
  status: 'partial' | 'complete' | 'interrupted';
  playedText: string;
  durationMs?: number;
};

export type TimeProposal = { time: string } & (
  | { by: 'morgan'; replyId: string; throughText: string }
  | { by: 'caller'; utteranceSeq: number }
);

export type Decision =
  | { outcome: 'agreed'; time: string; proposalSeq: number; playbackSeq: number; utteranceSeq: number }
  | { outcome: 'deferred'; utteranceSeq: number };

export type TransportEnd =
  | { type: 'socket.closed' }
  | { type: 'call.ended'; endedBy: 'caller' | 'unknown' };

/** A socket close is evidence of transport loss. A confirmed end may still have an unknown initiator. */
export type EndReason =
  | { reason: 'completed' | 'recap_timeout' }
  | { reason: 'stop'; utteranceSeq: number }
  | { reason: 'hangup'; endedBy: 'caller' | 'unknown' }
  | { reason: 'transport_lost' };

export type PendingQuestion = {
  speaker: 'coach' | 'morgan';
  expects: 'start' | 'absence' | 'availability' | 'time' | 'offer' | 'choice' | 'reflection' | 'help';
  text: string;
  replyId: string;
  proposalSeq?: number;
  playbackSeq?: number;
};

export type AttemptEvent =
  | { type: 'session.started'; preferences: Preferences }
  | { type: 'checkpoint.saved'; checkpointId: string; text: string }
  | ({ type: 'question.asked' } & PendingQuestion)
  | { type: 'question.heard'; replyId: string; proposalSeq: number; playbackSeq: number }
  | { type: 'caller.utterance'; text: string }
  | { type: 'caller.fragment'; text: string }
  | ({ type: 'reply.planned' } & Omit<PlannedReply, 'runId' | 'attemptId'>)
  | ({ type: 'time.proposed' } & TimeProposal)
  | ({ type: 'decision.recorded' } & Decision)
  | { type: 'choice.reopened'; utteranceSeq: number }
  | { type: 'preferences.changed'; preferences: Preferences; utteranceSeq: number }
  | { type: 'attempt.replayed'; fromAttemptId: string; checkpointId: string; utteranceSeq: number }
  | { type: 'attempt.kept'; utteranceSeq: number }
  | { type: 'recap.delivery'; keepSeq: number; delivery: 'confirmed' | 'unconfirmed' }
  | ({ type: 'session.ended' } & EndReason);

export type EventData =
  | (AttemptEvent & { attemptId: string })
  | ({ type: 'playback.reported' } & Playback & (
      | { attemptId: string; replyId: string }
      | { attemptId: null; replyId: null }
    ));

export type SessionEvent = { v: 1; runId: string; seq: number } & EventData;

export type SessionCommand =
  | ({ type: 'speech.send'; pace: Preferences['pace'] } & TextChunk)
  | ({ type: 'speech.cancel' } & ReplyRef)
  | ({ type: 'session.close'; runId: string; attemptId: string } & EndReason);


/** The first keep hands this immutable, in-memory evidence to the recap component. */
export type KeptEnding = Readonly<{
  runId: string;
  attemptId: string;
  keepSeq: number;
  proposal: Readonly<TimeProposal & { seq: number }> | null;
  decision: Readonly<Decision & { seq: number }> | null;
  evidence: readonly Readonly<SessionEvent>[];
}>;
export type Recap = (ending: KeptEnding) => string;
