import type { DeploymentVersionValueV1 } from '@happier-dev/protocol';
import type { VersionComparisonResultV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';

/**
 * What a Run records about visitors, by the names agreed for the screens. Everything the Run doesn't say stays out:
 * a screen shows nothing for it. Shares, counts and dates come from the site's own test, addressed by `split`.
 */
export type ExperimentVisitorSplit = Readonly<{ serverId: string; environmentId: string; key: string; testId: string; round: number; allocationRevision: string | number }>;

export type ExperimentVisitorRecordVersion = Readonly<{ id: string; name: string; value: DeploymentVersionValueV1; picture?: Readonly<{ uri: string }>; change?: string }>;

/** The words come from the site's verdict, never from the numbers on screen. */
export type ExperimentVisitorOutcome = 'kept' | 'tie' | 'worse' | 'broke' | 'left_out' | 'unmeasured' | 'too_close' | 'too_few' | 'better_not_best';

export type ExperimentVisitorRecordResult = Readonly<{
    versionId: string;
    /** Missing while nobody has decided, and where the site gave no verdict. */
    outcome?: ExperimentVisitorOutcome;
    value?: number;
    baseValue?: number;
    assigned?: number;
    baseAssigned?: number;
    /** Between which numbers the true one lies. The page says what follows from it in words, never the numbers. */
    range?: readonly [number, number] | null;
    /** What must not get worse. Without a name there is nothing to say about it. */
    limits?: readonly Readonly<{ id: string; name?: string; judgment: 'within' | 'worse' | 'uncertain'; n?: number }>[];
}>;

export type ExperimentVisitorRecordRound = Readonly<{
    round: number;
    split?: ExperimentVisitorSplit;
    /** What the new ones stand against, and the new ones by place. */
    bestVersionId?: string;
    shown?: readonly string[];
    /** By place: the best so far, then each new one. */
    shares?: readonly number[];
    made?: number;
    dropped?: readonly Readonly<{ name: string; reason: string }>[];
    /** `fate` stays out until something was found out about it. */
    ideas?: readonly Readonly<{ versionId: string; name?: string; picture?: Readonly<{ uri: string }>; fate?: 'shown' | 'lost' | 'broken' }>[];
    enrollmentStartsAtMs?: number;
    newVisitorsUntilMs?: number;
    resultOnMs?: number;
    results?: readonly ExperimentVisitorRecordResult[];
    readingCase?: VersionComparisonResultV1['case'];
    favouredVersionId?: string;
}>;

/** What the site counts, in its own terms; what is good enough only where the Run judges by it. */
export type ExperimentVisitorGoal = Readonly<{ unit: string; share: boolean; comparator: string; target?: string }>;

export type ExperimentVisitorRecord = Readonly<{
    goal?: ExperimentVisitorGoal;
    endsAtMs?: number;
    /** The site, as its own page names it. */
    place?: string;
    /** The site's Environment where the Home can't read that name itself. */
    unnamedPlaceId?: string;
    versions: readonly ExperimentVisitorRecordVersion[];
    rounds: readonly ExperimentVisitorRecordRound[];
    stage?: 'making' | 'checking' | 'comparing' | 'publishing' | 'visitors' | 'reading';
    /** Why the numbers of a finished round can't be read, by the site's own code. */
    readingProblem?: string;
    /** The Project the site belongs to: its versions are changed there. */
    projectSourceId?: string;
    startRefusal?: 'fallback_unverified';
    failedBuild?: Readonly<{ serverId: string; projectSourceId: string; environmentId: string; deploymentId: string; baselineVersionId?: string }>;
    question?: Readonly<{
        asks: readonly ('winner' | 'next_round')[];
        /** Missing when the numbers favour none. */
        favouredVersionId?: string;
        nextVersionIds: readonly string[];
        nextResultOnMs?: number;
        answerUntilMs: number;
        /** The day passed without an answer. */
        expired?: boolean;
    }>;
    keep?: Readonly<{ by: 'person' | 'results'; versionId: string; state: 'asked' | 'confirmed' | 'refused'; problem?: string }>;
    restore?: Readonly<{ state: 'asked' | 'confirmed' | 'not_needed' | 'superseded' | 'unconfirmed'; again?: boolean; /** The site, as its own page names it. */ place?: string; /** What Stop got back from the site instead of a confirmation. */ code?: string }>;
}>;
