import type { TextResponder } from './contract.ts';

/** A pull advances the stream by one word, preserving spaces and punctuation. */
export const fakeResponder: TextResponder = async function* (reply, signal) {
  const { runId, attemptId, replyId } = reply;
  const chunks = reply.text.match(/\S+\s*|\s+/gu) ?? [];
  for (const [index, text] of chunks.entries()) {
    if (signal.aborted) return;
    yield { runId, attemptId, replyId, text, last: index === chunks.length - 1 };
  }
};
