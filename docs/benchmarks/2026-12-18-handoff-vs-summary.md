# Handoff benchmark, 2026-12-18

One exploratory run. It is **not** evidence of general performance: one session, one model, one evaluator.

## Question

A long coding-agent session ends. What does a fresh agent recover from (A) a Context Anything handoff, (B) the previous tool's own compaction summary, (C) the project files alone?

## Setup

- Source: one private OpenCode session (about 2,300 messages, 9 compactions, about 371,000 characters of conversation text), covering three projects. Project names and content are not published.
- Model: Claude Sonnet 5.5 for the recorder and every exam run, as subagents of Claude Code.
- Every arm got the same project files (Git snapshot at the commit current when the session ended) and the same prompt. Only the context file differed.
- A: `resume --format prompt` output (about 9,000 characters), recorded afterwards by a separate agent that did not see the questions.
- B: the last compaction summary plus the messages after it (about 61,000 characters).
- C: no context file.
- 20 factual questions, three runs per arm. No run read outside its own folder (checked in the logs).

## Results

| Arm | Score / 20 (each of 3 runs) | Peak context, mean | Processed tokens, mean per run |
|---|---|---|---|
| A: handoff | 17.5 | ~112k | ~715k |
| B: tool summary | 18 | ~169k | ~1,235k |
| C: files only | 7 | ~118k | ~755k |

About 52k tokens of each context is fixed harness overhead. "Processed tokens" includes cache reads and writes.

| Per run | A | B | C |
|---|---|---|---|
| Wrong answers | 0 | 1 | 1 |
| Missing (answer existed) | 2 full, 1 half | 1 | 11 |
| Stale item presented as open | 2 | 0 | 0 |
| Unflagged guess | 0 | in 1 of 3 runs | 0 |

## Cost of recording

The recorder processed about 1.85M tokens (peak context about 286k). Including it:

| Transfers | A plus recording | B |
|---|---|---|
| 1 | ~2.57M | ~1.23M |
| 10 | ~9.0M | ~12.3M |

Break-even is at the 4th transfer by raw token count, about the 5th when cache pricing is roughly weighted (input 1, cache write 1.25, cache read 0.1, output 5). The cost of the source tool's own compaction was not available and is not included, which favours B.

## What can and cannot be said

- In this run the handoff carried project knowledge that the files did not contain (17.5 against 7), with accuracy close to the tool summary at about one seventh of the summary's size.
- It did **not** save tokens for a single transfer.
- Transfer to other agents (Codex, Cursor and so on) was not tested.

## Limitations

- One session, one model, three runs with identical scores, so the runs say little about variance between sessions.
- Questions and scoring by one evaluator, written after reading the latest summary, which may favour B.
- Recording happened after the session, by an agent that had to read the whole conversation. Real use may record during the session.

## Follow-up finding

A smaller test on a second project (short session, good hand-written notes already in the repository) showed about 10% less peak context with a handoff and *more* total tokens processed.
