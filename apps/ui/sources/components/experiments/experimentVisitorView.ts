import type { DeploymentVersionValueV1 } from '@happier-dev/protocol';
import type { ReactNode } from 'react';

import type { ExperimentVisitorRecord, ExperimentVisitorRecordRound } from '@/sync/domains/workflows/experimentVisitorRecord';

/** A version as visitors see it: its picture, or the value itself where there is none. */
export type ExperimentVisitorVersion = Readonly<{ id: string; name: string; value: DeploymentVersionValueV1; /** Made by the experiment: what the code calls it is an ID. */ codeIsId?: boolean; picture: Readonly<{ uri: string }> | null }>;

/** The part of a hundred visitors a version gets, what they did, and once the round was read how many came. */
export type ExperimentVisitorShown = ExperimentVisitorVersion & Readonly<{ percent?: number; reading?: Readonly<{ value: string; visitors?: number }> }>;

export type ExperimentVisitorRound = Readonly<{
    order: number;
    /** What the new ones stand against; it is one of the versions that were shown. Null when the Run doesn’t say it. */
    best: ExperimentVisitorShown | null;
    /** The new ones, however many a round shows. */
    shown: readonly ExperimentVisitorShown[];
    /** The round waits for a yes: this many are ready, and nobody has seen one. */
    ready?: number;
    /** How many were made and how many worked before anybody saw one. */
    made?: number;
    working?: number;
    /** Every idea of the round: the ones shown, the ones that lost against another, the ones that didn’t work, and without a fate the ones nobody has judged. */
    ideas?: readonly (Pick<ExperimentVisitorVersion, 'id' | 'value' | 'codeIsId' | 'picture'> & Readonly<{ name?: string; fate?: 'shown' | 'lost' | 'broken' }>)[];
    dropped?: readonly string[];
}>;

export type ExperimentVisitorAnswer = 'leave_out' | 'keep' | 'keep_and_show' | 'not_now' | 'show';

/** What a round with visitors is at. Each state is one the Run or the Environment says; none is worked out here. */
export type ExperimentVisitorNow =
    | Readonly<{ kind: 'making' | 'checking' | 'comparing' | 'publishing'; round: number; /** From the second round on: when whoever has a version loses it at the latest. */ keptUntilMs?: number }>
    | Readonly<{ kind: 'waiting'; startedAtMs: number; newVisitorsUntilMs: number; resultOnMs: number }>
    /** `problem` once the day has passed and the result couldn't be read. */
    | Readonly<{ kind: 'reading'; problem?: string }>
    | Readonly<{
        kind: 'question';
        asks: NonNullable<ExperimentVisitorRecord['question']>['asks'];
        /** The version the numbers favour, when the winner is asked about. */
        favoured: (ExperimentVisitorVersion & Readonly<{ /** What its visitors did, in one sentence. */ numbers?: string }>) | null;
        /** Asked about the winner where the numbers favour none: every version of the round, the one from before first, as equals. */
        choices?: readonly ExperimentVisitorShown[];
        /** Which of the choices is the one from before; it is named so, as on the path. */
        beforeId?: string;
        readingCase?: ExperimentVisitorRecordRound['readingCase'];
        /** The round was read and none of its versions was better. */
        nothingBetter?: boolean;
        /** Ready for the next round; empty after the last one. */
        next: readonly ExperimentVisitorVersion[];
        nextPercent: number | null;
        nextResultOnMs: number | null;
        answerUntilMs: number;
    }>
    | Readonly<{ kind: 'too_late' }>
    | Readonly<{ kind: 'back'; state: 'asked' | 'confirmed' | 'not_needed' | 'superseded' | 'unconfirmed'; place?: string; again?: boolean; code?: string }>
    | Readonly<{ kind: 'kept'; by: 'person' | 'results'; name: string; line: string; state: 'asked' | 'confirmed' | 'refused'; problem?: string; code?: 'in_code' | 'out' }>;

/** What an experiment with visitors adds to every other one. */
export type ExperimentVisitors = Readonly<{
    /** Null when the Run doesn’t say what happens now. */
    now: ExperimentVisitorNow | null;
    /** The site’s Environment, as its own page is addressed; missing where the Run doesn’t say all of it or nobody can name it. */
    site?: Readonly<{ serverId: string; projectSourceId: string; environmentId: string }>;
    failedBuild?: Omit<NonNullable<ExperimentVisitorRecord['failedBuild']>, 'baselineVersionId'> & Readonly<{ online?: Readonly<{ name?: string }> }>;
    /** By try: the version whose picture stands on its step. */
    pictures: Readonly<Record<string, ExperimentVisitorVersion>>;
    rounds: readonly (ExperimentVisitorRound & Readonly<{ tryIds: readonly string[] }>)[];
}>;

/** Whether everybody can get the old version back after an experiment kept another one, as the site serves it now. */
export type ExperimentGoBack = Readonly<{ state: 'offered' | 'going' | 'gone'; /** The site, as its own page names it. */ place?: string; onPress?: () => void; /** What came of a press that didn’t go through at once. */ note?: ReactNode }>;
