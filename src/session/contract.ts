/** Provider-neutral v1. Sequence numbers are local to one anonymous run. */
export type Preferences = {
  pace: 'normal' | 'slow';
  wait: 'normal' | 'extra';
};

/** The application allocates this identity before asking a responder for text. */
export type ReplyRef = { runId: string; attemptId: string; replyId: string };

/** throughText is the planned prefix through the words that convey the fact. */
export type PlannedReply = ReplyRef & {
  speaker: 'morgan' | 'coach';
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
  | { reason: 'completed' }
  | { reason: 'stop'; utteranceSeq: number }
  | { reason: 'hangup'; endedBy: 'caller' | 'unknown' }
  | { reason: 'transport_lost' };

type AttemptEvent =
  | { type: 'session.started'; preferences: Preferences }
  | { type: 'checkpoint.saved'; checkpointId: string; text: string }
  | { type: 'caller.utterance'; text: string }
  | ({ type: 'reply.planned' } & Omit<PlannedReply, 'runId' | 'attemptId'>)
  | ({ type: 'time.proposed' } & TimeProposal)
  | ({ type: 'decision.recorded' } & Decision)
  | { type: 'preferences.changed'; preferences: Preferences; utteranceSeq: number }
  | { type: 'attempt.replayed'; fromAttemptId: string; checkpointId: string; utteranceSeq: number }
  | { type: 'attempt.kept'; utteranceSeq: number }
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
