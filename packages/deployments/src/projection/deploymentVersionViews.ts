import type { DeploymentVersionServingV1 } from '@happier-dev/protocol';
import type { DeploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import type { DeploymentVersionCountedCloseRefusalV1, DeploymentVersionCountedResultV1, DeploymentVersionDraftV1, DeploymentVersionPageEventV1, DeploymentVersionReadableItemV1, DeploymentVersionUnreadableItemV1, DeploymentVersionVisitorSelectionV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { VersionComparisonInputV1 } from '@happier-dev/plugin-sdk/database';

/** What the Insights pages of tests and flags read. Filled by the version store from the Home's row and its private half. */

export type DeploymentVersionValueView =
    | Readonly<{ kind: 'branch'; name: string }>
    | Readonly<{ kind: 'text'; text: string }>
    | Readonly<{ kind: 'number'; number: number }>
    | Readonly<{ kind: 'page'; address: string }>;

export type DeploymentVersionChoiceView = Readonly<{
    id: string;
    /** The first one is what visitors get without any rule. */
    original: boolean;
    /** Null when nobody named it; the page then shows its value or its letter, never a made-up name. */
    name: string | null;
    sentence: string | null;
    value: DeploymentVersionValueView;
    /** Its name in the code is only its ID, so it says nothing to anybody. */
    codeIsId?: boolean;
    /** A real picture of this version, when there is one. */
    picture: Readonly<{ uri: string; width: number; height: number }> | null;
}>;

export type DeploymentVersionAudienceView = Readonly<{
    /** Everybody who may open this Project. */
    us: boolean;
    people: readonly Readonly<{ id: string; name: string | null }>[];
    groups: readonly Readonly<{ id: string; name: string }>[];
    visitors?: readonly DeploymentVersionVisitorSelectionV1[];
    restricted?: Readonly<NonNullable<NonNullable<DeploymentVersionReadableItemV1['audience']>['restricted']>>;
    /** Of 100 visitors, those who get the changed version. */
    share: number;
}>;

type DeploymentTestMeasureTitles = Readonly<Record<string, Readonly<{
    title: string;
    kind: VersionComparisonInputV1['goal']['kind'];
}>>>;

export type DeploymentVersionSettledTestReadingV1 = Readonly<{
    state: 'settled';
    comparison: DeploymentVersionCountedResultV1['result'];
    operands?: VersionComparisonInputV1;
    choice: DeploymentVersionCountedResultV1['choice'];
    interruptedPeriod?: DeploymentVersionCountedResultV1['interruptedPeriod'];
    measures: DeploymentTestMeasureTitles;
}>;

export type DeploymentVersionTestReadingV1 = DeploymentVersionSettledTestReadingV1
    | Readonly<{ state: 'live'; comparison: VersionComparisonInputV1; measures: DeploymentTestMeasureTitles }>;

export type DeploymentVersionTestView = Readonly<{
    id: string;
    state: 'draft' | 'planned' | 'running' | 'lastVisitors' | 'decide' | 'stopped' | 'kept';
    startedAtMs: number | null;
    newVisitorsUntilMs: number | null;
    enrollmentPaused?: true;
    resultOnMs: number | null;
    /** The whole experiment ends here: until then whoever has a version keeps it between two rounds. */
    endsAtMs?: number;
    endedAtMs: number | null;
    keptVersionId: string | null;
    reading?: DeploymentVersionTestReadingV1;
    countedClosePending?: true;
    countedCloseRefusal?: DeploymentVersionCountedCloseRefusalV1;
    countedCloseUnavailable?: true;
    participation?: number;
    groupIds?: readonly string[];
    visitors?: DeploymentVersionVisitorSelectionV1;
    groups?: DeploymentVersionAudienceView['groups'];
    /** Adds up to 100. */
    shares: readonly Readonly<{ versionId: string; percent: number }>[];
}>;

type DeploymentVersionPrivateFields = Pick<DeploymentVersionDraftV1, 'links' | 'pageAddress' | 'pageEditor' | 'testReading'> & {
    pageEvents?: readonly DeploymentVersionPageEventV1[];
};

/** One change in one Environment. */
export type DeploymentVersionView = Readonly<DeploymentVersionPrivateFields & {
    key: string;
    environmentId: string;
    environmentName: string;
    production: boolean;
    revision: number;
    /** Every rule is off; everybody gets the original, beside whoever a running test decides for. */
    off: boolean;
    choices: readonly DeploymentVersionChoiceView[];
    /** The exact rules and values visitors get at this revision. */
    serving: DeploymentVersionServingV1;
    /** Those whose rule is on. */
    audience: DeploymentVersionAudienceView;
    supportsSteps?: true;
    /** The Home can look after a step and let it go on by itself. */
    supportsStepGuards?: true;
    steps?: DeploymentVersionReadableItemV1['steps'];
    /** Those whose rule is off while its version stays saved; null when there is none. */
    offFor: DeploymentVersionAudienceView | null;
    test: DeploymentVersionTestView | null;
    privateContentFailure?: DeploymentArtifactReadFailureV1;
    changedAtMs: number;
    changedByName: string | null;
    /** The one version everybody gets here; null while it depends on who asks. */
    oneVersionId: string | null;
    countedRounds?: readonly DeploymentVersionSettledTestReadingV1[];
    mainGoal?: VersionComparisonInputV1['goal'];
    /** When what visitors get was last published; private words and keeping on purpose don't count. */
    publishedAtMs: number | null;
    /** Somebody said that it stays in the code. */
    keptOnPurpose: boolean;
    /** The kinds of app that ask for it; empty while none is known. */
    askedBy: Readonly<NonNullable<DeploymentVersionReadableItemV1['askedBy']>>;
    /** The day an app last asked for the revision served now; null when none was seen. */
    lastAskedOnDay: string | null;
    /** Today's answer to who may deploy to this Environment. */
    mayChange: boolean;
}>;

/** An Environment whose tests and flags this person may not read, because they may not deploy there. */
export type DeploymentClosedEnvironmentView = Readonly<{
    environmentId: string;
    environmentName: string;
    production: boolean;
    /** People who may deploy there and can be asked. */
    askNames: readonly string[];
    askable?: DeploymentVersionUnreadableItemV1['askable'];
}>;

/** Words somebody saved for a change that visitors don't get yet. */
export type DeploymentVersionDraftView = Readonly<DeploymentVersionPrivateFields & {
    key: string;
    environmentId: string;
    environmentName: string;
    production: boolean;
    revision: number;
    changedAtMs: number;
    title: string | null;
    sentence: string | null;
    choices: readonly Readonly<{ id: string; name: string; sentence: string | null }>[];
}>;

/** One change across the Environments of its app. */
export type DeploymentChangeView = Readonly<{
    key: string;
    projectSourceId: string;
    title: string | null;
    sentence: string | null;
    environments: readonly DeploymentVersionView[];
}>;

export type DeploymentVersionReadRowV1 = Readonly<{
    title: string | null;
    sentence: string | null;
    environment: DeploymentVersionView;
}>;

export type DeploymentVersionChangesPageV1 = Readonly<{
    items: readonly DeploymentChangeView[];
    /** Changes with private words only, one for each Environment. */
    drafts: readonly DeploymentVersionDraftView[];
    closedEnvironmentIds: readonly string[];
    askableVersionsByEnvironment?: Readonly<Record<string, NonNullable<DeploymentVersionUnreadableItemV1['askable']>>>;
    coverage?: 'complete' | 'partial';
}>;

export function projectDeploymentVersionChangesV1(projectSourceId: string, rows: readonly DeploymentVersionReadRowV1[]): readonly DeploymentChangeView[] {
    const changes = new Map<string, {
        key: string;
        projectSourceId: string;
        title: string | null;
        sentence: string | null;
        environments: DeploymentVersionView[];
    }>();
    for (const { title, sentence, environment } of rows) {
        const { key } = environment;
        const change = changes.get(key);
        if (!change) {
            changes.set(key, { key, projectSourceId, title, sentence, environments: [environment] });
            continue;
        }
        change.title ??= title;
        change.sentence ??= sentence;
        change.environments.push(environment);
    }
    return [...changes.values()];
}
