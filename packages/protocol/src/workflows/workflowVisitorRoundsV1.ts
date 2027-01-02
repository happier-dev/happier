import {
    DeploymentVersionSaveInputV1Schema,
    DeploymentVersionStartInputV1Schema,
    deploymentVersionReadingReachedV1,
    deploymentVersionStartAllocationRevisionV1,
    resolveDeploymentVersionTestRuleV1,
    type DeploymentVersionCountedCloseRefusalV1,
    type DeploymentVersionTestScopeV1,
    type DeploymentVersionValueV1,
    type DeploymentVersionCountedResultV1,
    type DeploymentVersionReadableItemV1,
    type DeploymentVersionSaveInputV1,
} from '../deployments/deploymentVersionsV1.js';
import type { VersionComparisonOperandsV1 } from '../deployments/telemetryAnalyticsV1.js';

export type WorkflowVisitorAddressV1 = Readonly<DeploymentVersionTestScopeV1 & {
    kind: 'visitors';
    serverId: string;
    environmentId: string;
    key: string;
    ruleId?: string;
}>;

type TimingInput = Readonly<{ roundDays: number; readingAfterDays: number; endsAtMs: number }>;
type RoundTiming = Readonly<{ newVisitorsUntilMs: number; resultOnMs: number; endsAtMs: number }>;
type TimingRefusal = 'reading_before_enrollment_end' | 'first_round_after_end' | 'end_in_past' | 'invalid_duration';

const DAY_MS = 86_400_000;
type RoundDuration = Readonly<{ enrollmentMs: number; readingDelayMs: number; totalMs: number }>;

export function planWorkflowVisitorDurationV1(input: Omit<TimingInput, 'endsAtMs'> & { durationMs?: number | null }):
    | { ok: true; firstRoundDuration: RoundDuration }
    | { ok: false; reason: TimingRefusal; roundsThatFit: 0 } {
    const enrollmentMs = input.roundDays * DAY_MS;
    const readingDelayMs = input.readingAfterDays * DAY_MS;
    const totalMs = input.durationMs;
    if (totalMs == null || ![enrollmentMs, readingDelayMs, totalMs].every(Number.isSafeInteger) || enrollmentMs <= 0) {
        return { ok: false, reason: 'invalid_duration', roundsThatFit: 0 };
    }
    if (readingDelayMs < 0) return { ok: false, reason: 'reading_before_enrollment_end', roundsThatFit: 0 };
    if (totalMs < enrollmentMs + readingDelayMs) return { ok: false, reason: 'first_round_after_end', roundsThatFit: 0 };
    return { ok: true, firstRoundDuration: { enrollmentMs, readingDelayMs, totalMs } };
}

export function planWorkflowVisitorTimingV1(input: TimingInput, nowMs: number):
    | ({ ok: true; roundsThatFit: number } & RoundTiming)
    | { ok: false; reason: TimingRefusal; roundsThatFit: 0 } {
    const { endsAtMs } = input;
    if (![endsAtMs, nowMs].every(Number.isSafeInteger)) return { ok: false, reason: 'invalid_duration', roundsThatFit: 0 };
    if (endsAtMs <= nowMs) return { ok: false, reason: 'end_in_past', roundsThatFit: 0 };
    const duration = planWorkflowVisitorDurationV1({ ...input, durationMs: endsAtMs - nowMs });
    if (!duration.ok) return duration;
    const { enrollmentMs, readingDelayMs } = duration.firstRoundDuration;
    const newVisitorsUntilMs = nowMs + enrollmentMs;
    const resultOnMs = newVisitorsUntilMs + readingDelayMs;
    return { ok: true, roundsThatFit: Math.floor((endsAtMs - nowMs) / (enrollmentMs + readingDelayMs)), newVisitorsUntilMs, resultOnMs, endsAtMs };
}

function deploymentVersionAddress({ serverId, environmentId, key }: WorkflowVisitorAddressV1) {
    return { serverId, environmentId, key };
}

type ReleasedBranch = Readonly<{ id: string; branch: string }>;

export function prepareWorkflowVisitorVersionSaveV1(
    address: WorkflowVisitorAddressV1,
    listed: DeploymentVersionReadableItemV1,
    released: readonly ReleasedBranch[],
): { ok: true; input: DeploymentVersionSaveInputV1; ruleId: string; baselineVersionId: string }
    | { ok: false; reason: 'no_environment' | 'no_rule' | 'version_id_in_use' | 'invalid_parameters' } {
    const { serving } = listed;
    if (!serving || listed.environmentId !== address.environmentId || listed.key !== address.key) {
        return { ok: false, reason: 'no_environment' };
    }
    const rule = resolveDeploymentVersionTestRuleV1(serving, address.ruleId);
    if (!rule) return { ok: false, reason: 'no_rule' };
    const seen = new Set(serving.versions.map(version => version.id));
    const versions = [...serving.versions];
    for (const { id, branch } of released) {
        if (seen.has(id)) return { ok: false, reason: 'version_id_in_use' };
        seen.add(id);
        versions.push({ id, value: { kind: 'branch', name: branch } });
    }
    if (released.length === 0) return { ok: false, reason: 'invalid_parameters' };
    const { originalVersionId, rules, allowedOrigins } = serving;
    const save = DeploymentVersionSaveInputV1Schema.safeParse({
        ...deploymentVersionAddress(address),
        expectedRevision: listed.revision,
        serving: { originalVersionId, rules, allowedOrigins, versions },
    });
    return save.success ? { ok: true, input: save.data, ...rule } : { ok: false, reason: 'invalid_parameters' };
}

export function prepareWorkflowVisitorStartV1(input: Readonly<{
    address: WorkflowVisitorAddressV1;
    saved: { environmentId: string; key: string; revision: number };
    timing: RoundTiming | { firstRoundDuration: RoundDuration };
    winner: 'person' | 'results';
    ruleId: string;
    baselineVersionId: string;
    versions: readonly string[];
    shares: readonly number[];
    comparison: Omit<VersionComparisonOperandsV1, 'versions'>;
}>) {
    const { address, saved, timing, winner, ruleId, baselineVersionId, versions, shares, comparison } = input;
    if (saved.environmentId !== address.environmentId || saved.key !== address.key || shares.length !== versions.length + 1) {
        return { ok: false, reason: 'invalid_parameters' } as const;
    }
    const scope = deploymentVersionAddress(address);
    const allocation = [baselineVersionId, ...versions].map((versionId, index) => ({ versionId, percent: shares[index]! }));
    const dates = 'firstRoundDuration' in timing
        ? { firstRoundDuration: timing.firstRoundDuration, newVisitorsUntilMs: null, resultOnMs: null }
        : { newVisitorsUntilMs: timing.newVisitorsUntilMs, resultOnMs: timing.resultOnMs, endsAtMs: timing.endsAtMs };
    const { participation, groupIds, visitors } = address;
    const start = DeploymentVersionStartInputV1Schema.safeParse({
        ...scope,
        expectedRevision: saved.revision,
        ruleId,
        ...dates,
        shares: allocation,
        ...(participation === undefined ? {} : { participation }),
        ...(groupIds === undefined ? {} : { groupIds }),
        ...(visitors === undefined ? {} : { visitors }),
        counted: {
            kind: 'hosted', decision: winner === 'person' ? 'manual' : 'automatic',
            comparison: { ...comparison, versions: allocation.map(({ versionId, percent }) =>
                ({ version: versionId, share: Math.round(percent * 100), needed: null })) },
        },
    });
    if (!start.success) return { ok: false, reason: 'invalid_parameters' } as const;
    return {
        ok: true,
        start: start.data,
        stop: { ...scope, expectedRevision: saved.revision,
            allocationRevision: deploymentVersionStartAllocationRevisionV1(saved.revision) },
    } as const;
}

export type WorkflowVisitorSplitV1 = Pick<WorkflowVisitorAddressV1, 'serverId' | 'environmentId' | 'key'> & Readonly<{
    testId: string;
    round: number;
    allocationRevision: number;
}>;

export type WorkflowVisitorIdeaV1 = Readonly<{
    versionId: string;
    /** What its maker calls it. The version ID is an address. */
    name?: string;
    picture?: Readonly<{ uri: string }>;
    fate?: 'shown' | 'lost' | 'broken';
}>;

function matchingTest(split: WorkflowVisitorSplitV1, row: DeploymentVersionReadableItemV1) {
    if (row.environmentId !== split.environmentId || row.key !== split.key) return;
    const test = row.serving?.test;
    if (test?.id === split.testId && test.round === split.round && test.allocationRevision === split.allocationRevision) return test;
}

export type WorkflowVisitorLiveRoundViewV1 = Readonly<{
    stage: 'visitors' | 'reading';
    split: WorkflowVisitorSplitV1;
    round: number;
    /** What the new ones stand against. */
    bestVersionId?: string;
    /** The new ones by place. */
    shown: readonly string[];
    /** The best so far, then each new one. */
    shares: readonly number[];
    versions: readonly { id: string; name: string; value: DeploymentVersionValueV1; picture?: { uri: string } }[];
    enrollmentStartsAtMs: number;
    newVisitorsUntilMs: number;
    resultOnMs: number;
    endsAtMs: number;
    ideas: readonly WorkflowVisitorIdeaV1[];
    readingRefusal?: DeploymentVersionCountedCloseRefusalV1;
}>;

export function projectWorkflowVisitorRoundV1(
    split: WorkflowVisitorSplitV1,
    row: DeploymentVersionReadableItemV1,
    ideas: readonly WorkflowVisitorIdeaV1[],
    nowMs: number,
): WorkflowVisitorLiveRoundViewV1 | null {
    const test = matchingTest(split, row);
    if (!test || test.newVisitorsUntilMs === null || test.resultOnMs === null || test.endsAtMs === undefined) return null;
    const { startedAtMs, newVisitorsUntilMs, resultOnMs, endsAtMs } = test;
    const stage = deploymentVersionReadingReachedV1(test, nowMs) ? 'reading' : 'visitors';
    const shares = test.shares.filter(share => share.percent > 0);
    const [bestVersionId, ...shown] = shares.map(share => share.versionId);
    const participating = new Set(shares.map(share => share.versionId));
    const versions = (row.serving?.versions ?? []).filter(version => participating.has(version.id)).map(version => {
        const { name, picture } = ideas.find(idea => idea.versionId === version.id) ?? {};
        return { ...version, name: name ?? (version.value.kind === 'branch' ? version.value.name : version.id),
            ...(picture ? { picture } : {}) };
    });
    return {
        stage, split, round: split.round, shown, shares: shares.map(share => share.percent), versions,
        ...(bestVersionId === undefined ? {} : { bestVersionId }),
        enrollmentStartsAtMs: startedAtMs, newVisitorsUntilMs, resultOnMs, endsAtMs,
        ideas: ideas.map(idea => participating.has(idea.versionId) ? { ...idea, fate: 'shown' } : idea),
        ...(stage === 'reading' && row.countedCloseRefusal ? { readingRefusal: row.countedCloseRefusal } : {}),
    };
}

type RoundReading = { stage: 'reading' } & (
    | { state: 'pending' }
    | { state: 'refused'; readingRefusal: DeploymentVersionCountedCloseRefusalV1 }
    | { state: 'unavailable' | 'superseded' }
    | { state: 'settled'; reading: DeploymentVersionCountedResultV1; revision?: number }
);

export function readWorkflowVisitorRoundV1(split: WorkflowVisitorSplitV1, row: DeploymentVersionReadableItemV1): RoundReading {
    const stage = 'reading';
    if (row.environmentId !== split.environmentId || row.key !== split.key) return { stage, state: 'unavailable' };
    const current = matchingTest(split, row);
    const reading = row.countedResults?.find(({ result }) => result.testId === split.testId
        && result.round === split.round && result.allocationRevision === split.allocationRevision);
    if (reading) return { stage, state: 'settled', reading, ...(current ? { revision: row.revision } : {}) };
    if (!current) return { stage, state: 'superseded' };
    if (row.countedCloseRefusal) return { stage, state: 'refused', readingRefusal: row.countedCloseRefusal };
    if (row.countedClosePending) return { stage, state: 'pending' };
    return { stage, state: 'unavailable' };
}

type VisitorTryOutcome = 'kept' | 'worse' | 'broke' | 'too_close' | 'too_few' | 'better_not_best';

function readVisitorTryOutcome(
    result: DeploymentVersionCountedResultV1['result'],
    versionId: string,
    keptVersionId: string | null,
    goal: DeploymentVersionCountedResultV1['result']['goals'][number] | undefined,
): VisitorTryOutcome | undefined {
    if (versionId === keptVersionId) return 'kept';
    if (result.limits.some(limit => limit.contrasts.some(contrast =>
        contrast.version === versionId && contrast.judgment === 'worse'))) return 'broke';
    if (result.case === 'too-close') {
        const range = goal?.contrasts.find(contrast => contrast.version === versionId)?.range;
        return range && (goal?.direction === 'higher' ? range.upper < 0 : range.lower > 0) ? 'worse' : 'too_close';
    }
    if (result.case === 'too-few') return 'too_few';
    if (result.keepVersion !== null && result.keepVersion !== versionId) {
        return result.qualifyingVersions.includes(versionId) ? 'better_not_best' : 'worse';
    }
}

export function projectWorkflowVisitorTriesV1(
    split: WorkflowVisitorSplitV1,
    row: DeploymentVersionReadableItemV1,
    baselineVersionId: string,
    comparison: { limits: readonly { measure: { id: string }; name: string }[] },
) {
    const round = readWorkflowVisitorRoundV1(split, row);
    if (round.state !== 'settled') return [];
    const { result, choice } = round.reading;
    const goal = result.goals.find(measure => measure.purpose === 'main');
    const baseValue = goal?.versions.find(estimate => estimate.version === baselineVersionId)?.value;
    const baseAssigned = result.versions.find(counts => counts.version === baselineVersionId)?.assigned;
    const current = matchingTest(split, row);
    const keptVersionId = choice.kind === 'keep' ? choice.versionId : current?.keptVersionId ?? null;

    const limitNames = new Map(comparison.limits.map(({ measure, name }) => [measure.id, name]));

    return result.versions.filter(counts => counts.version !== baselineVersionId).map(({ version: versionId, assigned }) => {
        const estimate = goal?.versions.find(candidate => candidate.version === versionId);
        const outcome = readVisitorTryOutcome(result, versionId, keptVersionId, goal);
        const limits = result.limits.flatMap(limit => {
            const contrast = limit.contrasts.find(entry => entry.version === versionId);
            const name = limitNames.get(limit.id);
            if (!contrast || name === undefined) return [];
            const n = limit.versions.find(estimate => estimate.version === versionId)?.n;
            return [{ id: limit.id, name, judgment: contrast.judgment, ...(n === undefined ? {} : { n }) }];
        });
        return {
            round: split.round, versionId, split, assigned, confirmed: null, limits,
            ...(estimate?.value != null ? { value: estimate.value } : {}),
            ...(baseValue != null ? { baseValue } : {}),
            ...(baseAssigned === undefined ? {} : { baseAssigned }),
            ...(estimate ? { range: estimate.range ? [estimate.range.lower, estimate.range.upper] as const : null } : {}),
            ...(outcome === undefined ? {} : { outcome }),
        };
    });
}

export function prepareWorkflowVisitorQuestionV1(input: Readonly<{
    askWinner: boolean;
    nextRound: 'ask' | 'continue';
    favouredVersionId?: string;
    nextVersionIds: readonly string[];
    nextResultOnMs?: number;
    answerUntilMs: number;
}>) {
    const { askWinner, nextRound, favouredVersionId, nextVersionIds, nextResultOnMs, answerUntilMs } = input;
    const askNext = nextRound === 'ask' && nextVersionIds.length > 0 && nextResultOnMs !== undefined
        && nextResultOnMs <= answerUntilMs;
    if (!askWinner && !askNext) return null;
    const asks: ('winner' | 'next_round')[] = [];
    if (askWinner) asks.push('winner');
    if (askNext) asks.push('next_round');
    const choices = askWinner && askNext ? [
        { id: 'go_back', label: 'Leave it out' },
        { id: 'keep', label: 'Only keep it' },
        { id: 'keep_and_show', label: 'Keep it and show the next ones' },
    ] as const : askWinner ? [
        { id: 'go_back', label: 'Go back' },
        { id: 'keep', label: 'Keep' },
    ] as const : [
        { id: 'not_now', label: 'Not now' },
        { id: 'show', label: 'Show them' },
    ] as const;
    return {
        asks, choices, answerUntilMs,
        ...(askWinner && favouredVersionId !== undefined ? { favouredVersionId } : {}),
        ...(askNext ? { nextVersionIds, nextResultOnMs } : { nextVersionIds: [] }),
    };
}
