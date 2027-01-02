import { hasCurrentWorkflowStepRunInTx, type VerifiedWorkflowStepRun } from '@/app/workflows/workflowRunHeldByMachine';
import { readProjectSourceContentReferencesInTx } from '@/app/projects/sources/projectSourceContentReferences';
import { createHash, randomUUID } from 'node:crypto';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { DEPLOYMENT_VERSION_ALLOCATION_CHANGED_REASON_V1, DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1, DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1, DEPLOYMENT_VERSION_STEP_UNAVAILABLE_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { canAffectFlagVersionComparison, type FlagVersionComparisonInput, type FlagVersionComparisonResult } from '@happier-dev/plugins-telemetry/analytics';
import { isDeepStrictEqual } from 'node:util';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, encodePlainArtifactStoredContent,
    decideDeploymentVersionV1, deploymentVersionRuleGroupIdsV1, type DeploymentVersionRuleV1, deploymentVersionOriginalRuleV1, deploymentVersionTargetsExistV1, DeploymentVersionServingV1Schema,
    DeploymentVersionTestScopeV1Schema, sameStrictJsonValue,
    type DeploymentVersionAudienceFactsV1, type DeploymentVersionExplanationInputV1Schema,
    type DeploymentVersionAnswerInputV1, type DeploymentVersionAnswerV1, type DeploymentVersionListResultV1Schema, type DeploymentVersionServingV1,
    type DeploymentVersionKeepInputV1Schema, type DeploymentVersionListInputV1Schema, type DeploymentVersionSaveInputV1Schema,
    type DeploymentVersionPauseInputV1Schema, type DeploymentVersionSetAudienceInputV1Schema, type DeploymentVersionMoveStepInputV1Schema, type DeploymentVersionStartInputV1Schema, type DeploymentVersionStopInputV1Schema, type DeploymentVersionTurnOffInputV1Schema,
} from '@happier-dev/protocol';
import type { DeploymentVisitorVersionCandidateV1, DeploymentVisitorVersionEvidenceV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { bindDeploymentVersionComparisonV1, deploymentVersionCountedMeasureIdV1, isDeploymentVersionCountedMeasureUnitV1,
    deploymentVersionStartAllocationRevisionV1, DeploymentVersionCountedResultsV1Schema, resolveDeploymentVersionContinuedShareV1, resolveDeploymentVersionTestFallbackV1, resolveDeploymentVersionTestRuleV1,
    deploymentVersionEnrollmentClosedV1, deploymentVersionOuterEndIsValidV1, deploymentVersionOuterEndReachedV1, deploymentVersionReadingReachedV1,
    DeploymentVersionHostedCountedPlanV1Schema as hostedCountedPlan,
    type DeploymentVersionCountedResultV1, type DeploymentVersionReadableItemV1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { AnalyticsBoundVersionComparisonV1Schema, type AnalyticsEventV1, type VersionComparisonInputV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readProjectSourceCustodyInTx, resolveProjectSourceAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { prepareDeploymentVersionNoticesInTx, refreshDeploymentVersionMorningInTx, writeVersionNoticeInTx } from './deploymentVersionNoticePreferences';
import { isServerFeatureEnabledForHome } from '@/app/features/catalog/serverFeatureGate';
import { prismaRuntime } from '@/storage/prisma';
import { cancelHostedDeploymentVersionCloseInTx, hasHostedVersionComparisonFilter, readHostedVersionClosesInTx,
    retargetHostedDeploymentVersionCloseInTx, scheduleHostedDeploymentVersionCloseInTx, scheduleHostedDeploymentVersionStepInTx,
    type HostedDeploymentVersionStepAddress, type HostedDeploymentVersionCloseAddress } from '@/app/automations/deploymentVersionCloseOccurrence';
import { admitHostedAnalyticsActivationInTx } from './hostedAnalyticsAdmission';
import { createHostedAnalyticsService, type HostedVersionComparisonReader } from './hostedAnalyticsService';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { deploymentEnvironmentPrincipalSelect } from './deploymentEnvironmentDeployers';
import {
    DEPLOYMENT_VERSION_STEP_WAIT_MS_V1, DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1, type DeploymentVersionWriteResultV1Schema, DeploymentVersionHistoryKindV1Schema, DeploymentVersionAudienceViewV1Schema, projectDeploymentVersionAudiencesV1, projectDeploymentVersionAudienceGroupsV1,
    DeploymentVersionStoredStepsV1Schema, DeploymentVersionStepHistoryKindV1Schema, DeploymentVersionAskerV1Schema,
    DeploymentVersionStepGuardReadingV1Schema, type DeploymentVersionStepGuardReadingV1,
    type DeploymentVersionAskerV1, type DeploymentVersionDecisionAudienceV1, type DeploymentVersionHistoryKindV1,
    type DeploymentVersionHistoryInputV1Schema, type DeploymentVersionStepHistoryKindV1, type DeploymentVersionStoredStepsV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { activeDeploymentVersionTest, copyDeploymentVersionAudienceGroupsInTx, deploymentVersionObservationReset, stopDeploymentVersionTest, turnOffDeploymentVersionServing } from './deploymentVersionLifecycle';
import { armDeploymentVersionStep, changeDeploymentVersionSteps, deploymentVersionStepRules, projectDeploymentVersionSteps,
    readActiveDeploymentVersionStepComparison, readDeploymentVersionStepJudgment, retainsDeploymentVersionSteps } from './deploymentVersionSteps';
import { publishDeploymentChangesInTx } from './deploymentPublication';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { createArtifactTx } from '@/app/artifacts/artifactWriteService';
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { readAskableDeploymentVersionsInTx, writeDeploymentVersionAnswersInTx } from './deploymentVersionAsks';
import { storageSql } from '@/storage/storageSql';
import { afterTx, inTx, type Tx } from '@/storage/inTx';
import { canDeployDeploymentEnvironment, deploymentFailure, resolveDeploymentEnvironmentAdmissionInTx,
    type DeploymentAuthentication, type DeploymentFailure, type DeploymentSourceAdmission } from './deploymentAdmission';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx, lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { DeploymentWriteEffect, prepareDeploymentPagePublication, storeDeploymentPageFiles } from './deploymentPagePublication';
import { deploymentAnalyticsOriginBindingKey, isPublicDeploymentBuiltInUrl, readDeploymentDomainAnalyticsOrigins, type readDeploymentVersionPublications } from './deploymentReadService';
import { acquireArtifactPublicationLocksInTx } from '@/app/artifacts/artifactAccessService';
import { admitDeploymentStoredContentInTx, admitDeploymentStoredContentsInTx, readPlainDeploymentContentsInTx } from './deploymentStoredContent';

import { setHostedDeploymentVersionMorningInTx } from '@/app/automations/deploymentVersionCloseOccurrence';

export type DeploymentVersionChange =
    | { kind: 'save'; input: z.infer<typeof DeploymentVersionSaveInputV1Schema> }
    | { kind: 'start'; input: z.infer<typeof DeploymentVersionStartInputV1Schema> }
    | { kind: 'pause'; input: z.infer<typeof DeploymentVersionPauseInputV1Schema> }
    | { kind: 'stop'; input: z.infer<typeof DeploymentVersionStopInputV1Schema> }
    | { kind: 'turnOff'; input: z.infer<typeof DeploymentVersionTurnOffInputV1Schema> }
    | { kind: 'keep'; input: z.infer<typeof DeploymentVersionKeepInputV1Schema> }
    | { kind: 'setAudience'; input: z.infer<typeof DeploymentVersionSetAudienceInputV1Schema> }
    | { kind: 'moveStep'; input: z.infer<typeof DeploymentVersionMoveStepInputV1Schema> };

type HostedCountedPlan = z.infer<typeof hostedCountedPlan>;
type VersionTest = NonNullable<DeploymentVersionServingV1['test']>;

// These bit assignments are persisted. The protocol enum supplies the read order.
const deploymentVersionAskerBits = { website: 1, phone: 2, server: 4 } satisfies Record<DeploymentVersionAskerV1, number>;

function startOperandsDigest(input: z.infer<typeof DeploymentVersionStartInputV1Schema>): string {
    // Another press can stage the same private draft in a fresh Artifact.
    const { content: _content, counted, ...operands } = input;
    const { content: _countedContent, ...plan } = counted ?? { content: undefined };
    const start = counted ? { ...operands, counted: plan } : operands;
    return createHash('sha256').update(createCanonicalJsonSigningInput(JSON.parse(JSON.stringify(start)))).digest('hex');
}

function projectDeploymentVersionTest(test: VersionTest) {
    const { startOperandsDigest: _startOperandsDigest, ...published } = test;
    return published;
}

function splitIdentity(test: VersionTest) {
    return { testId: test.id, round: test.round, allocationRevision: test.allocationRevision,
        ...(test.endsAtMs !== undefined && test.resultOnMs !== null
            ? { endsAtMs: test.endsAtMs, readingAt: new Date(test.resultOnMs).toISOString() }
            : {}) };
}

type VersionContent = { contentArtifactId: string; contentHeaderVersion: number; contentBodyVersion: number };
type PreparedVersionContent = { content: VersionContent; publicationAccountIds?: readonly string[] };

async function admitOriginsInTx(tx: Tx, actor: string, owner: DeploymentSourceAdmission['owner'],
    input: z.infer<typeof DeploymentVersionSaveInputV1Schema>, retainedOrigins: readonly string[]) {
    const originUnverified = () => ({ ...deploymentFailure('deployment_access_denied'),
        errorCode: 'deployment_access_denied' as const,
        details: { reason: DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } });
    const requested = new Set(input.serving?.allowedOrigins);
    const supplied = new Map(input.originDomains?.map(binding => [binding.origin, binding]));
    const retained = new Set(retainedOrigins);
    const added = [...requested].filter(origin => !retained.has(origin));
    if (supplied.size !== (input.originDomains?.length ?? 0) ||
        [...supplied.keys()].some(origin => !requested.has(origin)) || added.some(origin => !supplied.has(origin))) {
        return originUnverified();
    }
    if (added.length === 0) return null;
    const { origins, encryptedDomains, encryptedDeployments } = await readDeploymentDomainAnalyticsOrigins(tx, [input.environmentId], 'id');
    const opaque = [];
    const usedOpaqueBindings = new Set<string>();
    for (const origin of added) {
        const binding = supplied.get(origin);
        if (!binding) return originUnverified();
        const key = 'deploymentId' in binding ? deploymentAnalyticsOriginBindingKey('deployment', binding.deploymentId)
            : deploymentAnalyticsOriginBindingKey('domain', binding.domainId);
        if (origins.get(key)?.has(origin)) continue;
        const builtIn = 'deploymentId' in binding;
        const reference = builtIn ? encryptedDeployments.get(key) : encryptedDomains.get(key)?.[0];
        if (!reference || usedOpaqueBindings.has(key) || !origin.startsWith('https://')
            || (builtIn && !isPublicDeploymentBuiltInUrl(new URL(origin)))) return originUnverified();
        usedOpaqueBindings.add(key);
        opaque.push({ reference, expectedStoredKind: builtIn ? DEPLOYMENT_RECEIPT_ARTIFACT_STORED_KIND_V1
            : DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, access: 'read' as const });
    }
    if (!opaque.length) return null;
    const failures = await admitDeploymentStoredContentsInTx(tx, actor, owner, opaque);
    return failures.find(Boolean) ?? null;
}

async function prepareContentInTx(tx: Tx, actor: string, admission: DeploymentSourceAdmission,
    input: z.infer<typeof DeploymentVersionSaveInputV1Schema>): Promise<PreparedVersionContent | DeploymentFailure | undefined> {
    if (input.content) {
        const content = {
            contentArtifactId: input.content.artifactId, contentHeaderVersion: input.content.headerVersion,
            contentBodyVersion: input.content.bodyVersion,
        };
        const publicationAccountIds = await resolveProjectSourceAudienceInTx(tx, [admission.source]);
        await acquireArtifactPublicationLocksInTx(tx, content.contentArtifactId, [actor, ...publicationAccountIds]);
        const stagedOwner = { kind: 'account', accountId: actor } as const;
        const invalid = await admitDeploymentStoredContentInTx(tx, actor, stagedOwner, content, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1);
        if (invalid) return invalid;
        const references = await readProjectSourceContentReferencesInTx(tx, { artifactIds: [content.contentArtifactId],
            storedKind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1 });
        if (references.some(ref => ref.environmentId !== input.environmentId)) return deploymentFailure('deployment_content_unavailable');
        return { content, publicationAccountIds };
    }
    if (!input.draft) return undefined;
    const account = await tx.account.findUnique({ where: { id: actor }, select: { encryptionMode: true } });
    if (account?.encryptionMode !== 'plain') return deploymentFailure('deployment_content_unavailable');
    const publicationAccountIds = await resolveProjectSourceAudienceInTx(tx, [admission.source]);
    const artifact = await createArtifactTx(tx, {
        actorUserId: actor, artifactId: randomUUID(), kind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
        additionalPublicationAccountIds: publicationAccountIds,
        header: Buffer.from(encodePlainArtifactStoredContent({
            kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId: input.environmentId, title: input.draft.title,
        }), 'base64'),
        body: Buffer.from(encodePlainArtifactStoredContent({ body: JSON.stringify(input.draft) }), 'base64'),
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
    });
    if (!artifact.ok) return deploymentFailure('deployment_content_unavailable');
    return {
        content: { contentArtifactId: artifact.artifact.id, contentHeaderVersion: artifact.artifact.headerVersion,
            contentBodyVersion: artifact.artifact.bodyVersion },
        publicationAccountIds,
    };
}

function changeOrdinaryServing(
    current: DeploymentVersionServingV1 | null, publication: Omit<DeploymentVersionServingV1, 'test'>,
    restore?: { ruleId: string; nowMs: number },
) {
    const test = current?.test ?? null;
    const rulesWithKept = new Map(current?.rules.filter(rule => rule.kept && !rule.off).map(rule => [rule.id, rule.versionId] as const));
    const rules = publication.rules.map(({ kept: _submitted, ...rule }) => !rule.off && rulesWithKept.get(rule.id) === rule.versionId
        ? { ...rule, kept: true as const } : rule);
    const running = activeDeploymentVersionTest(test);
    const otherRules = (rules: DeploymentVersionServingV1['rules']) => rules.filter(rule => rule.id !== restore?.ruleId);
    const restoresAlone = restore && current && sameStrictJsonValue(otherRules(current.rules), otherRules(rules));
    if (running && current) {
        const protectedVersions = new Set([current.originalVersionId, ...running.shares.map(share => share.versionId)]);
        const testedRule = current.rules.find(rule => rule.id === running.ruleId);
        if (testedRule && !testedRule.off) protectedVersions.add(testedRule.versionId);
        const proposedValues = new Map(publication.versions.map(version => [version.id, version.value]));
        if (current.originalVersionId !== publication.originalVersionId ||
            (!restoresAlone && !sameStrictJsonValue(current.rules, rules)) ||
            current.versions.some(({ id, value }) => protectedVersions.has(id) && !sameStrictJsonValue(value, proposedValues.get(id)))) {
            return { ...deploymentFailure('deployment_conflict'), errorCode: 'deployment_conflict' as const,
                details: { reason: DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } };
        }
    }
    const { originalVersionId } = publication;
    const proposed: DeploymentVersionServingV1 = {
        ...publication,
        // The first publication needs a rule that Start can select while everyone still sees the original.
        rules: current === null && rules.length === 0
            ? [deploymentVersionOriginalRuleV1(originalVersionId)]
            : rules,
        test,
    };
    if (restore && restoresAlone && (running?.ruleId === restore.ruleId || running?.continuedShareRuleId === restore.ruleId)) {
        const restored = stopDeploymentVersionTest(proposed, restore.nowMs);
        // A return to an absent rule ends the test and removes its serving reference.
        return deploymentVersionTargetsExistV1(restored) ? restored : { ...restored, test: null };
    }
    if (deploymentVersionTargetsExistV1(proposed)) return proposed;
    if (test && !running && deploymentVersionTargetsExistV1({ ...proposed, test: null })) return { ...proposed, test: null };
    return deploymentFailure('deployment_invalid');
}

function sameGroupIds(a: readonly string[], b: readonly string[] | undefined): boolean {
    return b !== undefined && a.every(id => b.includes(id)) && b.every(id => a.includes(id));
}

function applyChange(change: Exclude<DeploymentVersionChange, { kind: 'save' | 'setAudience' | 'moveStep' }>,
    serving: DeploymentVersionServingV1, nowMs: number, lastRound: number,
    running: VersionTest | undefined, reweights: boolean, scheduledStart: number | undefined): DeploymentVersionServingV1 | null {
    const { test } = serving;
    switch (change.kind) {
        case 'start': {
            const { shares, firstRoundDuration } = change.input;
            const { participation, groupIds, visitors } = running ?? change.input;
            if (firstRoundDuration && running) return null;
            const dates = firstRoundDuration ? {
                newVisitorsUntilMs: nowMs + firstRoundDuration.enrollmentMs,
                resultOnMs: nowMs + (firstRoundDuration.enrollmentMs + firstRoundDuration.readingDelayMs),
                endsAtMs: nowMs + firstRoundDuration.totalMs,
            } : change.input;
            const { newVisitorsUntilMs, resultOnMs } = dates;
            const endsAtMs = dates.endsAtMs ?? running?.endsAtMs;
            if (firstRoundDuration) {
                if (!Number.isSafeInteger(endsAtMs)) return null;
            } else if (!deploymentVersionOuterEndIsValidV1(resultOnMs, endsAtMs)
                || (newVisitorsUntilMs !== null && newVisitorsUntilMs <= nowMs)
                || (resultOnMs !== null && resultOnMs <= nowMs)
                || (newVisitorsUntilMs !== null && resultOnMs !== null && resultOnMs < newVisitorsUntilMs)) return null;
            if (running && (!reweights || (change.input.ruleId !== undefined && change.input.ruleId !== running.ruleId))) return null;
            if (running && deploymentVersionEnrollmentClosedV1(running, nowMs)) return null;
            const ruleId = resolveDeploymentVersionTestRuleV1(serving, running?.ruleId ?? change.input.ruleId)?.ruleId;
            if (!ruleId) return null;
            const continuedShare = resolveDeploymentVersionContinuedShareV1(serving, ruleId, shares);
            const fallbackVersionId = resolveDeploymentVersionTestFallbackV1(serving, ruleId);
            return { ...serving, test: {
                id: test?.id ?? randomUUID(), round: lastRound + 1,
                allocationRevision: deploymentVersionStartAllocationRevisionV1(change.input.expectedRevision), ruleId, shares, startedAtMs: scheduledStart ?? nowMs,
                newVisitorsUntilMs, resultOnMs, state: 'running', endedAtMs: null, keptVersionId: null,
                ...(endsAtMs === undefined ? {} : { endsAtMs }),
                ...(participation === undefined ? {} : { participation }),
                ...(groupIds === undefined ? {} : { groupIds }),
                ...(visitors === undefined ? {} : { visitors }),
                ...(continuedShare ? { continuedShareRuleId: continuedShare.id } : {}),
                ...(fallbackVersionId === serving.originalVersionId ? {} : { fallbackVersionId }),
                startOperandsDigest: startOperandsDigest(change.input),
                ...(running ? { reweightedFromAllocationRevision: running.reweightedFromAllocationRevision ?? running.allocationRevision } : {}),
            } };
        }
        case 'pause': {
            if (test?.state !== 'running' || (test.endsAtMs !== undefined && deploymentVersionReadingReachedV1(test, nowMs))) return null;
            const { enrollmentPaused: _previousPause, ...resumed } = test;
            return { ...serving, test: {
                ...resumed,
                ...(change.input.enrollmentPaused ? { enrollmentPaused: true } : {}),
            } };
        }
        case 'stop': {
            const active = activeDeploymentVersionTest(test);
            if (!active) return null;
            return nowMs < active.startedAtMs || active.participation !== undefined || active.groupIds !== undefined || active.visitors !== undefined
                || active.fallbackVersionId !== undefined || active.continuedShareRuleId !== undefined
                ? stopDeploymentVersionTest(serving, nowMs)
                : turnOffDeploymentVersionServing(serving, nowMs, 'tested');
        }
        case 'turnOff':
            return turnOffDeploymentVersionServing(serving, nowMs, 'tested');
        case 'keep':
            return keepDeploymentVersion(serving, change.input.versionId, nowMs);
    }
}

function keepDeploymentVersion(serving: DeploymentVersionServingV1, versionId: string, nowMs: number): DeploymentVersionServingV1 | null {
    const test = serving.test;
    if ((test?.state !== 'running' && test?.state !== 'finished') || !test.shares.some(share => share.versionId === versionId)) return null;
    const { enrollmentPaused: _previousPause, continuedShareRuleId, ...settled } = test;
    const kept = { versionId, off: false, kept: true as const };
    const { groupIds, visitors } = test;
    const scope: NonNullable<DeploymentVersionRuleV1['within']>['scopes'][number] | undefined = groupIds ? { groupIds } : visitors ? { visitors } : undefined;
    const tested = serving.rules.find(rule => rule.id === test.ruleId);
    if (!tested) return null;
    const continued = serving.rules.find(rule => rule.id === continuedShareRuleId);
    let keptRuleId = tested.id;
    let rules = serving.rules;
    if (!scope) {
        rules = rules.map(rule => rule === tested || rule === continued ? { ...rule, ...kept } : rule);
    } else {
        const alreadyWithin = !continued && ((tested.kind === 'group' && groupIds && sameGroupIds(groupIds, tested.groupIds))
            || (tested.kind === 'visitors' && visitors && sameStrictJsonValue(visitors, tested.visitors))
            || tested.within?.scopes.some(previous => 'groupIds' in scope && 'groupIds' in previous
                ? sameGroupIds(scope.groupIds, previous.groupIds) : sameStrictJsonValue(previous, scope)));
        if (alreadyWithin) {
            rules = rules.map(rule => rule === tested ? { ...rule, ...kept } : rule);
        } else {
            const source = continued ?? tested;
            const id = randomUUID();
            const scopes = [...(source.within?.scopes ?? []), scope];
            const base = { ...kept, id };
            // A continued share and its everyone rule form one testing lane ahead of other everyone rules.
            // Named rules still win ahead of that lane; outside the scope the old share keeps its own bucket.
            const restricted: DeploymentVersionRuleV1 = continued
                ? { ...base, kind: 'share', percent: 100, within: { scopes } }
                : tested.kind === 'share'
                    ? { ...tested, ...base, within: { scopes, shareBucketId: tested.within?.shareBucketId ?? tested.id } }
                    : { ...tested, ...base, within: { scopes } };
            const ordinaryEveryone = tested.kind === 'everyone' && !tested.within && rules.length === 1;
            const winner: DeploymentVersionRuleV1 = ordinaryEveryone
                ? 'groupIds' in scope ? { ...base, kind: 'group', groupIds: scope.groupIds }
                    : { ...base, kind: 'visitors', visitors: scope.visitors }
                : restricted;
            rules = rules.flatMap(rule => rule === source ? [winner, rule] : [rule]);
            keptRuleId = id;
        }
    }
    return { ...serving, rules, test: { ...settled, ruleId: keptRuleId, state: 'kept', endedAtMs: nowMs, keptVersionId: versionId } };
}

type CountedRoundReading = Awaited<ReturnType<HostedVersionComparisonReader>>;
type CountedRoundReader = (...args: Parameters<HostedVersionComparisonReader>) => Promise<CountedRoundReading>;

// Standalone transactions acquire Analytics only if they reach an evidence read.
const readStandaloneCountedRound: CountedRoundReader = (...args) =>
    createHostedAnalyticsService(process.env).readAdmittedVersionComparison(...args);

function settledCountedReading(reading: DeploymentVersionCountedResultV1, goal: HostedCountedPlan['comparison']['goal'],
    operands: HostedCountedPlan['comparison'] | undefined): DeploymentVersionCountedResultV1 {
    // Filter operands stay in the private draft after the active plan has been released.
    return {
        ...reading,
        ...(goal.step?.propertyFilter ? {} : { mainGoal: goal }),
        ...(operands && !hasHostedVersionComparisonFilter(operands) ? { operands } : {}),
    };
}

function partialRoundComparison(prior: HostedCountedPlan['comparison'], nowMs: number): HostedCountedPlan['comparison'] {
    const cutoff = Math.min(nowMs, prior.evidenceEndsAt);
    return { ...prior, state: 'stopped', evidenceEndsAt: cutoff, enrollmentEndsAt: Math.min(prior.enrollmentEndsAt, cutoff) };
}

function stoppedCountedReading(comparison: HostedCountedPlan['comparison'], result: DeploymentVersionCountedResultV1['result']) {
    // At enrollment start the result has zero counts and no valid query window to reopen.
    const operands = AnalyticsBoundVersionComparisonV1Schema.safeParse(comparison);
    return settledCountedReading({ choice: { kind: 'record' }, result }, comparison.goal, operands.success ? operands.data : undefined);
}

async function recordStoppedCountedRound(versionId: string, projectSourceId: string, environmentId: string,
    comparison: HostedCountedPlan['comparison'], nowMs: number, signal: AbortSignal, readComparison: CountedRoundReader): Promise<void> {
    const reading = await readComparison(
        projectSourceId, environmentId, comparison, nowMs, signal);
    if (reading.kind !== 'finished') return;
    const settled = stoppedCountedReading(comparison, reading.result);
    await inTx(async tx => {
        await lockDeploymentEnvironmentInTx(tx, environmentId);
        const row = await tx.deploymentVersion.findFirst({
            where: { id: versionId, environmentId, environment: { deletedAt: null } },
            select: { id: true, revision: true, countedResults: true, environment: { select: { revision: true } } },
        });
        if (!row) return;
        const history = row.countedResults === null ? [] : DeploymentVersionCountedResultsV1Schema.parse(row.countedResults);
        if (history.some(({ result }) => result.testId === comparison.testId
            && result.round === comparison.round && result.allocationRevision === comparison.allocationRevision)) return;
        // Older readings may finish after a later allocation has already recorded its result.
        const countedResults = [...history, settled].sort((a, b) => a.result.allocationRevision - b.result.allocationRevision);
        const updated = await updateDeploymentVersionInTx(tx, row, { countedResults });
        if (!updated) throw new DeploymentVersionConflictError();
        const publication = await readProjectSourceCustodyInTx(tx, projectSourceId);
        if (publication) await publishDeploymentChangesInTx(tx, publication, environmentId, row.environment.revision);
    }, { isolationLevel: deploymentWriteIsolationLevel() });
}

type DeploymentVersionChangeRefusal = DeploymentFailure
    | Readonly<{ ok: false; error: 'credential_scope_denied'; authorizationRefusal: 'effect_family' }>;
type DeploymentVersionChangeResult = z.infer<typeof DeploymentVersionWriteResultV1Schema> | DeploymentVersionChangeRefusal;

class DeploymentPublicationStartRefused extends Error {
    constructor(readonly result: DeploymentVersionChangeRefusal) {
        super(result.error);
    }
}

export async function changeDeploymentVersion(actor: string, authentication: DeploymentAuthentication, change: DeploymentVersionChange,
    signal = new AbortController().signal, workflowOrigin?: VerifiedWorkflowStepRun,
    readComparison?: CountedRoundReader): Promise<DeploymentVersionChangeResult> {
    const pageFiles = new DeploymentWriteEffect<void>();
    const roundReading = new DeploymentWriteEffect<CountedRoundReading>();
    const nowMs = Date.now();
    try {
        return await pageFiles.run(() => inTx(async tx => {
            const apply = (next: DeploymentVersionChange, deferPageFiles?: (write: () => void) => void) =>
                changeDeploymentVersionInTx(tx, actor, authentication, next, nowMs, pageFiles, roundReading, signal, deferPageFiles, workflowOrigin, readComparison);
            if (change.kind !== 'start' || !change.input.publication) return apply(change);

            const { environmentId, key, serverId, expectedRevision, publication, counted } = change.input;
            if (expectedRevision !== (publication.expectedRevision ?? 0) + 1) return deploymentFailure('deployment_invalid');

            // Past both steps, Start alone knows whether this request was accepted before or somebody else changed it.
            const reached = await tx.deploymentVersion.findUnique({ where: { environmentId_key: { environmentId, key } }, select: { revision: true } });
            if (reached && reached.revision > expectedRevision) return apply(change);

            let writeFiles: (() => void) | undefined;
            const saved = await apply({ kind: 'save', input: {
                environmentId, key, serverId, ...publication, content: counted?.content ?? change.input.content,
            } }, write => { writeFiles = write; });
            if ('error' in saved) throw new DeploymentPublicationStartRefused(saved);

            const started = await apply(change);
            if ('error' in started) throw new DeploymentPublicationStartRefused(started);
            // Do not hand work to the external file store until both transitions have accepted.
            writeFiles?.();
            return started;
        }, { isolationLevel: deploymentWriteIsolationLevel() }));
    } catch (error) {
        if (error instanceof DeploymentPublicationStartRefused) return error.result;
        throw error;
    }
}

export async function changeDeploymentVersionInTx(tx: Tx, actor: string, authentication: DeploymentAuthentication,
    change: DeploymentVersionChange, nowMs = Date.now(), fileEffect = new DeploymentWriteEffect<void>(),
    roundReading = new DeploymentWriteEffect<CountedRoundReading>(), signal = new AbortController().signal,
    deferPageFiles?: (write: () => void) => void, workflowOrigin?: VerifiedWorkflowStepRun,
    readComparison?: CountedRoundReader): Promise<DeploymentVersionChangeResult> {
    return await writeDeploymentVersionChangeInTx(tx, actor, authentication, change, nowMs, fileEffect, roundReading,
        signal, deferPageFiles, workflowOrigin, undefined, readComparison);
}

/** Withdraw an admitted allocation without waiting for optional Analytics or notice delivery. */
export async function withdrawWorkflowDeploymentAllocationInTx(tx: Tx, actor: string, authentication: DeploymentAuthentication,
    input: Extract<DeploymentVersionChange, { kind: 'stop' }>['input'],
    afterWithdrawal: (publish: (parent: Tx) => Promise<void>) => void): Promise<DeploymentVersionChangeResult> {
    return await writeDeploymentVersionChangeInTx(tx, actor, authentication, { kind: 'stop', input }, Date.now(),
        new DeploymentWriteEffect(), new DeploymentWriteEffect(), new AbortController().signal, undefined, undefined, afterWithdrawal);
}

const latestStepTransition = {
    where: { kind: { in: [...DeploymentVersionStepHistoryKindV1Schema.options, 'turnedOff'] } },
    orderBy: { revision: 'desc' }, take: 1, select: { revision: true, kind: true, createdAt: true },
} satisfies Prisma.DeploymentVersion$historyArgs;

function isStepRestore(kind: string | undefined) {
    return kind === 'stepRestored' || kind === 'stepGuardRestored';
}

async function writeDeploymentVersionChangeInTx(tx: Tx, actor: string, authentication: DeploymentAuthentication,
    change: DeploymentVersionChange, nowMs: number, fileEffect: DeploymentWriteEffect<void>,
    roundReading: DeploymentWriteEffect<CountedRoundReading>, signal: AbortSignal,
    deferPageFiles?: (write: () => void) => void, workflowOrigin?: VerifiedWorkflowStepRun,
    afterWithdrawal?: (publish: (parent: Tx) => Promise<void>) => void,
    readComparison = readStandaloneCountedRound): Promise<DeploymentVersionChangeResult> {
    const { serverId, environmentId, key, expectedRevision } = change.input;
    const publishesPage = change.kind === 'save' && change.input.serving?.versions.some(version => version.value.kind === 'page');
    if (publishesPage) {
        await lockDeploymentEnvironmentInTx(tx, environmentId);
    }
    const loaded = await loadDeploymentEnvironmentInTx(tx, actor, serverId, environmentId, authentication);
    // Keep unavailable Environment details undisclosed to a caller without Source access.
    if (!loaded.ok || loaded.row.deletedAt || !canDeployDeploymentEnvironment(loaded.admission, loaded.row)) return deploymentFailure('deployment_access_denied');
    if (!publishesPage) await lockDeploymentEnvironmentInTx(tx, environmentId);
    if (workflowOrigin && (change.kind === 'start' || change.kind === 'keep' || change.kind === 'moveStep')
        && !await hasCurrentWorkflowStepRunInTx(tx, workflowOrigin, true)) {
        return { ok: false, error: 'credential_scope_denied', authorizationRefusal: 'effect_family' } as const;
    }
    const where = { environmentId, key };
    const previous = await tx.deploymentVersion.findUnique({ where: { environmentId_key: where }, select: { id: true, revision: true, serving: true, countedPlan: true, countedResults: true, steps: true } });
    const retained = DeploymentVersionServingV1Schema.safeParse(previous?.serving);
    const current = retained.success ? retained.data : undefined;
    const previousTest = current?.test;
    const stopAllocation = change.kind === 'stop' ? change.input.allocationRevision : undefined;
    if (stopAllocation !== undefined) {
        if (previousTest?.allocationRevision !== stopAllocation) {
            return { ...deploymentFailure('deployment_conflict'), errorCode: 'deployment_conflict' as const,
                details: { reason: DEPLOYMENT_VERSION_ALLOCATION_CHANGED_REASON_V1 } };
        }
        if (previous && previousTest.state === 'stopped') {
            return { environmentId, key, revision: previous.revision };
        }
    } else if ((previous?.revision ?? null) !== expectedRevision) {
        if (change.kind === 'start' && (previousTest?.state === 'running' || previousTest?.state === 'finished')
            && previousTest.allocationRevision === deploymentVersionStartAllocationRevisionV1(change.input.expectedRevision)
            && previousTest.startOperandsDigest === startOperandsDigest(change.input)) {
            return { environmentId, key, revision: previousTest.allocationRevision, ...splitIdentity(previousTest) };
        }
        return deploymentFailure('deployment_conflict');
    }

    const copyFrom = change.kind === 'setAudience' ? change.input.copyFromEnvironmentId : undefined;
    const copiedGroupIds = copyFrom && change.kind === 'setAudience'
        ? [...new Set(change.input.rules.flatMap(deploymentVersionRuleGroupIdsV1))] : [];
    if (copyFrom && copyFrom !== environmentId && copiedGroupIds.length) {
        const source = await loadDeploymentEnvironmentInTx(tx, actor, serverId, copyFrom, authentication);
        if (!source.ok || source.row.deletedAt || source.row.projectSourceId !== loaded.row.projectSourceId
            || !canDeployDeploymentEnvironment(source.admission, source.row)) return deploymentFailure('deployment_access_denied');
    }

    const activePlan = previous?.countedPlan == null ? null : hostedCountedPlan.safeParse(previous.countedPlan);
    if (activePlan && !activePlan.success) return deploymentFailure('deployment_content_unavailable');
    const active = activePlan?.data;
    const pastReading = previousTest?.endsAtMs !== undefined && deploymentVersionReadingReachedV1(previousTest, nowMs);
    const running = previousTest?.state === 'running' && !pastReading ? previousTest : undefined;
    const pendingReading = change.kind === 'start' && previousTest?.state === 'running' && pastReading ? active : undefined;
    let scheduledStart: number | undefined;
    if (change.kind === 'start') {
        const { ruleId, participation, groupIds, visitors, startsAtMs, newVisitorsUntilMs, resultOnMs } = change.input;
        if (startsAtMs !== undefined && (startsAtMs < nowMs || (running && startsAtMs !== running.startedAtMs))) {
            return deploymentFailure('deployment_invalid');
        }
        scheduledStart = running && running.startedAtMs > nowMs ? running.startedAtMs : startsAtMs;
        if (scheduledStart !== undefined && ((newVisitorsUntilMs !== null && scheduledStart > newVisitorsUntilMs)
            || (resultOnMs !== null && scheduledStart > resultOnMs))) return deploymentFailure('deployment_invalid');
        if (running) {
            if ((ruleId !== undefined && ruleId !== running.ruleId)
                || (participation !== undefined && participation !== running.participation)
                || (groupIds !== undefined && !sameGroupIds(groupIds, running.groupIds))
                || (visitors !== undefined && !sameStrictJsonValue(visitors, running.visitors))) return deploymentFailure('deployment_invalid');
        } else if (groupIds) {
            const known = new Set((await readDeploymentVersionAudienceChoices(tx, environmentId)).map(group => group.id));
            if (groupIds.some(id => !known.has(id))) return deploymentFailure('deployment_invalid');
        }
    }
    const reweights = change.kind === 'start' && !!running && !sameStrictJsonValue(change.input.shares, running.shares);
    const readHistory = () => previous?.countedResults == null
        ? [] : DeploymentVersionCountedResultsV1Schema.parse(previous.countedResults);
    const history = change.kind === 'start' ? readHistory() : [];
    const readPartialRound = (prior: HostedCountedPlan['comparison']) => {
        const comparison = partialRoundComparison(prior, nowMs);
        const reading = roundReading.read(JSON.stringify(prior), () =>
            readComparison(
                loaded.row.projectSourceId, environmentId, comparison, nowMs, signal));
        return { cutoff: comparison.evidenceEndsAt, comparison, reading };
    };
    let countedResults: DeploymentVersionCountedResultV1[] | undefined;
    let stoppedComparison: HostedCountedPlan['comparison'] | undefined;
    let serving: DeploymentVersionServingV1 | null;
    const storedSteps = previous?.steps == null ? undefined : DeploymentVersionStoredStepsV1Schema.parse(previous.steps);
    let steps: DeploymentVersionStoredStepsV1 | null | undefined;
    let stepHistory: DeploymentVersionStepHistoryKindV1 | undefined;
    let restoringPublicationRevision: number | undefined;
    let preparedContent: PreparedVersionContent | undefined;
    let publicationAccountIds: readonly string[] | undefined;
    const refuseHostedFilter = async (comparison: Parameters<typeof hasHostedVersionComparisonFilter>[0]) => {
        if (!hasHostedVersionComparisonFilter(comparison)) return;
        const { owner, source } = loaded.admission;
        const accounts = new Set([actor, ...(owner.kind === 'account' ? [owner.accountId] : [])]);
        publicationAccountIds = await resolveProjectSourceAudienceInTx(tx, [source]);
        await acquireAccountChangePublicationLocksInTx(tx, [...publicationAccountIds, ...accounts], { intent: 'content' });
        const modes = await tx.account.findMany({ where: { id: { in: [...accounts] } }, select: { encryptionMode: true } });
        if (modes.length !== accounts.size || modes.some(account => account.encryptionMode !== 'plain')) {
            return { ok: false as const, error: 'counted_filter_requires_plaintext' as const };
        }
    };
    if (change.kind === 'save') {
        if (previous?.serving != null && !retained.success) return deploymentFailure('deployment_content_unavailable');
        let pageFiles: Parameters<typeof storeDeploymentPageFiles>[1] | undefined;
        serving = retained.success ? retained.data : null;
        if (change.input.serving) {
            const updated = changeOrdinaryServing(serving, change.input.serving);
            if ('error' in updated) return updated;
            serving = updated;
            const originFailure = await admitOriginsInTx(tx, actor, loaded.admission.owner, change.input, current?.allowedOrigins ?? []);
            if (originFailure) return originFailure;
            const publication = await prepareDeploymentPagePublication(change.input, serving);
            if ('error' in publication) return publication;
            pageFiles = publication;
        }
        const prepared = await prepareContentInTx(tx, actor, loaded.admission, change.input);
        if (prepared && 'error' in prepared) return prepared;
        preparedContent = prepared;
        if (pageFiles && (pageFiles.files.length || pageFiles.retained.length)) {
            const publication = pageFiles;
            const write = () => fileEffect.read(JSON.stringify([publication.files.map(file => file.filename), publication.retained]),
                () => storeDeploymentPageFiles(environmentId, publication));
            if (deferPageFiles) deferPageFiles(write);
            else write();
        }
    } else {
        if (!retained.success) return deploymentFailure('deployment_content_unavailable');
        const lastRound = Math.max(retained.data.test?.round ?? 0, history.at(-1)?.result.round ?? 0);
        let audienceRules: DeploymentVersionRuleV1[] | undefined;
        let backToNobody = false;
        if (change.kind === 'moveStep') {
            const unavailable = () => ({ ...deploymentFailure('deployment_conflict'), errorCode: 'deployment_conflict' as const,
                details: { reason: DEPLOYMENT_VERSION_STEP_UNAVAILABLE_REASON_V1 } });
            if (activeDeploymentVersionTest(retained.data.test)) {
                return { ...deploymentFailure('deployment_conflict'), errorCode: 'deployment_conflict' as const,
                    details: { reason: DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } };
            }
            const back = change.input.direction === 'back';
            const rules = storedSteps && deploymentVersionStepRules(storedSteps, retained.data, back ? 'restore' : 'advance');
            if (!rules || !previous) return unavailable();
            if (back && workflowOrigin) {
                const [transition] = await tx.deploymentVersionHistory.findMany({ ...latestStepTransition,
                    where: { ...latestStepTransition.where, versionId: previous.id } });
                if (isStepRestore(transition?.kind)) return unavailable();
                restoringPublicationRevision = transition?.kind === 'stepAdvanced' ? transition.revision : previous.revision;
            }
            audienceRules = rules;
            backToNobody = back && rules.every(rule => rule.off || rule.versionId === retained.data.originalVersionId);
        } else if (change.kind === 'setAudience') {
            audienceRules = change.input.rules;
        }
        if (audienceRules) {
            const stepChange = changeDeploymentVersionSteps(retained.data, audienceRules, storedSteps,
                change.kind === 'setAudience' ? change.input.steps : undefined);
            if (!stepChange) return deploymentFailure('deployment_invalid');
            ({ steps, kind: stepHistory } = stepChange);
            if (backToNobody) steps = null;
        }
        const stoppingStepsOnly = change.kind === 'stop' && storedSteps && !activeDeploymentVersionTest(retained.data.test);
        if (stoppingStepsOnly) stepHistory = 'stepsEnded';
        const updated = backToNobody ? turnOffDeploymentVersionServing(retained.data, nowMs, 'tested')
            : audienceRules ? changeOrdinaryServing(retained.data, { ...retained.data, rules: audienceRules })
            : change.kind === 'moveStep' || change.kind === 'setAudience' ? null
            : change.kind === 'start' && running && !reweights && (active || running.endsAtMs !== undefined)
                ? moveVersionDates(change.input, retained.data, running, active, nowMs)
                : stoppingStepsOnly ? retained.data : applyChange(change, retained.data, nowMs, lastRound, running, reweights, scheduledStart);
        if (!updated) return deploymentFailure('deployment_invalid');
        if ('error' in updated) return updated;
        if (!deploymentVersionTargetsExistV1(updated)) return deploymentFailure('deployment_invalid');
        serving = updated;
    }
    if (storedSteps?.look?.nextLookAtMs != null && steps === undefined && current && serving
        && (change.kind === 'setAudience' || (change.kind === 'save' && change.input.serving))
        && (!sameStrictJsonValue(current.rules, serving.rules) || !sameStrictJsonValue(current.versions, serving.versions))) {
        steps = null;
        stepHistory = 'stepsEnded';
    }
    if (storedSteps && current && serving && change.kind !== 'setAudience' && change.kind !== 'moveStep') {
        if (change.kind === 'stop' || change.kind === 'turnOff') steps = null;
        else if (!retainsDeploymentVersionSteps(storedSteps, current, serving)) {
            steps = null;
            if (change.kind === 'save') stepHistory = 'stepsEnded';
        }
    }
    const revision = (previous?.revision ?? 0) + 1;
    if (steps && serving && (change.kind === 'setAudience' || change.kind === 'moveStep')) {
        const submittedSteps = change.kind === 'setAudience' ? change.input.steps : undefined;
        const protectedStep = steps.advance === 'automatic' || !!steps.guards?.length;
        const goesOn = change.kind === 'moveStep' && change.input.direction === 'on';
        if (protectedStep && (submittedSteps || goesOn)) {
            const filterRefusal = await refuseHostedFilter({ limits: steps.guards ?? [] });
            if (filterRefusal) return filterRefusal;
            if (!loaded.row.telemetryEventsEnabled || loaded.row.telemetryMachineId !== null
                || !await isServerFeatureEnabledForHome('workflows', { tx })
                || !(await admitHostedAnalyticsActivationInTx(tx, loaded.admission.owner, process.env)).ok) {
                return { ...deploymentFailure('deployment_conflict'), errorCode: 'deployment_conflict' as const,
                    details: { reason: DEPLOYMENT_VERSION_STEP_CHECK_UNAVAILABLE_REASON_V1 } };
            }
            // Gone back by hand, the step has no time to wait left from its last publication.
            if (goesOn && steps.advance === 'automatic' && !storedSteps?.look) steps = { ...steps, dueAtMs: nowMs + DEPLOYMENT_VERSION_STEP_WAIT_MS_V1 };
            if (submittedSteps && steps.advance === 'automatic' && steps.dueAtMs! <= nowMs) return deploymentFailure('deployment_invalid');
            steps = { ...steps, requesterAccountId: actor };
        }
        steps = stepHistory === 'stepRestored' ? { ...steps, look: undefined }
            : armDeploymentVersionStep(steps, serving, key, revision, nowMs, submittedSteps ? undefined : storedSteps);
        if (stepHistory) delete steps.collectorGaps;
        if (steps.look?.baselineVersionId === steps.versionId) return deploymentFailure('deployment_invalid');
    }
    if (steps !== undefined && storedSteps?.look?.nextLookAtMs != null) {
        await cancelHostedDeploymentVersionCloseInTx(tx, { ...where, allocationRevision: storedSteps.look.publishedRevision }, 'step');
    }
    if (steps?.look?.nextLookAtMs != null && steps.requesterAccountId) {
        await scheduleHostedDeploymentVersionStepInTx(tx, { ...where, allocationRevision: steps.look.publishedRevision,
            lookAtMs: steps.look.nextLookAtMs, requesterAccountId: steps.requesterAccountId });
    }
    let countedPlan: HostedCountedPlan | typeof prismaRuntime.DbNull | undefined;
    let nextCloseDates: { newVisitorsUntilMs: number; resultOnMs: number } | undefined;
    const test = serving?.test;
    if (pendingReading) {
        const { comparison } = pendingReading;
        const reading = roundReading.read(JSON.stringify(comparison), () =>
            readComparison(
                loaded.row.projectSourceId, environmentId, comparison, nowMs, signal));
        if (reading.kind !== 'finished') return { ok: false as const, error: reading.cause };
        countedResults = [...history, settledCountedReading({ choice: { kind: 'record' }, result: reading.result },
            comparison.goal, comparison)];
        countedPlan = prismaRuntime.DbNull;
    }
    const requested = change.kind === 'start'
        ? change.input.counted ?? (active && reweights ? reweightCountedOperands(active, change.input.shares) : undefined)
        : undefined;
    if (requested) {
        if (requested.kind === 'collector') return deploymentFailure('client_required');
        if (!serving || !test || test.newVisitorsUntilMs === null || test.resultOnMs === null) return deploymentFailure('deployment_invalid');
        const { goal, furtherGoals, limits } = requested.comparison;
        const measures = [
            { measure: goal, id: deploymentVersionCountedMeasureIdV1.goal },
            ...furtherGoals.map((measure, index) => ({ measure, id: deploymentVersionCountedMeasureIdV1.exploratory(index) })),
            ...limits.map(({ measure }, index) => ({ measure, id: deploymentVersionCountedMeasureIdV1.limit(index) })),
        ];
        if (measures.some(({ measure, id }) => measure.id !== id || !isDeploymentVersionCountedMeasureUnitV1(measure))) {
            return deploymentFailure('deployment_invalid');
        }
        const filterRefusal = await refuseHostedFilter(requested.comparison);
        if (filterRefusal) return filterRefusal;
        if (!loaded.row.telemetryEventsEnabled || loaded.row.telemetryMachineId !== null) {
            return { ok: false as const, error: 'hosted_analytics_not_configured' as const };
        }
        if (!active) {
            if (!await isServerFeatureEnabledForHome('workflows', { tx })) return deploymentFailure('deployment_unavailable');
            const activation = await admitHostedAnalyticsActivationInTx(tx, loaded.admission.owner, process.env);
            if (!activation.ok) return activation;
        }
        // A combined publication admits and attaches this same reference during Save.
        if (requested.content && !(change.kind === 'start' && change.input.publication)) {
            const reference = { contentArtifactId: requested.content.artifactId,
                contentHeaderVersion: requested.content.headerVersion, contentBodyVersion: requested.content.bodyVersion };
            const refusal = await admitDeploymentStoredContentInTx(tx, actor, loaded.admission.owner, reference, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1);
            if (refusal) return refusal;
            preparedContent = { content: reference };
        }
        const baseline = resolveDeploymentVersionTestRuleV1(serving, test.ruleId, test.shares)?.baselineVersionId;
        if (requested.comparison.versions[0]?.version !== baseline
            || requested.comparison.versions.length !== test.shares.length
            || requested.comparison.versions.some(operand =>
                !test.shares.some(share => share.versionId === operand.version && Math.round(share.percent * 100) === operand.share))) {
            return deploymentFailure('deployment_invalid');
        }
        const comparison = AnalyticsBoundVersionComparisonV1Schema.safeParse({
            ...bindDeploymentVersionComparisonV1(requested.comparison, {
                testId: test.id, round: test.round, allocationRevision: test.allocationRevision, startedAtMs: test.startedAtMs,
                newVisitorsUntilMs: test.newVisitorsUntilMs, resultOnMs: test.resultOnMs,
            }),
            gaps: reweights || pendingReading ? [] : active?.comparison.gaps ?? [],
        });
        if (!comparison.success) return deploymentFailure('deployment_invalid');
        if (reweights && active && previousTest) {
            if (nowMs >= previousTest.startedAtMs) {
                const prior = active.comparison;
                const { cutoff, reading } = readPartialRound(prior);
                if (reading.kind !== 'finished') return { ok: false as const, error: reading.cause };
                countedResults = [...history, { choice: { kind: 'record' }, result: reading.result,
                    interruptedPeriod: { fromMs: prior.enrollmentStartsAt, toMs: cutoff } }];
            }
            await cancelHostedDeploymentVersionCloseInTx(tx, { ...where, allocationRevision: previousTest.allocationRevision });
        }
        countedPlan = { decision: requested.decision, comparison: comparison.data };
        if (!active || reweights || pendingReading) {
            nextCloseDates = { newVisitorsUntilMs: test.newVisitorsUntilMs, resultOnMs: test.resultOnMs };
        }
    }
    if (pendingReading) {
        await cancelHostedDeploymentVersionCloseInTx(tx, { ...where, allocationRevision: pendingReading.comparison.allocationRevision });
    }
    if (nextCloseDates) {
        await scheduleHostedDeploymentVersionCloseInTx(tx, { ...where, expectedRevision: revision, requesterAccountId: actor, ...nextCloseDates });
    }
    if (active && previousTest && !reweights && !pendingReading) {
        const schedule = { ...where, allocationRevision: previousTest.allocationRevision };
        if (!test || test.state !== 'running') {
            if (previousTest.state === 'running' && nowMs >= previousTest.startedAtMs
                && (change.kind === 'stop' || change.kind === 'keep' || change.kind === 'turnOff')) {
                if (afterWithdrawal) {
                    stoppedComparison = partialRoundComparison(active.comparison, nowMs);
                } else {
                    const { comparison, reading } = readPartialRound(active.comparison);
                    if (reading.kind === 'finished') countedResults = [...readHistory(), stoppedCountedReading(comparison, reading.result)];
                }
            }
            await cancelHostedDeploymentVersionCloseInTx(tx, schedule);
            countedPlan = prismaRuntime.DbNull;
        } else if (change.kind === 'start' && test.newVisitorsUntilMs !== null && test.resultOnMs !== null) {
            const updated = await retargetHostedDeploymentVersionCloseInTx(tx, {
                ...schedule, expectedRevision: revision, newVisitorsUntilMs: test.newVisitorsUntilMs, resultOnMs: test.resultOnMs,
            });
            if (!updated) throw new DeploymentVersionConflictError();
        }
    }
    const publishes = change.kind !== 'save' || !!change.input.serving;
    const data = { ...(serving ? { serving } : {}), revision, countedPlan, countedResults, steps: steps === null ? prismaRuntime.DbNull : steps, ...preparedContent?.content,
        ...(publishes ? deploymentVersionObservationReset : {}),
        keptOnPurpose: change.kind === 'save' ? change.input.keepOnPurpose : undefined };
    const versionId = await writeDeploymentVersionRecordInTx(tx, where, actor, previous, data);
    if (copyFrom && copyFrom !== environmentId && copiedGroupIds.length) {
        await copyDeploymentVersionAudienceGroupsInTx(tx, copyFrom, environmentId, copiedGroupIds);
    }
    if (change.kind === 'start' && test?.state === 'running' && countedPlan && 'comparison' in countedPlan) {
        await refreshDeploymentVersionMorningInTx(tx, where, countedPlan.comparison,
            publicationAccountIds ?? await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source]), nowMs);
    }
    if (publishes && serving) {
        await writeVersionHistoryInTx(tx, { environmentId, versionId, revision, actor, nowMs, serving,
            kind: stepHistory ?? historyKind(change.kind, current, serving) });
    }
    if (restoringPublicationRevision !== undefined) {
        await writeVersionNoticeInTx(tx, actor, { serverId, projectSourceId: loaded.admission.source.id, environmentId, key },
            restoringPublicationRevision, { kind: 'stepGuardRestored', type: 'update' });
    }
    const knownAudience = preparedContent?.publicationAccountIds ?? publicationAccountIds;
    if (afterWithdrawal) {
        const accountIds = knownAudience ?? await resolveProjectSourceAudienceInTx(tx, [loaded.admission.source]);
        afterWithdrawal(parent => publishDeploymentChangesInTx(parent, loaded.admission, environmentId, loaded.row.revision,
            undefined, false, accountIds));
    } else {
        await publishDeploymentChangesInTx(tx, loaded.admission, environmentId, loaded.row.revision, undefined, false, knownAudience);
    }
    if (stoppedComparison) {
        const comparison = stoppedComparison;
        afterTx(tx, () => recordStoppedCountedRound(versionId, loaded.row.projectSourceId, environmentId, comparison, nowMs, signal, readComparison));
    }
    if (previous && change.kind !== 'save') {
        const address = { serverId, projectSourceId: loaded.admission.source.id, environmentId, key };
        if (afterWithdrawal) {
            afterTx(tx, () => inTx(notices => writeDeploymentVersionAnswersInTx(notices, actor, address)));
        } else {
            await writeDeploymentVersionAnswersInTx(tx, actor, address);
        }
    }
    return { environmentId, key, revision, ...(change.kind === 'start' && test ? splitIdentity(test) : {}) };
}

type DeploymentVersionRecordWrite = Pick<Prisma.DeploymentVersionUncheckedCreateInput,
    'serving' | 'countedPlan' | 'countedResults' | 'steps' | 'keptOnPurpose' | 'lastAskedOnDay' | 'askedByMask'
    | 'contentArtifactId' | 'contentHeaderVersion' | 'contentBodyVersion'> & { revision: number };

async function writeDeploymentVersionRecordInTx(tx: Tx, where: { environmentId: string; key: string }, actor: string,
    previous: { id: string; revision: number } | null,
    data: DeploymentVersionRecordWrite) {
    if (!previous) {
        const created = await tx.deploymentVersion.create({ data: {
            ...where, ...data, createdByAccountId: actor,
        }, select: { id: true } });
        return created.id;
    }
    if (!await updateDeploymentVersionInTx(tx, previous, data)) throw new DeploymentVersionConflictError();
    return previous.id;
}

const guardedHistory = z.strictObject({
    audience: DeploymentVersionAudienceViewV1Schema,
    guardReading: DeploymentVersionStepGuardReadingV1Schema,
});
const scopedTestHistory = z.strictObject({
    audience: DeploymentVersionAudienceViewV1Schema.optional(),
    testScope: DeploymentVersionTestScopeV1Schema,
});

async function writeVersionHistoryInTx(tx: Tx, { environmentId, versionId, revision, actor, nowMs, serving, kind, guardReading }: {
    environmentId: string; versionId: string; revision: number; actor: string;
    nowMs: number; serving: DeploymentVersionServingV1; kind: DeploymentVersionHistoryKindV1 | DeploymentVersionStepHistoryKindV1;
    guardReading?: DeploymentVersionStepGuardReadingV1;
}) {
    const audience = kind === 'created' || kind === 'audience' || kind === 'started' || kind === 'kept'
        || DeploymentVersionStepHistoryKindV1Schema.safeParse(kind).success
        ? projectDeploymentVersionAudiencesV1(serving, serving.rules.some(rule => deploymentVersionRuleGroupIdsV1(rule).length > 0)
            ? new Map((await readDeploymentVersionAudienceChoices(tx, environmentId)).map(group => [group.id, group.name]))
            : new Map()).audience
        : undefined;
    const { participation, groupIds, visitors } = serving.test ?? {};
    const testScope = (kind === 'started' || kind === 'stopped' || kind === 'kept' || kind === 'paused' || kind === 'resumed')
        && (participation !== undefined || groupIds !== undefined || visitors !== undefined) ? {
            ...(participation === undefined ? {} : { participation }), ...(groupIds === undefined ? {} : { groupIds }),
            ...(visitors === undefined ? {} : { visitors }),
        } : undefined;
    await tx.deploymentVersionHistory.create({ data: {
        versionId, revision, actorAccountId: actor, createdAt: new Date(nowMs), kind,
        audience: guardReading ? { audience: audience!, guardReading } : testScope
            ? { ...(audience ? { audience } : {}), testScope } : audience,
    } });
}

function historyKind(kind: DeploymentVersionChange['kind'], current: DeploymentVersionServingV1 | undefined,
    serving: DeploymentVersionServingV1): DeploymentVersionHistoryKindV1 {
    if (!current) return 'created';
    if (kind === 'start') return 'started';
    if (kind === 'pause') return serving.test?.enrollmentPaused ? 'paused' : 'resumed';
    if (kind === 'stop') return 'stopped';
    if (kind === 'keep') return 'kept';
    if (kind === 'turnOff' || (current.rules.some(rule => !rule.off) && serving.rules.every(rule => rule.off))) return 'turnedOff';
    if (!isDeepStrictEqual(current.rules, serving.rules)) return 'audience';
    if (!isDeepStrictEqual(current.versions, serving.versions)) return 'value';
    return 'other';
}

const actorLabelSelect = { name: true, username: true } as const;

export async function readDeploymentVersionHistoryInTx(tx: Tx, environmentId: string, input: z.infer<typeof DeploymentVersionHistoryInputV1Schema>) {
    const rows = await tx.deploymentVersionHistory.findMany({
        where: { version: { environmentId, key: input.key } }, include: { actor: { select: actorLabelSelect } },
        orderBy: { revision: 'desc' },
    });
    return { items: rows.map(row => {
        const stepKind = DeploymentVersionStepHistoryKindV1Schema.safeParse(row.kind).data;
        const kind = DeploymentVersionHistoryKindV1Schema.safeParse(stepKind ? 'audience' : row.kind);
        const guarded = stepKind === 'stepGuardRestored' ? guardedHistory.parse(row.audience) : undefined;
        const scoped = scopedTestHistory.safeParse(row.audience).data;
        const audience = DeploymentVersionAudienceViewV1Schema.safeParse(guarded?.audience ?? scoped?.audience ?? row.audience);
        return { id: row.id, atMs: row.createdAt.getTime(), byName: row.actor ? resolveAccountDisplayLabelV1(row.actor) : null,
            kind: kind.success ? kind.data : 'other' as const, audience: audience.success ? audience.data : null,
            ...(scoped ? { testScope: scoped.testScope } : {}),
            ...((input.includeSteps || input.includeStepGuards) && stepKind ? {
                stepKind: guarded && !input.includeStepGuards ? 'stepRestored' as const : stepKind,
                ...(guarded && input.includeStepGuards ? { guardReading: guarded.guardReading } : {}),
            } : {}) };
    }) };
}


function reweightCountedOperands(active: HostedCountedPlan, shares: NonNullable<DeploymentVersionServingV1['test']>['shares']) {
    const { versions, goal, furtherGoals, limits } = active.comparison;
    const operands = [...shares].sort((a, b) => Number(b.versionId === versions[0]?.version) - Number(a.versionId === versions[0]?.version));
    return { kind: 'hosted' as const, decision: active.decision, content: undefined, comparison: { goal, furtherGoals, limits,
        versions: operands.map(share => ({ version: share.versionId, share: Math.round(share.percent * 100),
            needed: versions.find(version => version.version === share.versionId)?.needed ?? null })),
    } };
}

function moveVersionDates(input: z.infer<typeof DeploymentVersionStartInputV1Schema>, serving: DeploymentVersionServingV1,
    test: VersionTest, active: HostedCountedPlan | undefined, nowMs: number): DeploymentVersionServingV1 | null {
    const { newVisitorsUntilMs, resultOnMs, counted } = input;
    if (input.firstRoundDuration) return null;
    const endsAtMs = input.endsAtMs ?? test.endsAtMs;
    if ((resultOnMs !== null && resultOnMs <= nowMs)
        || (newVisitorsUntilMs !== null && resultOnMs !== null && newVisitorsUntilMs > resultOnMs)
        || !deploymentVersionOuterEndIsValidV1(resultOnMs, endsAtMs)
        || (newVisitorsUntilMs !== test.newVisitorsUntilMs && (deploymentVersionEnrollmentClosedV1(test, nowMs)
            || (newVisitorsUntilMs !== null && newVisitorsUntilMs <= nowMs)))) return null;
    if (active) {
        const { versions, goal, furtherGoals, limits } = active.comparison;
        if (counted?.kind !== 'hosted' || counted.decision !== active.decision || newVisitorsUntilMs === null || resultOnMs === null
            || !sameStrictJsonValue(counted.comparison, { versions, goal, furtherGoals, limits })) return null;
    } else if (counted) return null;
    const { startOperandsDigest: _previousOperands, ...moved } = test;
    return { ...serving, test: {
        ...moved, newVisitorsUntilMs, resultOnMs,
        ...(endsAtMs === undefined ? {} : { endsAtMs }),
    } };
}

async function updateDeploymentVersionInTx(tx: Tx, row: { id: string; revision: number },
    data: Parameters<Tx['deploymentVersion']['updateMany']>[0]['data']) {
    const updated = await tx.deploymentVersion.updateMany({ where: { id: row.id, revision: row.revision }, data });
    return updated.count === 1;
}

type VersionEvidenceGap = VersionComparisonInputV1['gaps'][number];
type VersionEvidenceGaps = readonly VersionEvidenceGap[];

const withVersionEvidence = { OR: [{ countedPlan: { not: prismaRuntime.DbNull } }, { steps: { not: prismaRuntime.DbNull } }] };

function addVersionEvidenceGap(gaps: VersionEvidenceGaps, gap: VersionEvidenceGap): VersionEvidenceGaps | undefined {
    return gaps.some(existing => existing.reason === gap.reason && (gap.reason !== 'rollback'
        || existing.since < (gap.until ?? Infinity) && gap.since < (existing.until ?? Infinity))) ? undefined : [...gaps, gap];
}

function deploymentStepComparison(key: string, revision: number, steps: DeploymentVersionStoredStepsV1,
    look: NonNullable<DeploymentVersionStoredStepsV1['look']>, nowMs: number): FlagVersionComparisonInput {
    return {
        flag: { key, firstRevision: look.publishedRevision, lastRevision: revision },
        enrollmentStartsAt: look.publishedAtMs, enrollmentEndsAt: nowMs, evidenceEndsAt: nowMs,
        versions: [{ version: look.baselineVersionId }, { version: steps.versionId }],
        furtherGoals: [], limits: steps.guards ?? [], gaps: look.gaps,
    };
}

export async function recordHostedVersionAllowanceGapInTx(tx: Tx, environmentId: string,
    events: readonly AnalyticsEventV1[], refusedAt: number): Promise<void> {
    const byContext = events.filter(event => event.versionContext?.length);
    if (!byContext.length) return;
    await lockDeploymentEnvironmentInTx(tx, environmentId);
    await updateHostedVersionEvidenceGapsInTx(tx, environmentId, ({ key, revision }, gaps, plan, steps) => {
        const flag = steps?.look && deploymentStepComparison(key, revision, steps, steps.look, refusedAt);
        let since = Infinity;
        for (const event of byContext) {
            if (event.versionContext?.some(context => context.kind === 'test'
                ? !!plan && event.at >= plan.enrollmentStartsAt && event.at < plan.evidenceEndsAt && context.testId === plan.testId
                    && context.round === plan.round && context.allocationRevision === plan.allocationRevision
                : !!flag && canAffectFlagVersionComparison(flag, event, context))) {
                since = Math.min(since, event.at);
            }
        }
        return Number.isFinite(since)
            ? addVersionEvidenceGap(gaps, { reason: 'monthly-allowance', since, refusedAt }) : undefined;
    });
}

export async function recordHostedVersionEvidenceGapInTx(tx: Tx, environmentId: string, gap: VersionEvidenceGap,
    visitorVersions?: readonly DeploymentVisitorVersionEvidenceV1[]): Promise<void> {
    // Successful release settlement already holds the Environment lock.
    if (!visitorVersions) await lockDeploymentEnvironmentInTx(tx, environmentId);
    const evidence = visitorVersions && Map.groupBy(visitorVersions, report => report.key);
    await updateHostedVersionEvidenceGapsInTx(tx, environmentId, ({ key, serving }, gaps, plan, steps, collectorStep) => {
        if (evidence) {
            const compared = new Set(releaseComparedVersionIds(serving, plan, steps, collectorStep));
            const active = evidence.get(key)?.filter(report => compared.has(report.versionId)) ?? [];
            if (!active.length) return undefined;
            if (active.every(report => report.contained)) {
                const open = gaps.find(existing => existing.reason === gap.reason && existing.until === undefined);
                return open && gaps.map(existing => existing === open ? { ...existing, until: gap.since } : existing);
            }
        }
        const since = plan?.enrollmentStartsAt ?? steps?.look?.publishedAtMs ?? collectorStep?.publishedAtMs ?? Infinity;
        return gap.since < (plan?.evidenceEndsAt ?? Infinity) && (gap.until ?? Infinity) > since
            ? addVersionEvidenceGap(gaps, gap) : undefined;
    });
}

function readCollectorStep(row: { key: string; revision: number; serving: unknown;
    history: Array<{ revision: number; kind: string; createdAt: Date }>; environment: { telemetryMachineId: string | null } },
    steps: DeploymentVersionStoredStepsV1 | undefined) {
    const [publication] = row.history;
    if (!row.environment.telemetryMachineId || !steps || !publication || publication.kind !== 'stepAdvanced') return;
    const { data: serving } = DeploymentVersionServingV1Schema.safeParse(row.serving);
    if (serving) return readActiveDeploymentVersionStepComparison(steps, serving, row, publication);
}

/** Changes the gaps of a counted test, a Home look, or a step watched on its collector. */
async function updateHostedVersionEvidenceGapsInTx(tx: Tx, environmentId: string, change: (
    row: Readonly<{ key: string; revision: number; serving: unknown }>, gaps: VersionEvidenceGaps,
    plan?: HostedCountedPlan['comparison'], steps?: DeploymentVersionStoredStepsV1,
    collectorStep?: ReturnType<typeof readCollectorStep>,
) => VersionEvidenceGaps | undefined): Promise<void> {
    const rows = await tx.deploymentVersion.findMany({
        where: { environmentId, ...withVersionEvidence },
        select: { id: true, key: true, revision: true, serving: true, countedPlan: true, steps: true,
            history: latestStepTransition, environment: { select: { telemetryMachineId: true } } },
    });
    for (const row of rows) {
        const plan = row.countedPlan === null ? undefined : hostedCountedPlan.parse(row.countedPlan);
        const steps = row.steps === null ? undefined : DeploymentVersionStoredStepsV1Schema.parse(row.steps);
        const look = steps?.look?.nextLookAtMs == null ? undefined : steps.look;
        const collectorStep = look ? undefined : readCollectorStep(row, steps);
        const testGaps = plan && change(row, plan.comparison.gaps, plan.comparison);
        const stepGaps = look && change(row, look.gaps, undefined, steps);
        const collectorGaps = collectorStep && change(row, collectorStep.gaps, undefined, undefined, collectorStep);
        if (testGaps || stepGaps || collectorGaps) await updateDeploymentVersionInTx(tx, row, {
            countedPlan: testGaps && plan ? { ...plan, comparison: { ...plan.comparison, gaps: [...testGaps] } } : undefined,
            steps: steps && stepGaps && look ? { ...steps, look: { ...look, gaps: [...stepGaps] } }
                : steps && collectorGaps ? { ...steps, collectorGaps: [...collectorGaps] } : undefined,
        });
    }
}

/** Versions built into a release that a running test or a waiting step compares. */
function releaseComparedVersionIds(storedServing: unknown, comparison: HostedCountedPlan['comparison'] | undefined,
    steps: DeploymentVersionStoredStepsV1 | undefined, collectorStep?: ReturnType<typeof readCollectorStep>): string[] {
    const { data: serving } = DeploymentVersionServingV1Schema.safeParse(storedServing);
    if (!serving) return [];
    const { test } = serving;
    const compared = new Set(comparison && test?.state === 'running' && comparison.testId === test.id && comparison.round === test.round
        ? test.shares.filter(share => share.percent > 0).map(share => share.versionId) : []);
    if (steps?.look?.nextLookAtMs != null) compared.add(steps.versionId);
    if (collectorStep) {
        compared.add(collectorStep.baselineVersionId);
        compared.add(collectorStep.challengerVersionId);
    }
    return serving.versions.filter(version => version.id !== serving.originalVersionId
        && version.value.kind === 'branch' && compared.has(version.id)).map(version => version.id);
}

/** The admitted Machine gets sealed content coordinates. It reads the links with the requester's access. */
export async function readDeploymentVisitorVersionCandidatesInTx(tx: Tx, environmentId: string): Promise<DeploymentVisitorVersionCandidateV1[]> {
    const rows = await tx.deploymentVersion.findMany({
        where: { environmentId, ...withVersionEvidence },
        select: { key: true, revision: true, serving: true, countedPlan: true, steps: true,
            contentArtifactId: true, contentHeaderVersion: true, contentBodyVersion: true,
            history: latestStepTransition, environment: { select: { telemetryMachineId: true } } },
    });
    return rows.flatMap(row => {
        if (row.contentArtifactId === null || row.contentHeaderVersion === null || row.contentBodyVersion === null) return [];
        const content = { artifactId: row.contentArtifactId, headerVersion: row.contentHeaderVersion, bodyVersion: row.contentBodyVersion };
        const steps = DeploymentVersionStoredStepsV1Schema.safeParse(row.steps).data;
        return releaseComparedVersionIds(row.serving, hostedCountedPlan.safeParse(row.countedPlan).data?.comparison,
            steps, readCollectorStep(row, steps)).map(versionId => ({ key: row.key, versionId, content }));
    });
}

function stepForOccurrence(row: { revision: number; steps: unknown; serving: unknown }, address: HostedDeploymentVersionStepAddress) {
    if (row.revision < address.expectedRevision || row.steps === null || row.serving === null) return null;
    const steps = DeploymentVersionStoredStepsV1Schema.parse(row.steps);
    const look = steps.look;
    if (!look || look.publishedRevision !== address.allocationRevision || look.nextLookAtMs !== address.intent.lookAtMs) return null;
    const serving = DeploymentVersionServingV1Schema.parse(row.serving);
    return sameStrictJsonValue(serving.rules.find(rule => rule.id === steps.ruleId), look.rule) ? { serving, steps, look } : null;
}

export async function readAdmittedDeploymentVersionStep(address: HostedDeploymentVersionStepAddress, nowMs: number) {
    const { environmentId, key } = address;
    const row = await db.deploymentVersion.findUnique({
        where: { environmentId_key: { environmentId, key } },
        select: { revision: true, steps: true, serving: true,
            environment: { select: { deletedAt: true, projectSourceId: true } } },
    });
    const target = row && !row.environment.deletedAt && stepForOccurrence(row, address);
    if (!target || !row) return null;
    const { look, steps } = target;
    const comparison = deploymentStepComparison(key, row.revision, steps, look, nowMs);
    return { steps, comparison, projectSourceId: row.environment.projectSourceId };
}

export async function prepareAdmittedDeploymentVersionStepInTx(tx: Tx, address: HostedDeploymentVersionStepAddress,
    admitted: DeploymentVersionStoredStepsV1, result: FlagVersionComparisonResult | undefined, nowMs: number) {
    const { environmentId, key, requesterAccountId } = address;
    const where = { environmentId, key };
    await lockDeploymentEnvironmentInTx(tx, environmentId);
    const row = await tx.deploymentVersion.findFirst({
        where: { ...where, environment: { deletedAt: null } },
        select: { id: true, revision: true, serving: true, countedPlan: true, steps: true,
            environment: { select: { projectSourceId: true, revision: true } } },
    });
    const target = row && stepForOccurrence(row, address);
    if (!row || !target || !admitted.look) return null;
    const { serving, steps, look } = target;
    const sameRecord = sameStrictJsonValue(admitted, steps);
    if (!sameRecord && !sameStrictJsonValue(admitted, { ...steps, look: { ...look, gaps: admitted.look.gaps } })) return null;
    const reading = readDeploymentVersionStepJudgment(steps, sameRecord ? result : undefined, nowMs);
    if (!sameRecord) reading.look.hold = 'evidence_gap';
    const restore = reading.worse;
    const openTest = activeDeploymentVersionTest(serving.test);
    const advance = !restore && reading.due && !reading.look.hold && !openTest;
    const rules = restore || advance ? deploymentVersionStepRules(steps, serving, restore ? 'restore' : 'advance') : null;
    const stepChange = rules ? changeDeploymentVersionSteps(serving, rules, steps, undefined) : null;
    const proposed = rules && stepChange ? changeOrdinaryServing(serving, { ...serving, rules },
        restore ? { ruleId: steps.ruleId, nowMs } : undefined) : null;
    const updated = proposed && !('error' in proposed) ? proposed : null;
    if ((restore || advance) && !updated) return null;
    const revision = row.revision + (updated ? 1 : 0);
    const nextSteps = updated && stepChange?.steps
        ? restore ? { ...stepChange.steps, look: { ...reading.look, nextLookAtMs: null, hold: 'restored' as const } }
            : armDeploymentVersionStep(stepChange.steps, updated, key, revision, nowMs, steps)
        : { ...steps, look: { ...reading.look,
            hold: reading.due && openTest ? DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 : reading.look.hold } };
    const publication = await readProjectSourceCustodyInTx(tx, row.environment.projectSourceId);
    if (!publication) return null;
    const accountIds = await resolveProjectSourceAudienceInTx(tx, [publication.source]);
    const serverId = restore && await readCurrentServerIdentityId(process.env, tx);
    return { accountIds, apply: async () => {
        const endedTest = !!(updated && openTest && updated.test?.state !== openTest.state && row.countedPlan !== null);
        await writeDeploymentVersionRecordInTx(tx, where, requesterAccountId, row, {
            revision, steps: nextSteps, ...(updated ? { serving: updated, ...deploymentVersionObservationReset } : {}),
            ...(endedTest ? { countedPlan: prismaRuntime.DbNull } : {}),
        });
        if (endedTest) await cancelHostedDeploymentVersionCloseInTx(tx, { ...where, allocationRevision: openTest.allocationRevision });
        if (nextSteps.look?.nextLookAtMs != null) {
            await scheduleHostedDeploymentVersionStepInTx(tx, { ...where, allocationRevision: nextSteps.look.publishedRevision,
                lookAtMs: nextSteps.look.nextLookAtMs, requesterAccountId });
        }
        if (updated) await writeVersionHistoryInTx(tx, { environmentId, versionId: row.id, actor: requesterAccountId, revision, nowMs,
            serving: updated, kind: restore ? 'stepGuardRestored' : 'stepAdvanced', guardReading: restore });
        if (restore && serverId) await writeVersionNoticeInTx(tx, requesterAccountId, {
            serverId, projectSourceId: row.environment.projectSourceId, ...where,
        }, look.publishedRevision, { kind: 'stepGuardRestored', type: 'update' });
        await publishDeploymentChangesInTx(tx, publication, environmentId, row.environment.revision, undefined, false, accountIds);
    } };
}

// Private edits advance the row revision without changing what the waiting Run closes.
function planForHostedVersionClose(row: { revision: number; countedPlan: unknown },
    address: HostedDeploymentVersionCloseAddress): HostedCountedPlan | null {
    if (row.revision < address.expectedRevision || row.countedPlan === null) return null;
    const plan = hostedCountedPlan.parse(row.countedPlan);
    const { allocationRevision, enrollmentEndsAt, evidenceEndsAt } = plan.comparison;
    return allocationRevision === address.allocationRevision && enrollmentEndsAt === address.intent.newVisitorsUntilMs
        && evidenceEndsAt === address.intent.resultOnMs ? plan : null;
}

export async function readAdmittedDeploymentVersionClose(address: HostedDeploymentVersionCloseAddress) {
    const { environmentId, key } = address;
    const row = await db.deploymentVersion.findUnique({
        where: { environmentId_key: { environmentId, key } },
        select: { revision: true, countedPlan: true, environment: { select: { deletedAt: true, projectSourceId: true } } },
    });
    if (!row || row.environment.deletedAt) return null;
    const plan = planForHostedVersionClose(row, address);
    return plan ? { plan, projectSourceId: row.environment.projectSourceId } : null;
}

export async function prepareAdmittedDeploymentVersionCloseInTx(tx: Tx, address: HostedDeploymentVersionCloseAddress,
    effect?: Readonly<{ kind: 'close'; reading: DeploymentVersionCountedResultV1; admittedPlan: HostedCountedPlan; nowMs: number }
        | { kind: 'morning'; result?: DeploymentVersionCountedResultV1['result']; admittedPlan: HostedCountedPlan; nowMs: number }>) {
    const { environmentId, key, requesterAccountId } = address;
    await lockDeploymentEnvironmentInTx(tx, environmentId);
    const row = await tx.deploymentVersion.findFirst({
        where: { environmentId, key, environment: { deletedAt: null } },
        select: { id: true, revision: true, serving: true, countedResults: true, countedPlan: true, steps: true,
            environment: { select: { projectSourceId: true } } },
    });
    const plan = row && planForHostedVersionClose(row, address);
    if (!row || !plan) return null;
    if (effect && !sameStrictJsonValue(plan, effect.admittedPlan)) throw new DeploymentVersionEvidenceChangedError();

    // Read the current Source audience without re-admitting the frozen requester.
    const publication = await readProjectSourceCustodyInTx(tx, row.environment.projectSourceId);
    if (!publication) return null;
    const accountIds = await resolveProjectSourceAudienceInTx(tx, [publication.source]);
    if (!effect) {
        return { accountIds, apply: () =>
            publishDeploymentChangesInTx(tx, publication, environmentId, row.revision, undefined, false, accountIds) };
    }

    const { nowMs } = effect;
    const serving = DeploymentVersionServingV1Schema.parse(row.serving);
    const test = serving.test;
    const { comparison } = plan;
    if (test?.state !== 'running' || test.allocationRevision !== comparison.allocationRevision || test.round !== comparison.round
        || test.id !== comparison.testId) return null;
    const serverId = await readCurrentServerIdentityId(process.env, tx);
    const noticeAddress = serverId && { serverId, projectSourceId: row.environment.projectSourceId, environmentId, key };

    if (effect.kind === 'morning') {
        if (nowMs >= comparison.evidenceEndsAt) return null;
        return { accountIds, apply: async () => {
            const notices = noticeAddress && await prepareDeploymentVersionNoticesInTx(tx, noticeAddress, comparison, accountIds,
                { kind: 'morning', result: effect.result });
            await setHostedDeploymentVersionMorningInTx(tx, address, comparison, nowMs,
                notices ? notices.requestedMorning : false);
            if (notices) await notices.apply();
        } };
    }

    const reading = effect.reading.choice.kind === 'keep'
        && deploymentVersionOuterEndReachedV1(test, Math.max(nowMs, Date.now()))
        ? { ...effect.reading, choice: { kind: 'record' as const } }
        : effect.reading;
    const { choice } = reading;
    const { enrollmentPaused: _previousPause, ...settled } = test;
    const next = choice.kind === 'keep'
        ? keepDeploymentVersion(serving, choice.versionId, nowMs)
        : { ...serving, test: { ...settled, state: 'finished' as const, endedAtMs: nowMs } };
    if (!next) return null;
    const revision = row.revision + 1;
    const history = row.countedResults === null ? [] : DeploymentVersionCountedResultsV1Schema.parse(row.countedResults);
    const settledReading = settledCountedReading(reading, comparison.goal, comparison);
    const steps = row.steps === null ? undefined : DeploymentVersionStoredStepsV1Schema.parse(row.steps);
    const clearsSteps = steps && !retainsDeploymentVersionSteps(steps, serving, next);
    return { accountIds, apply: async () => {
        const applied = await updateDeploymentVersionInTx(tx, row, {
            revision, serving: next, countedPlan: prismaRuntime.DbNull, countedResults: [...history, settledReading],
            ...(choice.kind === 'keep' ? deploymentVersionObservationReset : {}),
            ...(clearsSteps ? { steps: prismaRuntime.DbNull } : {}),
        });
        if (!applied) return;
        if (clearsSteps && steps.look?.nextLookAtMs != null) {
            await cancelHostedDeploymentVersionCloseInTx(tx, { environmentId, key, allocationRevision: steps.look.publishedRevision }, 'step');
        }
        if (choice.kind === 'keep') {
            await writeVersionHistoryInTx(tx, { environmentId, versionId: row.id, revision,
                actor: requesterAccountId, nowMs, serving: next, kind: 'kept' });
        }
        await cancelHostedDeploymentVersionCloseInTx(tx, address);
        if (noticeAddress) {
            const notices = await prepareDeploymentVersionNoticesInTx(tx, noticeAddress, comparison, accountIds,
                { kind: 'answer', choice: choice.kind, requesterAccountId });
            await notices.apply();
            if (choice.kind === 'keep') await writeDeploymentVersionAnswersInTx(tx, requesterAccountId, noticeAddress);
        }
        await publishDeploymentChangesInTx(tx, publication, environmentId, revision, undefined, false, accountIds);
    } };
}

export class DeploymentVersionEvidenceChangedError extends Error {}

export class DeploymentVersionConflictError extends Error {}

export async function listDeploymentVersionsInTx(tx: Tx, actor: string, authentication: DeploymentAuthentication,
    input: z.infer<typeof DeploymentVersionListInputV1Schema>): Promise<z.infer<typeof DeploymentVersionListResultV1Schema> | DeploymentFailure> {
    const source = await resolveDeploymentEnvironmentAdmissionInTx(tx, actor, input, authentication);
    if (!source.ok) return source;
    const environments = await tx.deploymentEnvironment.findMany({
        where: { projectSourceId: input.projectSourceId, deletedAt: null },
        select: {
            id: true, deletedAt: true, protection: true, deployerMode: true, principals: deploymentEnvironmentPrincipalSelect,
            contentArtifactId: true, contentHeaderVersion: true, contentBodyVersion: true,
            telemetryMachineId: true,
            versionAudienceGroups: { select: { id: true, name: true } },
        },
        orderBy: { id: 'asc' },
    });
    const admitted = environments.filter(environment => canDeployDeploymentEnvironment(source.admission, environment));
    const withNames = admitted.flatMap(environment => environment.contentArtifactId
        ? [{ ...environment, contentArtifactId: environment.contentArtifactId }] : []);
    const opened = await readPlainDeploymentContentsInTx(tx, actor, withNames.map(environment => ({
        owner: source.admission.owner,
        reference: environment,
        expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
        access: 'read' as const,
        open: readDeploymentEnvironmentArtifactV1,
    })));
    const names = new Map(withNames.map((environment, index) => {
        const content = opened[index];
        return [environment.id, content?.ok && content.content?.name ? content.content.name : environment.id];
    }));
    const rows = admitted.length === 0 ? [] : await tx.deploymentVersion.findMany({
        where: { environmentId: { in: admitted.map(environment => environment.id) } },
        include: { history: { orderBy: { revision: 'desc' }, take: 1, select: {
            revision: true, actorAccountId: true, createdAt: true, actor: { select: actorLabelSelect },
        } } },
        orderBy: [{ environmentId: 'asc' }, { key: 'asc' }],
    });
    const admittedById = new Map(admitted.map(environment => [environment.id, environment]));
    const groupNames = new Map(admitted.map(environment => [environment.id,
        new Map(environment.versionAudienceGroups.map(group => [group.id, group.name]))]));
    const withServing = rows.map(row => ({ row, serving: DeploymentVersionServingV1Schema.safeParse(row.serving) }));
    const includeSteps = input.includeSteps || input.includeStepGuards;
    const collectors = includeSteps ? rows.filter(row => row.steps !== null && admittedById.get(row.environmentId)?.telemetryMachineId)
        .map(row => row.id) : [];
    const stepTransitions = new Map(collectors.length === 0 ? [] : (await tx.deploymentVersion.findMany({
        where: { id: { in: collectors } }, select: { id: true, history: latestStepTransition },
    })).map(row => [row.id, row.history[0]] as const));
    const collectorIds = new Set(collectors);
    const closes = await readHostedVersionClosesInTx(tx, withServing.flatMap(({ row, serving }) => {
        const test = serving.data?.test;
        return test?.state === 'running' && test.resultOnMs !== null && test.newVisitorsUntilMs !== null
            ? [{ id: row.id, environmentId: row.environmentId, key: row.key, allocationRevision: test.allocationRevision,
                hasPlan: row.countedPlan !== null }]
            : [];
    }));
    const items = withServing.flatMap(({ row, serving }) => {
        const environment = admittedById.get(row.environmentId);
        if (!environment) return [];
        const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = row;
        const latest = row.history[0];
        const countedPlan = input.includeCountedDetails && serving.data?.test?.state === 'running'
            ? hostedCountedPlan.safeParse(row.countedPlan).data : undefined;
        const countedResults = row.countedResults === null ? undefined : DeploymentVersionCountedResultsV1Schema.parse(row.countedResults);
        const address = {
            environmentId: environment.id, environmentName: names.get(environment.id) ?? environment.id,
            production: environment.protection === 'production', key: row.key,
        };
        const published = serving.data;
        const visibleTest = published?.test && projectDeploymentVersionTest(published.test);
        const namesByGroup = groupNames.get(environment.id) ?? new Map<string, string>();
        const testGroups = visibleTest?.groupIds && projectDeploymentVersionAudienceGroupsV1(visibleTest.groupIds, namesByGroup);
        const storedSteps = includeSteps && published && row.steps !== null ? DeploymentVersionStoredStepsV1Schema.parse(row.steps) : undefined;
        const steps = storedSteps && published ? projectDeploymentVersionSteps(storedSteps, published, input.includeStepGuards) : undefined;
        const transition = stepTransitions.get(row.id);
        const stepPublication = transition?.kind === 'stepAdvanced' ? transition : latest;
        if (steps && storedSteps && published && collectorIds.has(row.id) && stepPublication && !isStepRestore(transition?.kind)) {
            const comparison = readActiveDeploymentVersionStepComparison(storedSteps, published, row, stepPublication);
            if (comparison) steps.comparison = comparison;
        }
        const item: DeploymentVersionReadableItemV1 = {
            ...address, mayChange: true, revision: row.revision,
            serving: published ? { ...published, test: visibleTest ?? null } : null,
            content: contentArtifactId && contentHeaderVersion !== null && contentBodyVersion !== null
                ? { artifactId: contentArtifactId, headerVersion: contentHeaderVersion, bodyVersion: contentBodyVersion } : null,
            changedAtMs: row.updatedAt.getTime(), lastAskedOnDay: row.lastAskedOnDay,
            ...(input.includeAskedBy ? { askedBy: DeploymentVersionAskerV1Schema.options.filter(kind =>
                (row.askedByMask & deploymentVersionAskerBits[kind]) !== 0) } : {}),
            ...(countedPlan ? { countedPlan } : {}),
            ...(steps ? { steps } : {}),
            ...(countedResults ? { countedResults: input.includeCountedDetails
                ? countedResults : countedResults.map(({ operands: _operands, ...result }) => result) } : {}),
            ...closes.get(row.id),
            latestPublication: latest ? { revision: latest.revision, accountId: latest.actorAccountId, publishedAtMs: latest.createdAt.getTime() } : null,
            changedByName: row.history[0]?.actor ? resolveAccountDisplayLabelV1(row.history[0].actor) : null,
            keptOnPurpose: row.keptOnPurpose,
            ...(serving.success ? projectDeploymentVersionAudiencesV1(serving.data, namesByGroup) : {}),
            ...(testGroups ? { testGroups } : {}),
        };
        return item;
    });
    const closedIds = environments.filter(environment => !admittedById.has(environment.id)).map(environment => environment.id);
    const askable = input.includeAskable
        ? await readAskableDeploymentVersionsInTx(tx, actor, closedIds, rows.map(row => row.key))
        : undefined;
    const closed = closedIds.map(environmentId => {
        const keys = askable?.get(environmentId);
        return { environmentId, mayChange: false as const, ...(keys ? { askable: keys } : {}) };
    });
    return { items: [...items, ...closed], ...(input.includeSteps || input.includeStepGuards ? { supportsSteps: true } : {}) } satisfies z.infer<typeof DeploymentVersionListResultV1Schema>;
}

export async function answerDeploymentVersions(environmentId: string,
    rows: Awaited<ReturnType<typeof readDeploymentVersionPublications>>,
    input: DeploymentVersionAnswerInputV1, nowMs = Date.now(), audience?: DeploymentVersionDecisionAudienceV1,
    askedBy?: DeploymentVersionAskerV1): Promise<DeploymentVersionAnswerV1> {
    const visitorId = !audience?.team && input.consent === 'allowed' && rows.length ? input.visitorId ?? randomUUID() : undefined;
    const visitor = { ...input, visitorId };
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const askerBit = askedBy ? deploymentVersionAskerBits[askedBy] : 0;
    const versions: DeploymentVersionAnswerV1['versions'] = [];
    const due: { key: string; revision: number }[] = [];
    for (const row of rows) {
        const decision = decideDeploymentVersionV1(row, visitor, nowMs, audience);
        if (!decision) continue;
        const { key, revision, versionId, value, assignment, retainedPin } = decision;
        versions.push({ key, revision, versionId, value, ...(assignment ? { assignment } : {}), ...(retainedPin ? { retainedPin } : {}) });
        if (row.lastAskedOnDay === null || row.lastAskedOnDay < day || (row.askedByMask & askerBit) !== askerBit) due.push(row);
    }
    const chunks = portableQueryChunks({ values: due, bindingsPerValue: 2, fixedBindings: 7 });
    if (chunks.length) {
        const { sql, identifier } = storageSql();
        const lastAsked = identifier('lastAskedOnDay');
        const askerMask = identifier('askedByMask');
        const dayIsDue = sql.sql`(${lastAsked} IS NULL OR ${lastAsked} < ${day})`;
        const keyColumn = identifier('key');
        const revisionColumn = identifier('revision');
        for (const chunk of chunks) {
            const matches = chunk.map(({ key, revision }) => sql.sql`(${keyColumn} = ${key} AND ${revisionColumn} = ${revision})`);
            try {
                await db.$executeRaw(sql.sql`
                    UPDATE ${identifier('DeploymentVersion')}
                    SET ${lastAsked} = CASE WHEN ${dayIsDue} THEN ${day} ELSE ${lastAsked} END,
                        ${askerMask} = ${askerMask} | ${askerBit}
                    WHERE ${identifier('environmentId')} = ${environmentId}
                      AND (${dayIsDue} OR (${askerMask} & ${askerBit}) <> ${askerBit})
                      AND (${sql.join(matches, ' OR ')})
                `);
            } catch {
                log({ module: 'deploymentVersion', errorCode: 'deployment_version_last_asked_write_failed' });
            }
        }
    }
    return { ...(visitorId ? { visitorId } : {}), versions };
}

export function readDeploymentVersionAudienceChoices(tx: Tx, environmentId: string) {
    return tx.deploymentVersionAudienceGroup.findMany({
        where: { environmentId }, select: { id: true, name: true }, orderBy: { id: 'asc' },
    });
}

export async function rememberDeploymentVersionAudienceGroups(environmentId: string, groups: DeploymentVersionAudienceFactsV1['groups']) {
    if (groups.length === 0) return;
    const named = new Map(groups.map(({ id, name }) => [id, name]));
    const due: [string, string][] = [];
    for (const entries of portableQueryChunks({ values: [...named], bindingsPerValue: 1, fixedBindings: 1 })) {
        const retained = new Map((await db.deploymentVersionAudienceGroup.findMany({
            where: { environmentId, id: { in: entries.map(([id]) => id) } }, select: { id: true, name: true },
        })).map(group => [group.id, group.name]));
        for (const [id, name] of entries) {
            if (retained.get(id) !== name) due.push([id, name]);
        }
    }
    if (due.length === 0) return;
    const { sql, identifier, mysql } = storageSql();
    const env = identifier('environmentId'), id = identifier('id'), name = identifier('name');
    for (const chunk of portableQueryChunks({ values: due, bindingsPerValue: 3 })) {
        const values = chunk.map(([groupId, groupName]) => sql.sql`(${environmentId}, ${groupId}, ${groupName})`);
        const changed = mysql
            ? sql.sql`ON DUPLICATE KEY UPDATE ${name} = VALUES(${name})`
            : sql.sql`ON CONFLICT (${env}, ${id}) DO UPDATE SET ${name} = excluded.${name}
                WHERE ${identifier('DeploymentVersionAudienceGroup')}.${name} <> excluded.${name}`;
        await db.$executeRaw(sql.sql`INSERT INTO ${identifier('DeploymentVersionAudienceGroup')} (${env}, ${id}, ${name})
            VALUES ${sql.join(values, ', ')} ${changed}`);
    }
}

export async function explainDeploymentVersionInTx(tx: Tx, environmentId: string,
    input: z.infer<typeof DeploymentVersionExplanationInputV1Schema>, nowMs = Date.now()) {
    const row = await tx.deploymentVersion.findUnique({
        where: { environmentId_key: { environmentId, key: input.key } }, select: { key: true, revision: true, serving: true },
    });
    if (!row) return deploymentFailure('deployment_unavailable', { phase: 'deployment.version.explain', causeKind: 'not_found' });
    const serving = DeploymentVersionServingV1Schema.safeParse(row.serving);
    if (!serving.success) return deploymentFailure('deployment_content_unavailable');
    const requested = [...new Set(input.groupIds)];
    const namesById = new Map<string, string>();
    for (const ids of portableQueryChunks({ values: requested, bindingsPerValue: 1, fixedBindings: 1 })) {
        const batch = await tx.deploymentVersionAudienceGroup.findMany({
            where: { environmentId, id: { in: [...ids] } }, select: { id: true, name: true },
        });
        for (const { id, name } of batch) namesById.set(id, name);
    }
    const groups = projectDeploymentVersionAudienceGroupsV1(requested, namesById);
    const selected = decideDeploymentVersionV1({ ...row, serving: serving.data }, {
        path: input.path, visitorId: input.visitorId, consent: input.visitorId ? 'allowed' : 'refused', pins: [],
    }, nowMs, { team: input.team, personId: input.personId, groups });
    if (!selected) return deploymentFailure('deployment_content_unavailable');
    const { versionId, reason, groupName, revision, ruleId } = selected;
    return { versionId, reason, groupName, ...(ruleId ? { ruleId } : {}), ruleRevision: revision, ranAtMs: nowMs };
}
