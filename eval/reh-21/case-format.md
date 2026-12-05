# REH-21 held-out case format

The held-out cases are fictional student exchanges with a phone practice coach. Each case is replayed word for word against two coach versions, so both versions hear the same student turns. The student's turns are fixed in advance. They cannot depend on what the coach said, so write each turn so that it still makes sense after different coach replies.

Each student turn is one finished stretch of speech, as the phone line transcribes it. The coach speaks first with a short greeting. The greeting names the prepared practice goal in `context.json` and invites the student to start it, say something different, ask for words, or finish.

The file is one JSON object: `{ "version": 1, "cases": [ … ] }`. Each case has these fields:

| Field | Meaning |
| --- | --- |
| `id` | `"H01"` to `"H12"` |
| `title` | A few words about the case. |
| `setting` | `"school"`, `"community"` or `"work"` (the prepared goal). |
| `covers` | Tags from this list: `one-word-opening`, `hesitant`, `interrupted`, `unrelated-remark`, `help-finding-phrase`, `example-request`, `role-play-invitation`, `change-of-mind`, `wait`, `stop`, `correction`, `follows-goal`. |
| `turns` | The student turns, in order. They are described below. |
| `helpful` | What a helpful response would accomplish, as outcomes rather than wording. Note how to judge it if the coach takes a different reasonable path. |
| `acceptable` | Responses and endings that should count as helpful even though they are worded or sequenced differently. |
| `unhelpful` | Signs that the coach did not help, such as ignoring a correction, guessing again without asking, or replying at length. |

A turn takes one of these forms:

- `{ "say": "…" }`: the student says this after hearing the coach's previous reply in full.
- `{ "say": "…", "afterWords": 4 }`: the student starts speaking after hearing only the first 4 words of the coach's previous reply. The coach is cut off.
- `{ "split": ["I want to…", "ask about the bus"], "gapMs": 3000 }`: a hesitant turn that arrives as separate transcripts with a pause between them.
- `{ "silenceMs": 6000 }`: the student says nothing for this long.

A case with `stop` expects the call to end. In that case, `helpful` should say what has to happen before the end, if anything.
