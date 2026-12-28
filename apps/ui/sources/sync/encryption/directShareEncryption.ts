/**
 * Chunk size for Session data-key preparation batches passed to `mapCryptoBatchWithYield`.
 *
 * Measured on this corridor's real primitive (Protocol verify + seal, existing batch helper), not
 * derived from the page bound: one seal costs ~5.7-12 ms on an M5 Max
 * (Node 22) and ~44-60 ms on a Linux arm64 shared host. A single seal therefore already exceeds a
 * frame budget on the fastest host measured, so the smallest chunk is the only one that bounds the
 * slice at all. At the 24-entry page bound the default chunk of 32 never yields and held the thread
 * for 126.21 ms in one uninterrupted slice, while chunk 1 capped the longest slice at 5.89 ms for
 * a ~22% increase in total batch time (126.24 ms -> 154.16 ms) — the right trade for a foreground
 * operation that must stay responsive.
 *
 * This bounds local crypto only. It is deliberately unrelated to
 * `SESSION_DATA_KEY_ENVELOPE_PAGE_MAX_ENTRIES_V1`, which bounds one atomic server commit; the page
 * bound is not an implicit crypto budget.
 */
export const SESSION_DATA_KEY_SEAL_CHUNK_SIZE = 1;
