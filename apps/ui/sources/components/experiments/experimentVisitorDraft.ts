const DAY_MS = 86_400_000;

export type ExperimentVisitorWinner = 'person' | 'results';
export type ExperimentVisitorNext = 'ask' | 'continue';

/** What the window agrees on when the answer comes from visitors. The dates of later rounds aren't known yet, so a round is a length. */
export type ExperimentVisitorDraft = Readonly<{
    winner: ExperimentVisitorWinner;
    next: ExperimentVisitorNext;
    maxRounds: string;
    /** How long new visitors come in, and how long the last ones have after that. */
    roundDays: number;
    laterDays: number;
    /** The end of the whole experiment. */
    endsAtMs: number;
    durationMs?: number;
    /** By place: the best so far, then each new one. */
    shares: readonly number[];
}>;

/** Whole weeks to begin with: a Sunday isn't a Tuesday. */
export const EXPERIMENT_ROUND_DAYS = [7, 14, 21, 28] as const;
export const EXPERIMENT_LATER_DAYS = [0, 3, 7, 14] as const;
const END_AFTER_ROUNDS = [1, 2, 4, 6, 8, 12] as const;

export type ExperimentVisitorProblem = 'rounds_missing' | 'end_too_early';

export function initialExperimentVisitorDraft(nowMs: number): ExperimentVisitorDraft {
    const durationMs = 8 * 7 * DAY_MS;
    return { winner: 'person', next: 'ask', maxRounds: '8', roundDays: 7, laterDays: 0, endsAtMs: nowMs + durationMs, durationMs, shares: [50, 25, 25] };
}

const roundMs = (draft: Pick<ExperimentVisitorDraft, 'roundDays' | 'laterDays'>) => (draft.roundDays + draft.laterDays) * DAY_MS;

export const firstExperimentResultMs = (draft: Pick<ExperimentVisitorDraft, 'roundDays' | 'laterDays'>, nowMs: number): number => nowMs + roundMs(draft);

/** How many rounds are over by the end. */
export function countExperimentRounds(draft: Pick<ExperimentVisitorDraft, 'roundDays' | 'laterDays' | 'endsAtMs'>, nowMs: number): number {
    return Math.max(0, Math.floor((draft.endsAtMs - nowMs) / roundMs(draft)));
}

/** Days that fit whole rounds, and the one that was chosen before. */
export function listExperimentEnds(draft: Pick<ExperimentVisitorDraft, 'roundDays' | 'laterDays' | 'endsAtMs'>, nowMs: number): readonly number[] {
    const ends = END_AFTER_ROUNDS.map((count) => nowMs + count * roundMs(draft));
    return ends.includes(draft.endsAtMs) ? ends : [...ends, draft.endsAtMs].sort((left, right) => left - right);
}

export function readExperimentVisitorProblem(draft: ExperimentVisitorDraft, nowMs: number): ExperimentVisitorProblem | null {
    if (!/^[1-9]\d*$/.test(draft.maxRounds.trim())) return 'rounds_missing';
    return countExperimentRounds(draft, nowMs) < 1 ? 'end_too_early' : null;
}
