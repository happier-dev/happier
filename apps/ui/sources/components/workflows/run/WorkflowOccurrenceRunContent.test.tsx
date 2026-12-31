import { MANAGED_RENTAL_OWNER_WAKE_REQUIRED } from '@happier-dev/protocol/machines/managed/managedRefusalCodeV1';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import React from 'react';
import { en as workflowEnglish } from '@/text/translations/workflowTranslations.shared';
import { AutomationOccurrenceKeyV1Schema } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HOSTED_DATA_VIEW_RESULT_PATH_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { FOLDER_FILE_ARRIVED_EVENT_REF_V1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { formatHappierDataBytes } from '@happier-dev/plugin-ui/presentation';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { createAutomationRunFixture, createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { materializeWorkflowAcceptedSnapshotV1, sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowFinalResultStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1, WorkflowProgressEnvelopeV1Schema, WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { AutomationSourceSelectorIdV1Schema} from '@happier-dev/protocol/automations/automationEventJsonBoundsV1';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';
import { buildServiceCheckHref } from '@/components/projects/deployments/deploymentNavigation';
import { AutomationTriggerIdSchema} from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY, AutomationV3RunDetailSchema, type AutomationV3RunDetail, type AutomationV3RunListItem } from '@happier-dev/protocol/automations/automationApiV3';
import { createCanonicalJsonSigningInput} from '@happier-dev/protocol/crypto/canonicalJson';
import { buildAutomationPluginEventOccurrenceEvidenceV1, deriveAutomationOccurrenceKeyV1, type AutomationPluginEventOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { materializeAutomationRunExecutionRecipeV1, serializeAutomationRunExecutionRecipeV1} from '@happier-dev/protocol/automations/automationRunExecutionRecipeV1';
import { sealAutomationRunResultStoredEnvelopeV1} from '@happier-dev/protocol/automations/automationReplyHandoffStoredContent';
import { sealAutomationRunFailureDetailStoredEnvelopeV1} from '@happier-dev/protocol/automations/automationRunFailureDetailStoredContent';
import { installAutomationScreensCommonModuleMocks } from '@/components/automations/screens/automationScreensTestHelpers';
import type { WorkspaceNavigationContextValue } from '@/components/appShell/workspace/WorkspaceNavigationContext';
import type { IModal } from '@/modal';

import type { WorkflowEventPresentation } from '../events/useWorkflowEventPresentation';

const routeParamsState = vi.hoisted(() => ({ id: 'a1', runId: 'run-1', serverId: undefined as string | undefined,
    target: 'occurrence' as 'occurrence' | 'managed', invocationId: undefined as string | undefined }));
const routerPushSpy = vi.hoisted(() => vi.fn());
const routerReplaceSpy = vi.hoisted(() => vi.fn());
const modalConfirmSpy = vi.hoisted(() => vi.fn(async () => false));
const modalAlertSpy = vi.hoisted(() => vi.fn<IModal['alert']>());
const harness = createHomeGovernanceHarness();
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
const RUN_HOME_IDENTITY = 'srv_run_detail';
let serverId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;
const detailPath = (automationId: string, runId: string) =>
    `/v3/automations/${automationId}/runs/${runId}?${AUTOMATION_V3_RUN_DETAIL_MANAGED_RENTAL_WAKE_HOLD_QUERY}=1`;
const DETAIL_PATH = detailPath('a1', 'run-1');
const LIST_PATH = '/v3/automations/a1/runs?limit=20';

installAutomationScreensCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        const expoRouterMock = createExpoRouterMock({
            params: () => ({ ...routeParamsState, ...(routeParamsState.target === 'occurrence' ? { automationId: routeParamsState.id } : {}) }),
            router: { push: routerPushSpy, replace: routerReplaceSpy },
        });
        return {
            ...expoRouterMock.module,
            Stack: {
                Screen: (props: any) => React.createElement('StackScreen', props),
            },
        };
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        return createModalModuleMock({
            renderCustomModals: true,
            settleTransientConfirmations: false,
            spies: {
                alert: modalAlertSpy,
                confirm: modalConfirmSpy,
                prompt: vi.fn(),
            },
        }).module;
    },
    text: {
        translate: (key: string, params?: Record<string, unknown>) => {
            if (key === 'workflows.problem.preExecution.profileUnavailable') return workflowEnglish.problem.preExecution.profileUnavailable;
            if (key === 'workflows.problem.preExecution.settingUnreadable') return `${key}: ${String(params?.place)}`;
            if (key === 'workflows.bi.savedQueryRevision') return workflowEnglish.bi.savedQueryRevision({ revision: Number(params?.revision) });
            if (key === 'runs.runLabel') return `run ${String(params?.runId ?? '')}`;
            if (key === 'workflows.run.outcomeLine') return `${String(params?.word ?? '')} — ${String(params?.sentence ?? '')}`;
            if (key === 'automations.detail.runMeta.scheduled') return 'Scheduled';
            if (key === 'automations.detail.runMeta.occurred') return 'Occurred';
            if (key === 'automations.detail.runMeta.invoked') return 'Invoked';
            if (key === 'automations.detail.runMeta.admitted') return `Admitted: ${String(params?.time ?? '')}`;
            if (key === 'automations.detail.runMeta.causeTitle') return 'Cause';
            if (key === 'automations.detail.runMeta.cause.pluginEvent') return 'Event';
            if (key === 'automations.detail.runMeta.cause.schedule') return 'Scheduled';
            if (key === 'automations.detail.runMeta.cause.manual') return 'Manual';
            if (key === 'automations.detail.runMeta.cause.conversation') return 'Conversation';
            if (key === 'automations.detail.runMeta.cause.sessionLifecycle') return 'Session turn completed';
            if (key === 'automations.pluralEditor.lifecycleEvent.parentTurnCompleted') return 'Turn completed successfully';
            if (key === 'automations.pluralEditor.lifecyclePolicy.currentTurn') return 'Current turn only';
            if (key === 'automations.list.event') return `Event: ${String(params?.eventId ?? '')}`;
            if (key === 'automations.detail.runMeta.triggerIdentityTitle') return 'Trigger identity';
            if (key === 'automations.detail.runMeta.triggerIdentity') return `${String(params?.id ?? '')} · revision ${String(params?.revision ?? '')}`;
            if (key === 'automations.detail.runMeta.triggerRetired') return 'Trigger retired';
            if (key === 'automations.detail.runMeta.triggerRetiredSubtitle') return 'The immutable cause remains available.';
            if (key === 'automations.detail.trigger.sourceSession') return 'Source session';
            if (key === 'automations.detail.trigger.sourceTurn') return 'Exact source turn';
            if (key === 'automations.detail.runMeta.occurrenceTitle') return 'Occurrence';
            if (key === 'automations.detail.runMeta.sourceTitle') return 'Observation source';
            if (key === 'automations.detail.runMeta.eventReferenceTitle') return 'Event reference';
            if (key === 'automations.detail.runMeta.updated') return `Updated: ${String(params?.time ?? '')}`;
            if (key === 'automations.detail.runMeta.error') return `Error: ${String(params?.message ?? '')}`;
            if (key === 'automations.detail.runMeta.attemptTitle') return 'Attempt';
            if (key === 'automations.detail.runMeta.attempt') return `Attempt ${String(params?.attempt ?? '')}`;
            if (key === 'automations.detail.runMeta.claimedByTitle') return 'Claimed by';
            if (key === 'automations.detail.runMeta.claimedAt') return `Claimed: ${String(params?.time ?? '')}`;
            if (key === 'automations.detail.runMeta.leaseExpires') return `Claim lease expires: ${String(params?.time ?? '')}`;
            if (key === 'automations.detail.runMeta.dispatchTitle') return 'Execution dispatch';
            if (key === 'automations.detail.runMeta.dispatchAttempt') return `Dispatch attempt ${String(params?.attempt ?? '')}`;
            if (key === 'automations.detail.runMeta.dispatchState.retryWaiting') return 'Waiting to retry';
            if (key === 'automations.detail.runMeta.dispatchState.outcomeUnknown') return 'Outcome unknown';
            if (key === 'automations.detail.runMeta.dispatchState.settled') return 'Settled';
            if (key === 'automations.detail.runMeta.replyHandoffTitle') return 'Reply handoff';
            if (key === 'automations.detail.runMeta.replyHandoffAttempt') return `Handoff attempt ${String(params?.attempt ?? '')}`;
            if (key === 'automations.detail.runMeta.replyHandoffDue') return `Next handoff attempt: ${String(params?.time ?? '')}`;
            if (key === 'automations.detail.runMeta.replyHandoffState.awaitingResult') return 'Awaiting result';
            if (key === 'automations.detail.runMeta.state.queued') return 'Queued';
            if (key === 'automations.detail.runMeta.state.claimed') return 'Claimed';
            if (key === 'automations.detail.runMeta.state.running') return 'Running';
            if (key === 'automations.detail.runMeta.state.succeeded') return 'Succeeded';
            if (key === 'automations.detail.runMeta.state.failed') return 'Failed';
            if (key === 'automations.detail.runMeta.state.cancelled') return 'Cancelled';
            if (key === 'automations.detail.runMeta.state.expired') return 'Expired';
            if (key === 'automations.detail.runMeta.state.dispatch_failed') return 'Dispatch failed';
            if (key === 'automations.detail.runMeta.state.skipped') return 'Skipped';
            if (key === 'automations.detail.runMeta.state.missed') return 'Missed';
            if (key === 'automations.detail.runMeta.state.outcome_uncertain') return 'Outcome uncertain';
            if (key === 'automations.detail.runDetail.title') return 'Admitted details';
            if (key === 'automations.detail.runDetail.recipe') return 'Admitted recipe';
            if (key === 'automations.detail.runDetail.templateVersion') return 'Template version';
            if (key === 'automations.detail.runDetail.event') return 'Event';
            if (key === 'automations.detail.runDetail.sourceInstance') return 'Source instance';
            if (key === 'automations.detail.runDetail.filter') return 'Filter';
            if (key === 'automations.detail.runDetail.filterMatched') return 'Matched';
            if (key === 'automations.detail.runDetail.payload') return 'Payload';
            if (key === 'automations.detail.runDetail.target') return 'Frozen target';
            if (key === 'automations.detail.runDetail.existingSession') return `Existing session: ${String(params?.sessionId ?? '')}`;
            if (key === 'automations.detail.runDetail.prompt') return 'Frozen prompt';
            if (key === 'automations.detail.runDetail.result') return 'Final result';
            if (key === 'automations.detail.runDetail.resultAbsent') return 'No final result was recorded.';
            if (key === 'automations.detail.runDetail.failureDetail') return 'Failure detail';
            if (key === 'automations.detail.runDetail.failureDetailAbsent') return 'No private failure detail was recorded.';
            if (key === 'automations.detail.runDetail.currentnessUnavailable') return 'Private Run detail is temporarily unavailable while account encryption changes.';
            if (key === 'automations.detail.runDetail.materialUnavailable') return 'This device does not have the current Account encryption key.';
            if (key === 'automations.detail.runDetail.modeMismatch') return 'Retained private detail uses a different Account encryption mode.';
            if (key === 'automations.detail.runDetail.contentInvalid') return 'Retained private detail is invalid.';
            if (key === 'automations.detail.runDetail.invalidTemplate') return 'The admitted template was invalid. This Run will not dispatch or retry.';
            if (key === 'executionRuns.details.timestamps.started') return 'Started';
            if (key === 'executionRuns.details.timestamps.finished') return 'Finished';
            if (key === 'runs.openSession') return 'Open session';
            if (key === 'automations.detail.runDetail.outcomeUnknown') return 'Dispatch outcome is unknown. Happier will not dispatch the frozen target again.';
            if (key === 'automations.detail.runMeta.nativeExecutionTitle') return 'Native execution';
            if (key === 'automations.detail.runMeta.nativeExecutionCall') return `Call ${String(params?.callId ?? '')}`;
            if (key === 'automations.detail.runMeta.nativeExecutionSidechain') return `Sidechain ${String(params?.sidechainId ?? '')}`;
            if (key === 'automations.detail.runMeta.historyTitle') return 'What happened';
            if (key === 'automations.detail.runMeta.historyEvent.run_started') return 'Started running';
            if (key === 'automations.detail.runMeta.historyEvent.run_outcome_uncertain') return 'Outcome became uncertain';
            if (key === 'automations.detail.runMeta.historyEvent.unknown') return 'Lifecycle change';
            if (key === 'automations.detail.runMeta.historyReason.cancelled_after_dispatch_permitted') {
                return 'Cancelled after the external execution had already been permitted';
            }
            if (key === 'automations.detail.runMeta.historyReason.cancelled_while_running') {
                return 'Cancelled while the assigned machine could still have been executing';
            }
            if (key === 'automations.detail.cancelRunConfirmTitle') return 'Cancel Run?';
            if (key === 'automations.detail.cancelRunConfirmMessage') return 'This stops the Run when possible.';
            if (key === 'automations.detail.cancelRunConfirmButton') return 'Cancel Run';
            if (key === 'cloudComputers.runComputerKeptUntil') return `Kept until ${String(params?.time ?? '')}`;
            return key;
        },
    },
    storage: async (importOriginal) => await importOriginal(),
    unistyles: async () => {
        const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
        return createUnistylesMock();
    },
});


vi.mock('@/components/ui/lists/ItemList', () => ({
    ItemList: (props: any) => React.createElement('ItemList', props, props.children),
}));

vi.mock('@/components/ui/lists/ItemGroup', () => ({
    ItemGroup: (props: any) => React.createElement('ItemGroup', props, props.children),
}));

vi.mock('@/components/ui/lists/Item', () => ({
    Item: (props: any) => React.createElement(
        'Item',
        props,
        React.createElement('Text', null, props.title),
        props.subtitle ? React.createElement('Text', null, props.subtitle) : null,
        props.detail ? React.createElement('Text', null, props.detail) : null,
        props.rightElement ?? null,
    ),
}));

vi.mock('@/components/ui/layout/layout', () => ({
    layout: { maxWidth: 1000 },
    useLayoutMaxWidth: () => 1000,
    useLayoutMaxWidthStyle: () => ({ maxWidth: 1000 }),
}));

vi.mock('@/components/ui/feedback/ActivitySpinner', async () => {
    const { iconMatchedSpinnerSize } = await import('@happier-dev/plugin-ui/presentation');
    return {
        iconMatchedSpinnerSize,
        ActivitySpinner: (props: any) => React.createElement('ActivitySpinner', props),
    };
});


function run(overrides: Partial<AutomationV3RunListItem> = {}) {
    return createAutomationRunFixture({ automationId: 'a1', state: 'failed', attempt: 1,
        errorCode: 'executor_unavailable', executionDispatchState: 'settled', executionAttempt: 1,
        createdAt: 10, updatedAt: 11, ...overrides });
}

function detail(row: AutomationV3RunListItem, overrides: Partial<AutomationV3RunDetail> = {}) {
    return AutomationV3RunDetailSchema.parse({ ...row, triggerEvidenceEnvelope: null,
        executionInputEnvelope: null, resultEnvelope: null, errorDetailEnvelope: null,
        legacySummaryCiphertext: null, executionNativeRunId: null, executionNativeCallId: null,
        executionNativeSidechainId: null, events: [], ...overrides });
}

/** Producer-owned codecs create stored bytes; the screen opens them through real Sync. */
function privateDetail(row = run(), prefix = 'The admitted issue', observation?: Readonly<{
    eventRef: { pluginId: string; localId: string }; sourceInstanceId: string; payload: AutomationPluginEventOccurrenceEvidenceV1['payload'];
}>) {
    const evidence = { v: 1 as const, kind: 'pluginEvent' as const,
        eventRef: observation?.eventRef ?? { pluginId: 'happier.scm.github', localId: 'pull-request-opened-v1' },
        sourceSelectorId: AutomationSourceSelectorIdV1Schema.parse('11111111-1111-4111-8111-111111111111'), occurrenceId: 'occurrence-1',
        occurredAt: 10, payload: observation?.payload ?? { issue: { number: 42 } },
        sourceInstanceId: observation?.sourceInstanceId ?? 'repository-acme-example',
        sourceContractVersion: 1, observationReceivedAt: 11, filter: { version: 1 as const, result: 'matched' as const } };
    const triggerId = AutomationTriggerIdSchema.parse('trigger-1');
    const cause = { kind: 'trigger' as const, triggerId, triggerRevision: 3,
        triggerKind: 'pluginEvent' as const, occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId,
            evidence: { v: evidence.v, kind: evidence.kind, eventRef: evidence.eventRef,
                sourceSelectorId: evidence.sourceSelectorId, occurrenceId: evidence.occurrenceId,
                occurredAt: evidence.occurredAt, payload: evidence.payload } }),
        occurredAt: 10, evidence: { eventRef: evidence.eventRef, sourceSelectorId: evidence.sourceSelectorId } };
    const recipe = serializeAutomationRunExecutionRecipeV1({ v: 1, templateVersion: 4,
        template: { t: 'plain', v: { v: 1, prompt: prefix + ' private recipe' } },
        triggerEvidence: { t: 'plain', v: evidence },
        target: { kind: 'existingSession', sessionId: 'session-private-target' }, assignmentMachineIds: [] });
    if (recipe.kind !== 'available') throw new Error('Invalid producer recipe fixture');
    return detail({ ...row, triggerId, cause }, {
        executionInputEnvelope: recipe.serialized,
        triggerEvidenceEnvelope: createCanonicalJsonSigningInput({ t: 'plain', v: evidence }),
        resultEnvelope: JSON.stringify(sealAutomationRunResultStoredEnvelopeV1({ mode: 'plain',
            correspondence: { accountId: 'account-a', automationId: row.automationId, runId: row.id },
            result: { v: 1, kind: 'text', text: prefix + ' private result' } })),
        errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({ mode: 'plain',
            correspondence: { automationId: row.automationId, runId: row.id }, detail: prefix + ' private failure' })),
    });
}

async function createPullRequestOccurrence() {
    const { buildAutomationConversationOccurrenceEvidenceV1 } = await import('@happier-dev/protocol/automations/automationOccurrenceV1');
    const triggerId = AutomationTriggerIdSchema.parse('pr-comment-trigger');
    // The daemon seals this evidence, pull request included; the immutable cause names only the trigger.
    const evidence = buildAutomationConversationOccurrenceEvidenceV1({ accountMode: 'plain', bindingId: 'binding-1',
        occurrenceId: 'github:comment:1', occurredAt: 10,
        caller: { pluginId: 'happier.channels', contributionLocalId: 'provider/observation-ingest-v1', machineId: 'machine-a' },
        sender: { principalId: 'github:user:7' }, text: '@happier review this', resultDelivery: { kind: 'none' },
        hostEvidence: { sessionId: 'session-1', triggerId, triggerRevision: 0, triggerKind: 'prComment',
            bindingId: 'binding-1', pullRequest: { repository: 'acme/widgets', number: 7 },
            observationActorPrincipalId: 'github:user:7', actor: { principalId: 'github:user:7', repositoryWriteAccess: true } } });
    const cause = { kind: 'conversation' as const, triggerId, occurredAt: 10, occurrenceKey: deriveAutomationOccurrenceKeyV1(evidence) };
    return { triggerId, evidence, cause };
}

async function cache(rows: AutomationV3RunListItem[]) {
    const { storage } = await import('@/sync/domains/state/storage');
    await act(async () => { await storage.getState().setAutomationRuns('a1', rows, null); });
}
async function open(row: AutomationV3RunListItem | null = run()) {
    await cache(row ? [row] : []);
    const { WorkflowRunScreen } = await import('../screens/WorkflowRunScreen');
    const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
    const { ModalProvider } = await import('@/modal');
    const { AccountNoticeInvestigationBoundary } = await import('@/hooks/inbox/AccountNoticeInvestigationProvider');
    return renderScreen(<AppPaneProvider><ModalProvider><AccountNoticeInvestigationBoundary>
        <WorkflowRunScreen />
    </AccountNoticeInvestigationBoundary></ModalProvider></AppPaneProvider>);
}
async function seedWorkflowSummary(row: AutomationV3RunListItem & Required<Pick<AutomationV3RunListItem, 'workflowRunState'>>, revision = 1) {
    const run = createWorkflowRunSummaryFixture({ id: row.id, ownerAccountId: 'account-a', machineId: 'machine-a',
        origin: { kind: 'automation', automationId: row.automationId }, state: row.workflowRunState, errorCode: row.errorCode,
        workflowCustodyState: 'settled', revision });
    const { storage } = await import('@/sync/domains/state/storage');
    const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
    await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(run)], storage.getState().profileScope));
    return run;
}
async function respond(row: AutomationV3RunListItem, overrides: Partial<AutomationV3RunDetail> = {}) {
    harness.answer(serverId, DETAIL_PATH, { body: detail(row, overrides) });
    const screen = await open(row);
    await waitForHomeGovernance(() => expect(screen.findAllByProps({ title: 'Admitted recipe' }).length).toBeGreaterThan(0));
    return screen;
}

async function seedHostedViewOccurrence(errorCode: string, viewKind: 'saved SQL' | 'native Analytics' = 'saved SQL') {
    const { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } =
        await import('@happier-dev/protocol/storage/artifactStoredContent');
    const { deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
    const { AnalyticsViewDefinitionInputV1Schema, encodeAnalyticsViewArtifact, SavedDatabaseQueryRefV1Schema } =
        await import('@happier-dev/database-protocol/v1');
    const artifactId = '11c490a5-79b2-4c64-be98-5fae7ad9e093';
    const hostedDataViewId = 'hosted-revenue';
    const view = AnalyticsViewDefinitionInputV1Schema.parse(viewKind === 'saved SQL' ? { title: 'Revenue by day',
        source: { kind: 'database-query', savedQuery: SavedDatabaseQueryRefV1Schema.parse({
            ownerAccountId: 'account-a', rowId: 'query-revenue', revision: 1,
        }) }, presentation: { kind: 'table' }, parameters: [{ type: 'text', value: 'settled' }] } : {
        title: 'Revenue by day',
        source: { kind: 'product-analytics', query: { operation: 'trend', input: { serverId: RUN_HOME_IDENTITY,
            environmentId: 'analytics-environment', since: 0, until: 3_600_000, bucketMs: 3_600_000 } } },
        presentation: { kind: 'chart', measure: 'events' },
    });
    const { header, body } = encodeAnalyticsViewArtifact({ ...view, hostedDataViewId });
    const response = await harness.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
        id: artifactId, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, kind: deriveArtifactStoredKindV1(header),
        header: encodePlainArtifactStoredContent(header), body: encodePlainArtifactStoredContent({ body }),
    }) });
    expect(response?.ok).toBe(true);
    const row = run({ errorCode });
    harness.answer(serverId, DETAIL_PATH, { body: detail(row, { hostedDataViewRun: true, hostedDataViewArtifactId: artifactId }) });
    return { row, artifactId, hostedDataViewId, view };
}

async function connectAccount(accountId: string,
    configureSocket?: Parameters<typeof restoreServerAccountForTest>[0]['configureSocket']) {
    const restored = await restoreServerAccountForTest({ serverUrl: 'https://run-detail.test', accountId,
        serverIdentityId: RUN_HOME_IDENTITY, credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }) },
        additionalRequestOrigins: ['https://run-detail-b.test'], request: harness.request, configureSocket });
    connection = restored;
    const { storage } = await import('@/sync/domains/state/storage');
    await waitForHomeGovernance(() => expect(storage.getState().profileScope).toEqual({ serverId: restored.serverId, accountId }));
}

// Compile the real Sync graph during collection; each test still restores its
// singleton bridge and isolates the Account/store through the canonical harness.
await loadSyncSingletonForTests();
await import('../screens/WorkflowRunScreen');
const { WorkspaceProvider } = await import('@/components/appShell/workspace/WorkspaceProvider');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');

describe('canonical Run page occurrence target', () => {
    beforeEach(async () => {
        await harness.reset();
        await loadSyncSingletonForTests();
        serverId = await harness.addHome({ name: 'Run detail', serverUrl: 'https://run-detail.test', accountId: 'account-a',
            serverIdentityId: RUN_HOME_IDENTITY, currentAccount: true });
        await connectAccount('account-a');
        routeParamsState.id = 'a1';
        routeParamsState.runId = 'run-1';
        routeParamsState.serverId = undefined;
        routeParamsState.target = 'occurrence';
        routeParamsState.invocationId = undefined;
        routerPushSpy.mockReset();
        routerReplaceSpy.mockReset();
        modalConfirmSpy.mockReset();
        modalAlertSpy.mockReset();
        modalConfirmSpy.mockResolvedValue(false);
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        const { tryWriteServerEnabledBitInPlace} = await import('@happier-dev/protocol/features/serverEnabledBit');
        const features = createRootLayoutFeaturesResponse();
        tryWriteServerEnabledBitInPlace(features, 'automations', true);
        tryWriteServerEnabledBitInPlace(features, 'workflows', true);
        harness.answer(serverId, '/v1/features', { body: features });
        harness.answer(serverId, '/v1/features/authenticated', { body: features });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });
        harness.answer(serverId, DETAIL_PATH, { body: detail(run()) });
        harness.answer(serverId, LIST_PATH, { body: { runs: [], nextCursor: null } });
        const { storage } = await import('@/sync/domains/state/storage');
        storage.setState({ machines: {}, machineListByServerId: {}, workflowRunsById: {}, automationRunIdsByAutomationId: {} });
        await harness.setActionPolicy(serverId, ['workflow.run.cancel', 'automation.run.reply_handoff.retry', 'automation.run.result.redeliver'], 'ui', 'allowed');
    });
    afterEach(async () => {
        await connection?.dispose();
        connection = null;
        await harness.reset();
    });

    it('surfaces lifecycle times and keeps the produced Session reachable', async () => {
        const screen = await respond(run({ state: 'succeeded', startedAt: 20, finishedAt: 30, errorCode: null, producedSessionId: 'session-produced-1' }));
        expect(screen.getTextContent()).toContain('Started');
        expect(screen.getTextContent()).toContain('Finished');
        const finished = screen.findAll(node => node.props.title === 'Finished' && node.props.detail !== undefined)[0]!;
        expect(finished.props.detail).toBe(formatAsOfTime(30));
        screen.pressByTestId('automation-run-detail-produced-session');
        expect(routerPushSpy).toHaveBeenCalledWith(expect.stringContaining('/session/session-produced-1'));
    });

    it('opens the exact hosted Data View result only when requested', async () => {
        const row = run({ state: 'succeeded' });
        const path = HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', row.id);
        await harness.setActionPolicy(serverId, [HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1], 'ui', 'allowed');
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, { hostedDataViewRun: true }) });
        harness.answer(serverId, path, { body: { ok: true, runId: row.id, viewId: 'view-1',
            viewRevision: 3, sourceKind: 'analytics_view', rowCount: 1,
            projection: { values: [{ date: '2026-12-01', value: 42 }] } } });
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-open')).toBeTruthy());
        expect(harness.requestsFor(path)).toHaveLength(0);
        await act(async () => screen.pressByTestId('hosted-data-view-result-open'));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('2026-12-01'));
        expect(harness.requestsFor(path)).toHaveLength(1);
    });

    it('says how many rows a shortened hosted table shows', async () => {
        const row = run({ state: 'succeeded' });
        const path = HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', row.id);
        await harness.setActionPolicy(serverId, [HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1], 'ui', 'allowed');
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, { hostedDataViewRun: true }) });
        harness.answer(serverId, path, { body: { ok: true, runId: row.id, viewId: 'view-1',
            viewRevision: 3, sourceKind: 'database_query', rowCount: 2, projection: {
                columns: [{ name: 'item', nativeType: 'TEXT', semanticType: 'text' }],
                rows: ['first', 'second'].map(value => ({ cells: [{ type: 'text', value }] })),
                completeness: { complete: false, reason: 'response_envelope' } } } });
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-open')).toBeTruthy());
        await act(async () => screen.pressByTestId('hosted-data-view-result-open'));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.bi.resultFirstRows'));
        expect(screen.getTextContent()).not.toContain('workflows.bi.resultIncomplete');
    });

    it('offers renewal of an unsigned hosted occurrence in the installed app and says so on the web', async () => {
        const { Platform } = await import('react-native');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        try {
            const { row, artifactId } = await seedHostedViewOccurrence('data_view_rearm_required');
            const screen = await open(row);
            await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renew')?.props)
                .toMatchObject({ subtitle: 'workflows.bi.hostedResultNeedsRearm', onPress: expect.any(Function) }));
            // A browser holds no broker signer: it says where to renew instead of offering a button.
            Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
            await screen.pressByTestIdAsync('hosted-data-view-result-open');
            await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renew')?.props.subtitle)
                .toBe('workflows.bi.hostedBrokerSignerUnavailable'));
            expect(screen.findByTestId('hosted-data-view-result-renew')?.props.onPress).toBeUndefined();
            expect(harness.requests.some(request => request.method !== 'GET' && request.path === `/v1/artifacts/${artifactId}`)).toBe(false);
            expect(harness.requests.some(request => request.method === 'PUT' && request.path.split('?')[0] === '/v3/automations/a1')).toBe(false);
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it.each(['broker_credential_replaced', 'broker_credential_withdrawn'])(
    'offers Cloud renewal from the existing report Run for a typed %s failure', async code => {
        const { Platform } = await import('react-native');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        try {
            const { row } = await seedHostedViewOccurrence(code);
            const screen = await open(row);
            await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renew')?.props.onPress)
                .toEqual(expect.any(Function)));
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it('says how to go on after a changed View where an alert or digest can never be renewed', async () => {
        const { row, artifactId } = await seedHostedViewOccurrence('data_view_revision_invalidated');
        const { createWorkflowAutomationDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: 'a1', revision: 3, triggerId: 'c0aecc53-6cca-4a2d-b103-f3d0947abedf' });
        harness.answer(serverId, 'GET /v3/automations/a1', { body: { ...definition, hostedDataViewArtifactId: artifactId,
            observationOnly: { kind: 'observationOnly', templateVersion: 3 }, hostedDataViewDeliveryReview: { kind: 'view_changed' } } });
        await harness.setActionPolicy(serverId, ['workflow.trigger.list'], 'ui', 'allowed');
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.bi.hostedResultCreateAgain'));
        expect(screen.findByTestId('hosted-data-view-result-renew')).toBeNull();
    });

    it('says how to go on when the Cloud access of a View can\'t be renewed', async () => {
        const { Platform } = await import('react-native');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        try {
            const { row, artifactId } = await seedHostedViewOccurrence('data_view_rearm_required');
            const { createWorkflowAutomationDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
            const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: 'a1', revision: 3, triggerId: 'c0aecc53-6cca-4a2d-b103-f3d0947abedf' });
            harness.answer(serverId, 'GET /v3/automations/a1', { body: { ...definition, hostedDataViewArtifactId: artifactId,
                observationOnly: { kind: 'observationOnly', templateVersion: 3 }, hostedDataViewDeliveryReview: { kind: 'unavailable' } } });
            await harness.setActionPolicy(serverId, ['workflow.trigger.list'], 'ui', 'allowed');
            const screen = await open(row);
            await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renew')).toBeTruthy());
            await screen.pressByTestIdAsync('hosted-data-view-result-renew');
            await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renew')?.props.subtitle)
                .toBe('workflows.bi.hostedResultNeedsNewView'));
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it.each([
        { name: 'active alert', series: { kind: 'alert', seasonality: 'weekday' }, resume: null },
        { name: 'due one-shot digest', series: { kind: 'digest' }, resume: 'once' },
        { name: 'due cron digest', series: { kind: 'digest' }, resume: 'cron' },
        { name: 'interval digest', series: { kind: 'digest' }, resume: 'interval' },
        { name: 'interval digest with a stale Home preview', series: { kind: 'digest' }, resume: 'interval', stalePreview: true },
        { name: 'one-shot digest with rejected enable', series: { kind: 'digest' }, resume: 'once', rejectEnable: true },
    ] as const)(
        'renews $name through the strict schedule contract while preserving the reviewed series', async scenario => {
        const { resume, series } = scenario;
        const rejectEnable = 'rejectEnable' in scenario;
        const stalePreview = 'stalePreview' in scenario;
        const { Platform } = await import('react-native');
        const { Modal } = await import('@/modal');
        const { Encryption } = await import('@/sync/encryption/encryption');
        const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
        const { encodeAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
        const { createWorkflowAutomationDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { encodeBase64, decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { deriveAccountMlDsa65PublicKey, verifyAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const { PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, PrivateBrokerDataViewEnrollmentPackageV1Schema,
            SignedPrivateBrokerDataViewArmV1Schema, createPrivateBrokerDataViewArmSigningInputV1 } =
            await import('@happier-dev/protocol/dataViews/privateBrokerDataViewV1');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        try {
            const { row, artifactId, hostedDataViewId, view } = await seedHostedViewOccurrence('data_view_rearm_required', 'native Analytics');
            const artifact = harness.artifacts(serverId).read(artifactId);
            if (!artifact) throw new Error('Expected the seeded View');
            const accountId = 'account-a';
            const secret = new Uint8Array(32).fill(38);
            const signingKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(secret));
            const wrappingKey = await createXWingDraft11Recipient(new Uint8Array(32).fill(50));
            const enrollment = PrivateBrokerDataViewEnrollmentPackageV1Schema.parse({
                v: 1, binding: { homeId: RUN_HOME_IDENTITY, accountId, brokerId: 'private-broker', tenantId: 'tenant', projectId: 'team-project-source',
                    resourceId: 'broker:analytics-environment', resourceRevision: 1 },
                target: { kind: 'analytics_view', environmentId: 'analytics-environment' },
                accountSigningPublicKey: encodeBase64(signingKey, 'base64url'),
                wrappingKey: { keyId: 'broker-key', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') }, proofLifetimeMs: 30_000,
            });
            const encryption = await Encryption.create(secret);
            const dataKey = ArtifactEncryption.generateDataEncryptionKey();
            const codec = new ArtifactEncryption(dataKey);
            const { header, body } = encodeAnalyticsViewArtifact({ ...view, ...(series.kind === 'alert' ? { hostedDataViewId } : {}) });
            harness.artifacts(serverId).replaceStoredRow({ ...artifact, encryptionMode: 'e2ee',
                header: await codec.encryptHeader(header), body: await codec.encryptBody({ body }),
                dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' }), 'base64'),
            });
            await connection?.dispose();
            connection = null;
            harness.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 0 } });
            harness.answer(serverId, '/v1/account/encryption/currentness', { body: createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
            connection = await restoreServerAccountForTest({ serverUrl: 'https://run-detail.test', serverIdentityId: RUN_HOME_IDENTITY,
                accountId, credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                    secret: encodeBase64(secret, 'base64url') }, request: harness.request });
            const triggerId = 'c0aecc53-6cca-4a2d-b103-f3d0947abedf';
            const { executionRecipe: _recipe, ...definition } = createWorkflowAutomationDetailFixture({ id: 'a1', revision: 3, triggerId });
            const paused = resume !== null;
            const dueAt = Date.now() - 1_000;
            const nextActiveRunAt = dueAt + 86_400_000;
            const resumedSchedule = resume === 'cron'
                ? { kind: 'cron', scheduleExpr: '0,15,30,45 * * * *', everyMs: null, timezone: 'UTC' } as const
                : resume === 'interval'
                    ? { kind: 'interval', everyMs: 900_000, scheduleExpr: null, timezone: null } as const
                    : { kind: 'once', scheduledAt: dueAt } as const;
            const resumedAt = resume === 'cron' ? Math.ceil(dueAt / 900_000) * 900_000
                : resume === 'interval' ? dueAt + 900_000 : dueAt;
            const incumbent = { ...definition, enabled: !paused,
                observationOnly: { kind: 'observationOnly', templateVersion: 3 }, hostedDataViewArtifactId: artifactId,
                hostedDataViewDeliveryReview: { kind: 'delivery', target: { dataViewId: hostedDataViewId, revision: 1 }, series },
                triggers: definition.triggers.map(trigger => ({ ...trigger, ...(paused ? { schedule: resumedSchedule } : {}),
                    enabled: !paused, nextRunAt: paused ? null : nextActiveRunAt })),
            };
            const incumbentTrigger = incumbent.triggers[0];
            if (incumbentTrigger?.kind !== 'schedule') throw new Error('Expected the incumbent schedule');
            let home = incumbent;
            harness.answer(serverId, 'GET /v3/automations/a1', { select: () => ({ body: home }) });
            harness.answer(serverId, 'POST /v3/automations/query', { body: {
                status: 'ready', nextRunAt: stalePreview ? dueAt - 86_400_000 : resumedAt,
            } });
            const reconciliations: unknown[] = [];
            const signedRequests: unknown[] = [];
            const armsAtDueAdmission: unknown[] = [];
            const intervalArmReceived = createDeferred<void>();
            const acceptIntervalArm = createDeferred<void>();
            harness.answer(serverId, 'PUT /v3/automations/a1', { select: input => {
                reconciliations.push(input);
                const { enabled } = input as { enabled: boolean };
                // Home can immediately admit the due occurrence when this write enables it.
                if (paused && enabled) {
                    armsAtDueAdmission.push(signedRequests.at(-1));
                    if (rejectEnable) return { status: 409, body: { error: 'currentness_conflict' } };
                }
                const templateVersion = home.templateVersion + 1;
                home = { ...home, enabled, templateVersion, observationOnly: { kind: 'observationOnly', templateVersion },
                    triggers: home.triggers.map(trigger => ({ ...trigger, enabled, revision: trigger.revision + 1,
                        nextRunAt: enabled ? (paused ? resumedAt : nextActiveRunAt) : null })) };
                return { body: home };
            } });
            harness.answer(serverId, `POST ${PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1}`, { select: async input => {
                if (resume === 'interval' && !stalePreview) {
                    intervalArmReceived.resolve();
                    await acceptIntervalArm.promise;
                }
                signedRequests.push(input);
                return { body: { ok: true } };
            } });
            await harness.setActionPolicy(serverId, ['workflow.trigger.list', 'workflow.trigger.update', 'artifact.get'], 'ui', 'allowed');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected installed Account scope');
            if (!paused && enrollment.target.kind === 'analytics_view') {
                const { retainHostedDataViewBrokerEnrollment } = await import('@/sync/domains/workflows/hostedDataViewBroker');
                retainHostedDataViewBrokerEnrollment(accountLifetime, artifactId, { automationId: 'a1', triggerId, triggerRevision: 1 },
                    { ...enrollment, binding: { ...enrollment.binding, projectId: 'previous-project-source', resourceId: 'broker:old-analytics-environment' } });
            }
            vi.mocked(Modal.prompt).mockResolvedValueOnce(JSON.stringify(enrollment));
            const screen = await open(row);
            let reenabled: Promise<unknown> | undefined;
            if (paused) {
                const { newHostedDataViewAutomationDraft, renewHostedDataViewAutomation } = await import('@/sync/domains/workflows/hostedDataViewAutomation');
                reenabled = renewHostedDataViewAutomation({ automationId: 'a1', artifactId, triggerId },
                    newHostedDataViewAutomationDraft(artifactId), { accountLifetime, signal: new AbortController().signal }, true);
                void reenabled.catch(() => {});
            } else {
                await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renew')).toBeTruthy());
                // Renewal waits for the terms dialog that the next steps accept.
                act(() => screen.pressByTestId('hosted-data-view-result-renew'));
            }
            if (stalePreview) {
                await expect(reenabled).rejects.toMatchObject({ rawCode: 'hosted_data_view_schedule_start_past' });
                expect(screen.findByTestId('hosted-terms-accept')).toBeNull();
                expect(home.enabled).toBe(false);
                expect(signedRequests).toEqual([]);
                return;
            }
            await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-terms-accept')).toBeTruthy());
            expect(signedRequests).toEqual([]);
            await screen.pressByTestIdAsync('hosted-terms-accept');
            await screen.pressByTestIdAsync('hosted-terms-continue');
            if (resume === 'interval') {
                await intervalArmReceived.promise;
                try {
                    expect(home.enabled).toBe(false);
                } finally {
                    acceptIntervalArm.resolve();
                }
            }
            if (reenabled && rejectEnable) await expect(reenabled).rejects.toMatchObject({ rawCode: 'currentness_conflict' });
            else if (reenabled) await expect(reenabled).resolves.toBe(true);
            else await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-renewed')).toBeTruthy());
            expect(reconciliations).toContainEqual(expect.objectContaining({ enabled: true,
                cloudDataView: { dataViewId: hostedDataViewId, revision: 1 },
                triggers: [expect.objectContaining({ triggerId, ...(paused ? { enabled: true } : {}),
                    trigger: { kind: 'schedule', schedule: incumbentTrigger.schedule,
                        overlapPolicy: incumbentTrigger.overlapPolicy, advanceRevision: true } })],
            }));
            const signed = SignedPrivateBrokerDataViewArmV1Schema.parse(signedRequests[0]);
            const armedRevision = signed.request.operation === 'dataView.arm' ? signed.request.triggerRevision : null;
            if (paused) {
                expect(armsAtDueAdmission).toEqual([expect.objectContaining({ request: expect.objectContaining({
                    triggerId, triggerRevision: armedRevision, schedule: resumedSchedule, startsAt: resumedAt,
                }) })]);
            }
            if (resume === 'interval' || resume === 'cron') {
                expect(reconciliations.at(-1)).toMatchObject({ enabled: true, triggers: [
                    { triggerId, intervalStartsAt: resumedAt },
                ] });
            }
            if (rejectEnable) {
                expect(home.enabled).toBe(false);
                expect(home.triggers[0]?.revision).toBe(armedRevision);
                expect(signedRequests.at(-1)).toMatchObject({ request: {
                    operation: 'dataView.disarm', automationId: 'a1', triggerId, triggerRevision: armedRevision,
                } });
            } else {
                expect(armedRevision).toBe(home.triggers[0]?.revision);
            }
            expect(signed.request).toMatchObject({ operation: 'dataView.arm', automationId: 'a1', triggerId,
                projectId: enrollment.binding.projectId, dataViewId: hostedDataViewId, dataViewRevision: 1, series, source: { kind: 'analytics_view',
                    definition: { operation: 'trend', input: { environmentId: 'analytics-environment' } } } });
            await expect(verifyAccountMlDsa65(createPrivateBrokerDataViewArmSigningInputV1(signed.request),
                decodeBase64(signed.signature, 'base64url'), signingKey)).resolves.toBe(true);
            expect(harness.requests.some(request => request.method === 'PUT' && request.path.split('?')[0] === '/v3/automations/a1')).toBe(true);
            expect(harness.requests.some(request => request.method !== 'GET' && request.path === `/v1/artifacts/${artifactId}`)).toBe(false);
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it.each(['AppShell projection', 'Machine fallback', 'declined review'] as const)(
        'publishes the Analytics Views result from the reviewed app parent (%s)', async placement => {
            const { Platform } = await import('react-native');
            const { ModalProvider } = await import('@/modal');
            const { HAPPIER_CLOUD_TERMS_VERSION } = await import('@happier-dev/protocol/auth/hostedTermsAcceptance');
            const { AUTHORITY_CEILING_HEADER_V1 } = await import('@happier-dev/protocol/actions/invocationAuthority');
            const { ACTION_INVOKE_ACTION_ID_V1 } = await import('@happier-dev/protocol/actions/actionIds');
            const { ActionInvokeInputSchema } = await import('@happier-dev/protocol/actions/actionInvokeInput');
            const { projectActionExecutionObservation, projectActionObservationInput } =
                await import('@happier-dev/protocol/actions/executor/approvalResults');
            const { ActionExecuteResultSchema } = await import('@happier-dev/protocol/actions/actionExecutionResult');
            const { ANALYTICS_VIEW_ACTION_IDS } = await import('@happier-dev/protocol/artifacts/artifactActionIdsV1');
            const { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailSchema } =
                await import('@happier-dev/protocol/automations/automationApiV3');
            const { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HostedDataViewPublishInputV1Schema } =
                await import('@happier-dev/protocol/dataViews/hostedDataViewActionsV1');
            const { PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, SignedPrivateBrokerDataViewArmV1Schema } =
                await import('@happier-dev/protocol/dataViews/privateBrokerDataViewV1');
            const { PluginProjectionV2Schema } = await import('@happier-dev/protocol/daemon/contributionRegistryProjection');
            const { PluginMachineExecutionOriginV1Schema } =
                await import('@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1');
            const { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityMaterializationsReadActionOutputV1Schema,
                PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } =
                await import('@happier-dev/protocol/plugins/availability');
            const { encodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
            const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
            const { buildQualifiedPluginContributionKey } = await import('@happier-dev/protocol/plugins/contribution-identity');
            const { formatQualifiedPluginActionId } = await import('@happier-dev/protocol/plugins/actions/qualifiedActionId');
            const { ingestPluginManifestV2 } = await import('@happier-dev/protocol/plugins/manifest');
            const { RPC_METHODS, RPC_ERROR_CODES } = await import('@happier-dev/protocol/rpc');
            const { SOCKET_RPC_EVENTS } = await import('@happier-dev/protocol/socketRpc');
            const { createPluginTestkit } = await import('@happier-dev/plugin-sdk/testing');
            const { isPluginError, PluginError } = await import('@happier-dev/plugin-sdk/errors');
            const { plugin } = await import('@happier-dev/plugins-analytics-views/manifest');
            const { encodeAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
            const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
            const { resolveCurrentContributedAction } = await import('@/components/appShell/currentUiContext/contributedActionInvocation');
            const { normalizePluginUiProjection } = await import('@/sync/domains/plugins/ui/projection');
            const { unionPluginUiProjections } = await import('@/sync/domains/plugins/ui/projectionUnion');
            const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
            const { configureConnectedServerSocketBoundary } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
            const { answerExternalActionAccountForHome } = await import('@/dev/testkit/harness/externalActionAccountHttpBoundary');
            const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
            const { createHydratedPlainMachineFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
            const { createWorkflowAutomationTriggerDetailFixture } = await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
            const { newHostedDataViewAutomationDraft, renewHostedDataViewAutomation, saveHostedDataViewAutomation } = await import('@/sync/domains/workflows/hostedDataViewAutomation');
            const { resolvePlainHostedDataViewBrokerPublicKey } = await import('@/sync/domains/workflows/hostedDataViewBroker');
            const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
            const identity = { pluginId: plugin.manifest.id, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent };
            const key = buildQualifiedPluginContributionKey(identity);
            const manifest = ingestPluginManifestV2(plugin.manifest);
            if (!manifest.ok) throw new Error('Expected the actual Analytics Views declaration');
            const declarations = [identity.localId, ANALYTICS_VIEW_ACTION_IDS.update]
                .map(id => manifest.manifest.contributes.actions.find(action => action.id === id)!);
            const machineId = 'analytics-view-authoring';
            const executionOrigin = PluginMachineExecutionOriginV1Schema.parse({ serverIdentityId: RUN_HOME_IDENTITY,
                sourceRef: { machineId, pluginId: identity.pluginId,
                    sourceCustody: { kind: 'development', registeredRootId: 'analytics-views-fixture' } },
            });
            const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1, actionsById: Object.fromEntries(declarations.map(declaration =>
                [buildQualifiedPluginContributionKey({ pluginId: identity.pluginId, localId: declaration.id }), {
                    id: declaration.id, pluginId: identity.pluginId, occurrenceId: 'views-current', available: true,
                    title: declaration.title, scopes: declaration.scopes, surfaces: declaration.surfaces,
                    execution: declaration.execution, dangerLevel: declaration.dangerLevel, personOnly: declaration.personOnly,
                    confirmation: declaration.confirmation, executionOrigin },
            ])), installedPackagesById: { [identity.pluginId]: {
                id: identity.pluginId, displayName: 'Analytics Views', version: plugin.manifest.version, enabled: true,
                source: { kind: 'localPath', locator: identity.pluginId },
            } } });
            const committed = unionPluginUiProjections([{ machineId, serverId, serverIdentityId: RUN_HOME_IDENTITY,
                phase: 'current', interactionEnabled: true, projection: normalizePluginUiProjection(projection, 'ios') }],
                new Map([[identity.pluginId, executionOrigin]])).pluginUiProjection;
            const readProjection = () => placement === 'Machine fallback' ? null : committed;
            const resolution = resolveCurrentContributedAction(readProjection, identity);
            if (placement === 'Machine fallback') expect(resolution).toBeNull();
            else expect(resolution).toMatchObject({ kind: 'machine', origin: { machineId } });
            const releaseProjection = publishCommittedAppShellPluginUiProjection(readProjection);
            harness.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.materializations.read']}`, {
                body: PluginAvailabilityMaterializationsReadActionOutputV1Schema.parse({
                    availabilityCursor: 0, inventoryComplete: true, snapshots: [], releases: [],
                }),
            });
            harness.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list']}`, {
                select: raw => {
                    const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(raw);
                    const pluginIds = input.pluginIds ?? input.knownPluginIds ?? [];
                    return { body: PluginAvailabilityIntentsListActionOutputV1Schema.parse({
                        availabilityCursor: 0, pluginIds, failedPluginIds: [],
                        intentReads: pluginIds.map(pluginId => ({ pluginId, response: {
                            availabilityCursor: 0, hostingCapability: { enabled: false }, intent: null,
                            release: null, packageAssets: [], uiArtifacts: [],
                        } })),
                    }) };
                },
            });
            // Install the responder before Home restoration so the retained SDK socket
            // and the on-demand scoped RPC socket both see the addressed Machine.
            await connection?.dispose();
            const projectionRequests: string[] = [];
            await connectAccount('account-a', socket => {
                configureConnectedServerSocketBoundary(socket);
                socket.emitWithAck = async (event, request) => {
                    if (event === SOCKET_RPC_EVENTS.CALL && request?.method === machineId + ':' + RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) {
                        projectionRequests.push(request.method);
                        return { ok: true, result: { protocolVersion: 1, projection } };
                    }
                    if (event === SOCKET_RPC_EVENTS.CALL && request?.method === machineId + ':' + RPC_METHODS.DAEMON_PLUGIN_ACTION_SCHEMAS_READ) {
                        const declaration = declarations[0]!;
                        return { ok: true, result: { ok: true, inputSchema: declaration.inputSchema, outputSchema: declaration.resultSchema } };
                    }
                    return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
                };
            });
            const lifetime = captureActiveServerAccountScopeLifetime();
            if (!lifetime) throw new Error('Expected the installed app sign-in');
            const { accountId } = lifetime.scope;
            const token = createAccountTokenForTests(accountId, { currentAccount: true });
            const { artifactId, hostedDataViewId, view } = await seedHostedViewOccurrence('data_view_rearm_required', 'native Analytics');
            const artifact = { ...encodeAnalyticsViewArtifact({ ...view, hostedDataViewId }), artifactId, ownerAccountId: accountId,
                access: 'owner', publicAudience: 'none', revision: { headerVersion: 1, bodyVersion: 1 }, seq: 1, createdAt: 1, updatedAt: 1 };
            const effects: string[] = [];
            let publishedRevision = 0;
            let stoppedRevision = 0;
            let preparedResult: unknown;
            const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
            Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
            const kit = await createPluginTestkit({ manifest: plugin.manifest, module: plugin });
            const screen = await renderScreen(<ModalProvider />);
            try {
                const boundary = await answerExternalActionAccountForHome(harness, serverId, {
                    machineId, tokenEpoch: 0, actionId: ACTION_INVOKE_ACTION_ID_V1,
                    execute: async (value, { invocation, target, authorization }) => {
                        expect(target).toEqual({ kind: 'machine', machineId });
                        expect(authorization.binding.accountId).toBe(accountId);
                        expect(invocation).toMatchObject({ surface: 'ui', authority: 'present_user',
                            caller: { kind: 'host' }, presentUserConfirmation: { actionId: ACTION_INVOKE_ACTION_ID_V1 } });
                        const action = ActionInvokeInputSchema.parse(value);
                        if ('localId' in action.action && action.action.localId === ANALYTICS_VIEW_ACTION_IDS.update) {
                            effects.push('View rewritten');
                            artifact.revision.bodyVersion += 1;
                            return { artifactId, revision: { ...artifact.revision }, executableChanged: false };
                        }
                        expect(action.action).toEqual(identity);
                        effects.push('reviewed invocation');
                        const unavailable = () => { throw new Error('Unexpected plugin Action boundary'); };
                        const execute = async (id: string) => {
                            if (id === 'artifact.get') return { artifact };
                            if (id === 'dataViews.hosted.publish') {
                                effects.push('plugin publication');
                                throw new PluginError({ code: 'present_user_required' });
                            }
                            return unavailable();
                        };
                        const actionInput = action.input;
                        if (actionInput === undefined) throw new Error('Expected the reviewed Action input');
                        try {
                            preparedResult = await kit.invokeAction(identity.localId, actionInput, {
                                requesterAccount: { accountId }, authority: 'present_user', surface: 'ui',
                                services: { actions: {
                                    execute: execute as import('@happier-dev/plugin-sdk/actions').ActionsService['execute'],
                                    observe: unavailable, executeAdmittedTargetedOperation: unavailable,
                                    observeAdmittedTargetedOperation: unavailable, executeWithExecutionOrigin: unavailable,
                                    executeAdmittedTargetedOperationWithExecutionOrigin: unavailable,
                                } },
                            });
                            const publication = HostedDataViewPublishInputV1Schema.parse(
                                typeof preparedResult === 'object' && preparedResult !== null
                                    ? Reflect.get(preparedResult, 'publication') : undefined);
                            expect(publication.sourceJson).toBeTruthy();
                            expect(projectActionObservationInput(ACTION_INVOKE_ACTION_ID_V1, action)).toEqual({ action: identity });
                            expect(projectActionExecutionObservation(ACTION_INVOKE_ACTION_ID_V1, {
                                ok: true, result: preparedResult,
                            }, action)).toEqual({ ok: true, result: { redacted: true } });
                            return preparedResult;
                        } catch (error) {
                            if (!isPluginError(error)) throw error;
                            return { ok: false, errorCode: error.code, error: error.code };
                        }
                    },
                    failure: value => {
                        const outcome = ActionExecuteResultSchema.safeParse(value);
                        return outcome.success && !outcome.data.ok ? outcome.data : null;
                    },
                });
                await publishMachineInventoryForTest(lifetime.scope, [createHydratedPlainMachineFixture({ id: machineId, accountId,
                    machine: { activeAt: Date.now(), access: boundary.machine.access, installationId: boundary.machine.installationId,
                        installationPublicKey: boundary.machine.installationPublicKey },
                })]);
                await harness.setActionPolicy(serverId, [
                    'artifact.get', ACTION_INVOKE_ACTION_ID_V1, formatQualifiedPluginActionId(identity), 'workflow.trigger.add',
                ], 'ui', 'allowed');
                harness.answer(serverId, 'POST ' + HOSTED_DATA_VIEW_PUBLISH_PATH_V1, { select: (input, request) => {
                    expect(new Headers(request.init?.headers).get('authorization')).toBe('Bearer ' + token);
                    expect(new Headers(request.init?.headers).get(AUTHORITY_CEILING_HEADER_V1)).toBeNull();
                    const publication = HostedDataViewPublishInputV1Schema.parse(input);
                    expect(publication).toEqual(typeof preparedResult === 'object' && preparedResult !== null
                        ? Reflect.get(preparedResult, 'publication') : undefined);
                    // The Home keeps one active version per View and refuses to revive one that was stopped.
                    if (publication.viewRevision <= stoppedRevision) {
                        effects.push('refused publication');
                        return { status: 409, body: { ok: false, code: 'data_view_revision_conflict' } };
                    }
                    publishedRevision = publication.viewRevision;
                    expect(publication).toMatchObject({ id: hostedDataViewId, viewArtifactId: artifactId,
                        consent: { cloudMayReadSource: true }, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } });
                    expect(view.source.kind).toBe('product-analytics');
                    if (view.source.kind !== 'product-analytics') throw new Error('Expected the fixture Analytics View');
                    expect(JSON.parse(publication.sourceJson)).toEqual({ kind: 'analytics_view', definition: view.source.query });
                    effects.push('app publication');
                    return { body: { ok: true, id: publication.id, revision: publication.viewRevision } };
                } });
                let saved: import('@happier-dev/protocol/automations/automationApiV3').AutomationDefinitionDetail | undefined;
                harness.answer(serverId, 'POST /v3/automations', { select: raw => {
                    expect(effects.at(-1)).toBe('app publication');
                    const input = AutomationDefinitionCreateRequestSchema.parse(raw);
                    expect(input.cloudDataView).toEqual({ dataViewId: hostedDataViewId, revision: 1 });
                    const detail = AutomationDefinitionDetailSchema.parse({ id: input.automationId, name: input.name,
                        description: null, enabled: true, templateVersion: 1, observationOnly: input.observationOnly,
                        workflowDefinitionId: null, scopeSessionId: null, targetType: null, existingSessionId: null,
                        lastRunAt: null, createdAt: 1, updatedAt: 1, assignments: [], hostedDataViewArtifactId: artifactId,
                        triggers: input.triggers.map(trigger => createWorkflowAutomationTriggerDetailFixture(input.automationId, trigger, 0)),
                    });
                    effects.push('schedule saved');
                    saved = detail;
                    return { body: detail };
                } });
                harness.answer(serverId, 'POST ' + PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, { select: input => {
                    expect(SignedPrivateBrokerDataViewArmV1Schema.parse(input).request).toMatchObject({
                        operation: 'dataView.arm', accountId, dataViewId: hostedDataViewId, dataViewRevision: publishedRevision,
                    });
                    expect(effects.at(-1)).toBe('schedule saved');
                    effects.push('broker armed');
                    return { body: { ok: true } };
                } });
                const draft = newHostedDataViewAutomationDraft(artifactId);
                const accountSigningPublicKey = await resolvePlainHostedDataViewBrokerPublicKey({ accountLifetime: lifetime });
                if (!accountSigningPublicKey) throw new Error('Expected the fixture’s installed Plain signer');
                const wrappingKey = await createXWingDraft11Recipient(new Uint8Array(32).fill(50));
                draft.enrollment = { v: 1, binding: { homeId: RUN_HOME_IDENTITY, accountId, brokerId: 'private-broker',
                    tenantId: 'tenant', projectId: 'team-project-source', resourceId: 'broker:analytics-environment', resourceRevision: 1 },
                    target: { kind: 'analytics_view', environmentId: 'analytics-environment' }, accountSigningPublicKey,
                    wrappingKey: { keyId: 'broker-key', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') }, proofLifetimeMs: 30_000 };
                const saving = saveHostedDataViewAutomation(draft,
                    { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } }, lifetime);
                // Install rejection handling before interacting with the asynchronous Terms modal.
                const settled = saving.then(value => ({ value }), error => ({ error }));
                await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-terms-continue')).toBeTruthy());
                expect(effects).toEqual([]);
                if (placement === 'declined review') {
                    await screen.pressByTestIdAsync('hosted-terms-cancel');
                    await expect(settled).resolves.toEqual({ value: false });
                    expect(effects).toEqual([]);
                } else {
                    await screen.pressByTestIdAsync('hosted-terms-accept');
                    await screen.pressByTestIdAsync('hosted-terms-continue');
                    const outcome = await settled;
                    if ('error' in outcome && !(outcome.error instanceof WorkflowActionError
                        && outcome.error.rawCode === 'present_user_required' && effects[1] === 'plugin publication')) {
                        throw outcome.error;
                    }
                    if (placement === 'Machine fallback') {
                        expect(projectionRequests).toContain(machineId + ':' + RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE);
                    }
                    expect(effects).toEqual(['reviewed invocation', 'app publication', 'schedule saved', 'broker armed']);
                    expect(outcome).toEqual({ value: true });
                    if (placement === 'Machine fallback' || !saved) return;
                    const automationId = saved.id;
                    harness.answer(serverId, `GET /v3/automations/${automationId}`, { select: () => ({ body: {
                        ...saved, hostedDataViewDeliveryReview: { kind: 'source_only' } } }) });
                    harness.answer(serverId, `PUT /v3/automations/${automationId}`, { select: raw => {
                        const { cloudDataView } = raw as { cloudDataView?: unknown };
                        expect(cloudDataView).toEqual({ dataViewId: hostedDataViewId, revision: publishedRevision });
                        const templateVersion = saved!.templateVersion + 1;
                        saved = { ...saved!, templateVersion, observationOnly: { ...saved!.observationOnly!, templateVersion },
                            triggers: saved!.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1 })) };
                        effects.push('schedule saved');
                        return { body: saved };
                    } });
                    await harness.setActionPolicy(serverId, ['artifact.get', ACTION_INVOKE_ACTION_ID_V1, formatQualifiedPluginActionId(identity),
                        formatQualifiedPluginActionId({ pluginId: identity.pluginId, localId: ANALYTICS_VIEW_ACTION_IDS.update }),
                        'workflow.trigger.list', 'workflow.trigger.update'], 'ui', 'allowed');
                    const renew = async () => {
                        effects.length = 0;
                        const renewal = newHostedDataViewAutomationDraft(artifactId);
                        renewal.enrollment = draft.enrollment;
                        const renewing = renewHostedDataViewAutomation({ automationId, artifactId }, renewal,
                            { accountLifetime: lifetime, signal: new AbortController().signal })
                            .then(value => ({ value }), error => ({ error }));
                        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-terms-continue')).toBeTruthy());
                        await screen.pressByTestIdAsync('hosted-terms-accept');
                        await screen.pressByTestIdAsync('hosted-terms-continue');
                        expect({ effects: [...effects], outcome: await renewing }).toMatchObject({ outcome: { value: true } });
                    };
                    // Another schedule of the View already runs this version. Rewriting the View would stop it.
                    await renew();
                    expect(effects).toEqual(['reviewed invocation', 'app publication', 'schedule saved', 'broker armed']);
                    // A stopped version can't come back, so only then does the View get a new one.
                    stoppedRevision = publishedRevision;
                    await renew();
                    expect(effects).toEqual(['reviewed invocation', 'refused publication', 'View rewritten',
                        'reviewed invocation', 'app publication', 'schedule saved', 'broker armed']);
                }
            } finally {
                await screen.unmount();
                await kit.dispose();
                releaseProjection();
                Object.defineProperty(Platform, 'OS', originalPlatform);
            }
        },
    );

    it('binds the incumbent SQL alert definition from the opened View and verified Saved Query', async () => {
        const { bindHostedDataViewBrokerSource } = await import('@/sync/domains/workflows/hostedDataViewBroker');
        const { computeSavedDatabaseQueryContentDigestV1, encodeAnalyticsViewArtifact, openAnalyticsViewArtifact,
            SavedDatabaseQueryReadResultV1Schema } = await import('@happier-dev/database-protocol/v1');
        const { computePrivateBrokerDataViewSourceDigestV1 } = await import('@happier-dev/protocol/dataViews/privateBrokerDataViewV1');
        const savedQuery = { ownerAccountId: 'account-a', rowId: 'query-revenue', revision: 3 };
        const connectionRef = { ownerAccountId: 'account-a', connectionId: 'revenue-db' };
        const sql = 'SELECT day, revenue FROM daily_revenue WHERE status = $1';
        const parameters = [{ name: 'status', defaultValue: { type: 'text', value: 'settled' } }] as const;
        const contentDigest = computeSavedDatabaseQueryContentDigestV1({ connectionRef, sql, parameters: [...parameters] });
        const query = SavedDatabaseQueryReadResultV1Schema.parse({ ...savedQuery, connectionRef, sql, parameters,
            queryId: 'revenue', label: 'Revenue by day', status: 'verified', visibility: 'private', access: 'owner', contentDigest });
        const seriesMapping = { periodColumn: 'day', measureColumn: 'revenue', granularity: 'day' } as const;
        const boundParameter = { type: 'text', value: 'paid' } as const;
        const definition = encodeAnalyticsViewArtifact({ title: 'Revenue', source: { kind: 'database-query', savedQuery },
            presentation: { kind: 'table', series: seriesMapping }, parameters: [boundParameter], hostedDataViewId: 'hosted-revenue' });
        const view = openAnalyticsViewArtifact({ ...definition, artifactId: 'view-revenue', ownerAccountId: 'account-a',
            access: 'owner', publicAudience: 'none', revision: { headerVersion: 1, bodyVersion: 2 } });
        const enrollment = { v: 1, binding: { homeId: RUN_HOME_IDENTITY, accountId: 'account-a', brokerId: 'private-broker',
            tenantId: 'tenant', projectId: 'project', resourceId: 'broker:revenue-db', resourceRevision: 1 },
        target: { kind: 'database_query', engine: 'postgresql', connectionRef, savedQuery, queryContentDigest: contentDigest },
        accountSigningPublicKey: 'fixture-key', wrappingKey: { keyId: 'broker-key', publicKey: 'fixture-key' }, proofLifetimeMs: 30_000,
        } as const satisfies Parameters<typeof bindHostedDataViewBrokerSource>[1];
        const series = { kind: 'alert', seasonality: 'weekday' } as const;
        expect(bindHostedDataViewBrokerSource(view, enrollment, { savedQuery: query, series })).toEqual({
            kind: 'database_query', engine: 'postgresql', connectionRef, savedQuery,
            contentDigest: computePrivateBrokerDataViewSourceDigestV1({ statement: { sql, parameters: [boundParameter] },
                connectionRef, parameters, series: seriesMapping }),
        });
        expect(() => bindHostedDataViewBrokerSource(view, enrollment, {
            savedQuery: { ...query, sql: 'SELECT 1' }, series,
        })).toThrow('broker_scope_mismatch');
    });

    it('refuses to bind an alert to a breakdown View during arming', async () => {
        const { bindHostedDataViewBrokerSource } = await import('@/sync/domains/workflows/hostedDataViewBroker');
        const { encodeAnalyticsViewArtifact, openAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
        const enrollment = { v: 1, binding: { homeId: RUN_HOME_IDENTITY, accountId: 'account-a', brokerId: 'private-broker',
            tenantId: 'tenant', projectId: 'project', resourceId: 'broker:analytics-prod', resourceRevision: 1 },
        target: { kind: 'analytics_view', environmentId: 'analytics-prod' }, accountSigningPublicKey: 'fixture-key',
        wrappingKey: { keyId: 'broker-key', publicKey: 'fixture-key' }, proofLifetimeMs: 30_000,
        } as const satisfies Parameters<typeof bindHostedDataViewBrokerSource>[1];
        const query = { operation: 'breakdown', input: { serverId: RUN_HOME_IDENTITY, environmentId: 'analytics-prod',
            since: 0, until: 7_200_000, dimension: { kind: 'path' }, limit: 3 } } as const;
        const view = openAnalyticsViewArtifact({ ...encodeAnalyticsViewArtifact({ title: 'Top pages',
            source: { kind: 'product-analytics', query }, presentation: { kind: 'chart', measure: 'events' } }),
        artifactId: 'view-pages', ownerAccountId: 'account-a', access: 'owner', publicAudience: 'none',
        revision: { headerVersion: 1, bodyVersion: 2 } });
        expect(bindHostedDataViewBrokerSource(view, enrollment, { series: { kind: 'digest' } }))
            .toMatchObject({ kind: 'analytics_view', definition: query });
        expect(() => bindHostedDataViewBrokerSource(view, enrollment, { series: { kind: 'alert', seasonality: 'weekday' } }))
            .toThrow(expect.objectContaining({ code: 'series_unavailable' }));
    });

    it.each(['e2ee', 'plain'] as const)('sends an installed %s signature covering the concrete funnel, schedule and trigger revision', async mode => {
        const { Platform } = await import('react-native');
        const { restoreServerAccountForTest } = await import('@/dev/testkit/harness/serverAccountConnectionHarness');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { bindHostedDataViewBrokerSource, disarmHostedDataViewBrokerForArtifact,
            writeHostedDataViewBroker } = await import('@/sync/domains/workflows/hostedDataViewBroker');
        const { encodeBase64, decodeBase64 } = await import('@happier-dev/protocol/crypto/base64');
        const { deriveAccountMlDsa65PublicKey, verifyAccountMlDsa65 } = await import('@happier-dev/protocol/crypto/accountMlDsa65');
        const { deriveAccountSigningSeedV2 } = await import('@happier-dev/protocol/crypto/keyDerivation');
        const { createXWingDraft11Recipient } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        const { openAnalyticsViewArtifact, encodeAnalyticsViewArtifact } = await import('@happier-dev/database-protocol/v1');
        const { PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1, PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1, PrivateBrokerDataViewEnrollmentPackageV1Schema,
            SignedPrivateBrokerDataViewArmV1Schema, createPrivateBrokerDataViewArmSigningInputV1,
            SignedPrivateBrokerDataViewCancelV1Schema, createPrivateBrokerDataViewCancelSigningInputV1 } =
            await import('@happier-dev/protocol/dataViews/privateBrokerDataViewV1');
        const originalPlatform = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'ios' });
        const secret = new Uint8Array(32).fill(37);
        const signingKey = await deriveAccountMlDsa65PublicKey(mode === 'plain' ? secret : deriveAccountSigningSeedV2(secret));
        const wrappingKey = await createXWingDraft11Recipient(new Uint8Array(32).fill(49));
        const accountId = 'account-a';
        const projectSourceId = 'team-project-source';
        const environmentId = 'analytics-prod';
        const homeId = RUN_HOME_IDENTITY;
        const enrollment = PrivateBrokerDataViewEnrollmentPackageV1Schema.parse({
            v: 1, binding: { homeId, accountId, brokerId: 'private-broker', tenantId: 'tenant', projectId: projectSourceId,
                resourceId: 'broker:analytics-prod', resourceRevision: 1 },
            target: { kind: 'analytics_view', environmentId },
            accountSigningPublicKey: encodeBase64(signingKey, 'base64url'),
            wrappingKey: { keyId: 'broker-key', publicKey: encodeBase64(wrappingKey.publicKey, 'base64url') }, proofLifetimeMs: 30_000,
        });
        const query = { operation: 'funnel' as const, input: { serverId: homeId, environmentId,
            since: 0, until: 60_000, bucketMs: 60_000, steps: [{ event: 'signup' }, { event: 'activated' }] } };
        const definition = encodeAnalyticsViewArtifact({ title: 'Activation', source: { kind: 'product-analytics', query },
            presentation: { kind: 'chart', measure: 'conversionFromStart' } });
        const view = openAnalyticsViewArtifact({ ...definition, artifactId: 'view-activation', ownerAccountId: accountId,
            access: 'owner', publicAudience: 'none', revision: { headerVersion: 1, bodyVersion: 2 } });
        const signedBodies: unknown[] = [];
        const cancelledBodies: unknown[] = [];
        await connection?.dispose();
        connection = null;
        try {
            if (mode === 'plain') {
                const { digest } = await import('@/platform/digest');
                const { writeDeviceLocalStorageString } = await import('@/auth/storage/deviceLocalStorage');
                const scope = encodeBase64(await digest('SHA-256', new TextEncoder().encode(JSON.stringify([homeId, accountId]))), 'base64url');
                await writeDeviceLocalStorageString(`private-data-view-signer-v1.${scope}`, encodeBase64(secret, 'base64url'));
            }
            harness.answer(serverId, 'GET /v1/account/encryption', { body: { mode, updatedAt: 0 } });
            harness.answer(serverId, '/v1/account/encryption/currentness', { body: mode === 'plain'
                ? createPlainAccountEncryptionCurrentnessFixture() : createLegacyAccountEncryptionCurrentnessFixture({ secret }) });
            harness.answer(serverId, `POST ${PRIVATE_BROKER_DATA_VIEW_ARM_HTTP_PATH_V1}`, { select: input => {
                signedBodies.push(input);
                return { body: { ok: true } };
            } });
            harness.answer(serverId, `POST ${PRIVATE_BROKER_DATA_VIEW_CANCEL_HTTP_PATH_V1}`, { select: input => {
                cancelledBodies.push(input);
                return { body: { ok: true } };
            } });
            connection = await restoreServerAccountForTest({ serverUrl: 'https://run-detail.test', serverIdentityId: homeId,
                accountId, credentials: { token: createAccountTokenForTests(accountId, { currentAccount: true }),
                    ...(mode === 'plain' ? {} : { secret: encodeBase64(secret, 'base64url') }) }, request: harness.request });
            const accountLifetime = captureActiveServerAccountScopeLifetime();
            if (!accountLifetime) throw new Error('Expected the installed Account scope');
            const schedule = { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } as const;
            const source = bindHostedDataViewBrokerSource(view, enrollment);
            const trigger = { automationId: 'a1', triggerId: '8322b1f8-07e8-44ab-bbc1-4d284e41f72f', triggerRevision: 3 };
            await writeHostedDataViewBroker(enrollment, { operation: 'dataView.arm', ...trigger, dataViewId: 'view-activation',
                dataViewRevision: 2, schedule, startsAt: 60_000, source }, { accountLifetime });
            const signed = SignedPrivateBrokerDataViewArmV1Schema.parse(signedBodies[0]);
            expect(signed.request).toMatchObject({ operation: 'dataView.arm', homeId, accountId, projectId: projectSourceId, triggerRevision: 3,
                dataViewRevision: 2, schedule, source: { kind: 'analytics_view',
                    definition: { ...query, measure: 'conversionFromStart' } } });
            const signature = decodeBase64(signed.signature, 'base64url');
            await expect(verifyAccountMlDsa65(createPrivateBrokerDataViewArmSigningInputV1(signed.request), signature, signingKey))
                .resolves.toBe(true);
            if (signed.request.operation !== 'dataView.arm') throw new Error('Expected the signed schedule arm');
            const changed = { ...signed.request, triggerRevision: signed.request.triggerRevision + 1 };
            await expect(verifyAccountMlDsa65(createPrivateBrokerDataViewArmSigningInputV1(changed), signature, signingKey))
                .resolves.toBe(false);
            const { createWorkflowAutomationDetailFixture, selectWorkflowAutomationListFixture } =
                await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
            const stored = createWorkflowAutomationDetailFixture({
                id: trigger.automationId, revision: trigger.triggerRevision, triggerId: trigger.triggerId });
            harness.answer(serverId, 'POST /v3/automations/query', { select: input => {
                expect(input).toMatchObject({ hostedDataViewArtifactId: view.artifactId });
                return { body: selectWorkflowAutomationListFixture([{ ...stored, hostedDataViewArtifactId: view.artifactId,
                    triggers: stored.triggers.map(row => ({ ...row, revision: trigger.triggerRevision })) }], input) };
            } });
            await disarmHostedDataViewBrokerForArtifact(view.artifactId, { accountLifetime });
            const withdrawal = SignedPrivateBrokerDataViewCancelV1Schema.parse(cancelledBodies[0]);
            expect(withdrawal.request).toMatchObject({ ...trigger, homeId, accountId });
            await expect(verifyAccountMlDsa65(createPrivateBrokerDataViewCancelSigningInputV1(withdrawal.request),
                decodeBase64(withdrawal.signature, 'base64url'), signingKey)).resolves.toBe(true);
        } finally {
            Object.defineProperty(Platform, 'OS', originalPlatform);
        }
    });

    it('opens the preceding successful projection for the same hosted View across history pages', async () => {
        const artifactId = '11c490a5-79b2-4c64-be98-5fae7ad9e093';
        const row = run({ createdAt: 20, updatedAt: 21, errorCode: 'data_view_revision_invalidated' });
        const otherView = run({ id: 'run-other-view', state: 'succeeded', createdAt: 15, updatedAt: 16, errorCode: null });
        const previous = run({ id: 'run-before', state: 'succeeded', errorCode: null });
        const newer = run({ id: 'run-after', state: 'succeeded', createdAt: 30, updatedAt: 31, errorCode: null });
        const previousResultPath = HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', previous.id);
        const previousDetailPath = detailPath('a1', previous.id);
        await harness.setActionPolicy(serverId, [HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1], 'ui', 'allowed');
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, { hostedDataViewRun: true, hostedDataViewArtifactId: artifactId }) });
        harness.answer(serverId, LIST_PATH, { body: { runs: [newer, row, otherView], nextCursor: otherView.id } });
        const anchoredPage = `${LIST_PATH}&cursor=${row.id}`;
        const earlierPage = `${LIST_PATH}&cursor=${otherView.id}`;
        harness.answer(serverId, anchoredPage, { body: { runs: [otherView], nextCursor: otherView.id } });
        harness.answer(serverId, earlierPage, { body: { runs: [previous], nextCursor: null } });
        harness.answer(serverId, detailPath('a1', otherView.id), {
            body: detail(otherView, { hostedDataViewRun: true, hostedDataViewArtifactId: '203e8997-9715-4fad-9da2-d901c26647e0' }),
        });
        harness.answer(serverId, previousDetailPath, { body: detail(previous, { hostedDataViewRun: true, hostedDataViewArtifactId: artifactId }) });
        harness.answer(serverId, previousResultPath, { body: { ok: true, runId: previous.id, viewId: 'view-1',
            viewRevision: 3, sourceKind: 'analytics_view', rowCount: 1, projection: { values: [{ date: '2026-12-01', value: 42 }] } } });
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-open')).toBeTruthy());
        expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('hosted-data-view-result-open');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('2026-12-01'));
        expect(screen.findByTestId('hosted-data-view-result-renew')).toBeTruthy();
        expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
        expect(harness.requestsFor(anchoredPage)).toHaveLength(1);
        expect(harness.requestsFor(earlierPage)).toHaveLength(1);
        expect(harness.requestsFor(previousDetailPath)).toHaveLength(1);
        expect(harness.requestsFor(previousResultPath)).toHaveLength(1);
        expect(harness.requestsFor(HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', newer.id))).toHaveLength(0);
    });

    it('shows hosted SQL values under their returned column names', async () => {
        const row = run({ state: 'succeeded' });
        const path = HOSTED_DATA_VIEW_RESULT_PATH_V1.replace(':runId', row.id);
        await harness.setActionPolicy(serverId, [HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1], 'ui', 'allowed');
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, { hostedDataViewRun: true }) });
        harness.answer(serverId, path, { body: { ok: true, runId: row.id, viewId: 'view-1',
            viewRevision: 3, sourceRevision: 7, sourceKind: 'database_query', rowCount: 1,
            projection: { columns: ['Orders', 'Refunds', 'Returns', 'Shipping costs', 'Last column']
                .map(name => ({ name, nativeType: 'bigint', semanticType: 'integer' })),
                rows: [{ cells: ['9007199254740993', '20', '30', '40', '9007199254740995'].map(value => ({ type: 'integer', value })) }],
                completeness: { complete: true } } } });
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-open')).toBeTruthy());
        await act(async () => screen.pressByTestId('hosted-data-view-result-open'));
        await waitForHomeGovernance(() => expect(screen.findByTestId('hosted-data-view-result-table')).toBeTruthy());
        expect(screen.getTextContent()).toContain('Saved query revision 7');
        expect(screen.getTextContent()).toContain('Orders');
        expect(screen.getTextContent()).toContain('9007199254740993');
        await act(async () => screen.findByTestId('hosted-data-view-result-table')!.props.onLayout({ nativeEvent: { layout: { width: 320 } } }));
        const shown = screen.findByTestId('hosted-data-view-result-table')!.findAll(node => node.props.role === 'columnheader' || node.props.role === 'cell');
        const words = shown.map(node => node.findAll(child => typeof child.props.children === 'string').map(child => child.props.children).join(' ')).join(' ');
        expect(words).toContain('Last column');
        expect(words).toContain('9007199254740995');
    });

    it.each(['interrupted', 'waiting_for_review'] as const)('keeps cached and opened Workflow %s status truthful', async (workflowRunState) => {
        const row = { ...run({ state: 'running' }), workflowRunState };
        await seedWorkflowSummary(row);
        const pending = createDeferred<void>();
        harness.answer(serverId, DETAIL_PATH, { respondAfter: pending.promise, body: detail(row) });
        const { createWorkflowAutomationDetailFixture, selectWorkflowAutomationListFixture } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const automation = createWorkflowAutomationDetailFixture({ id: 'a1', revision: 1 });
        harness.answer(serverId, 'POST /v3/automations/query', { select: input => ({ body: selectWorkflowAutomationListFixture([automation], input) }) });
        const screen = await open(row);
        const label = workflowRunState === 'waiting_for_review' ? 'workStatus.words.waiting' : 'workflows.runState.interrupted';
        expect(screen.getTextContent()).toContain(label);
        await act(async () => pending.resolve());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(label));
        expect(screen.getTextContent()).not.toContain('automations.detail.runMeta.state.running');
    });

    it('stays in its loading state when the Home drops the Automation while the Run is still being read', async () => {
        const row = { ...run({ state: 'running' }), workflowRunState: 'interrupted' as const };
        await seedWorkflowSummary(row);
        const pending = createDeferred<void>();
        harness.answer(serverId, DETAIL_PATH, { respondAfter: pending.promise, body: detail(row) });
        // The Home lists no Automation, so its refresh releases the cached occurrence under the open page.
        const screen = await open(row);
        const { storage } = await import('@/sync/domains/state/storage');
        await waitForHomeGovernance(() => expect(Object.values(storage.getState().workflowRunsById).every(held => held.automation === null)).toBe(true));
        expect(screen.getTextContent()).not.toContain('runs.runDetails.failedToLoad');
        await act(async () => pending.resolve());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.runState.interrupted'));
    });

    it('opens Home B with the same Run ids while Home A is active, without reading A content', async () => {
        const homeB = await harness.addHome({ name: 'Another Home', serverUrl: 'https://run-detail-b.test', accountId: 'account-a', active: false, currentAccount: true });
        harness.answer(homeB, DETAIL_PATH, { body: privateDetail(run(), 'Home B') });
        harness.answer(homeB, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
        harness.answer(serverId, DETAIL_PATH, { body: privateDetail(run(), 'Home A') });
        routeParamsState.serverId = homeB;
        const screen = await open(run({ errorCode: 'home_a_cached_error' }));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Frozen prompt'));
        expect(screen.getTextContent()).toContain('Home B private recipe');
        expect(screen.getTextContent()).not.toContain('Home A private recipe');
        expect(screen.getTextContent()).not.toContain('home_a_cached_error');
        const { storage } = await import('@/sync/domains/state/storage');
        expect(storage.getState().profileScope?.serverId).toBe(connection!.serverId);
    });

    it('refuses an unknown Home instead of opening the active Home Run', async () => {
        routeParamsState.serverId = 'unknown-home';
        const screen = await open(run({ errorCode: 'home_a_cached_error' }));
        await waitForHomeGovernance(() => expect(screen.findAllByProps({ testID: 'workflow-run-unavailable' }).length > 0
            || screen.getTextContent().includes('Admitted recipe')).toBe(true));
        expect(screen.findAllByProps({ testID: 'workflow-run-unavailable' }).length).toBeGreaterThan(0);
        expect(screen.getTextContent()).not.toContain('home_a_cached_error');
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(0);
    });

    it('returns from an unknown Home to the active Home Run in the same mounted route', async () => {
        const { WorkflowRunDetailRoute } = await import('@/app/(app)/workflows/runs/[runId]');
        const { resolveCompactAppDestinations, hrefForDestinationRef } = await import('@/components/appShell/destinations/compactAppDestinationCatalog');
        const { createWorkflowRunRoute } = await import('@/sync/domains/workflows/workflowRunRoute');
        const { Platform } = await import('react-native');
        const { storage } = await import('@/sync/domains/state/storage');
        const platformDescriptor = Object.getOwnPropertyDescriptor(Platform, 'OS')!;
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        const unqualified = createWorkflowRunRoute({ kind: 'occurrence', automationId: 'a1', runId: 'run-1' });
        const location = new URL(unqualified, 'https://happier.invalid');
        const history = { state: null as unknown,
            replaceState(state: unknown, _unused: string, href?: string | URL | null) {
                history.state = state;
                if (!href) return;
                location.href = new URL(href, location.href).href;
            },
            pushState(state: unknown, unused: string, href: string) { history.replaceState(state, unused, href); },
            go() {},
        };
        const events = new EventTarget();
        vi.stubGlobal('window', { location, history, sessionStorage: { getItem: () => 'fix113-run' },
            addEventListener: events.addEventListener.bind(events), removeEventListener: events.removeEventListener.bind(events),
            dispatchEvent: events.dispatchEvent.bind(events) });
        storage.setState({ isDataReady: true });
        harness.answer(serverId, DETAIL_PATH, { body: privateDetail(run(), 'Home A') });
        const catalog = resolveCompactAppDestinations({ pages: [], builtins: { externalSessions: false, inbox: false, workflows: true, friends: false } });
        const screen = await renderScreen(<WorkspaceProvider enabled catalog={catalog}>{current => {
            const state = current.state;
            const tab = state.tabs[state.groups[state.focusedGroupId].activeTabId];
            return <>{React.createElement('WorkspaceOwner', { navigation: current })}
                <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname={hrefForDestinationRef(catalog, tab.target)!}
                    focused visible navigation={current.navigationForTab(tab.id)}><WorkflowRunDetailRoute /></DestinationInstanceHost></>;
        }}</WorkspaceProvider>);
        const navigation = () => screen.root.findByType('WorkspaceOwner').props.navigation as WorkspaceNavigationContextValue;
        try {
            expect(navigation().active).toBe(true);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Home A private recipe'));
            // The legacy redirect / hosted navigation first mirrors this canonical Run URL to Expo.
            await act(async () => { navigation().openHref(unqualified, { replace: true }); });
            const activeRequests = harness.requestsFor(DETAIL_PATH).length;
            // Expo's imperative push publishes browser history before its search-parameter hooks.
            await act(async () => { history.pushState({}, '', `${unqualified}&serverId=unknown-home`); });
            await waitForHomeGovernance(() => expect(screen.findAllByProps({ testID: 'workflows-gate-disabled' }).length).toBeGreaterThan(0));
            expect(screen.getTextContent()).not.toContain('Home A private recipe');
            expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(activeRequests);

            await act(async () => { history.pushState({}, '', unqualified); });

            expect(screen.findAllByProps({ testID: 'workflows-gate-disabled' })).toHaveLength(0);
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Home A private recipe'));
            expect(storage.getState().profileScope?.serverId).toBe(connection!.serverId);
        } finally {
            await screen.unmount();
            vi.unstubAllGlobals();
            Object.defineProperty(Platform, 'OS', platformDescriptor);
        }
    });

    it('uses the built-in exact Run cache without refreshing the root page', async () => {
        const row = privateDetail().cause;
        const screen = await respond(run({ triggerId: AutomationTriggerIdSchema.parse('trigger-1'), cause: row }));
        expect(screen.getTextContent()).toContain('Failed');
        expect(screen.getTextContent()).toContain('errors.operationFailed');
        expect(screen.getTextContent()).not.toContain('executor_unavailable');
        // The exact trigger and source wait under Technical details, not at rest (DESIGN-ACCEPT-5 NF-10).
        expect(screen.getTextContent()).not.toContain('trigger-1 · revision 3');
        const technical = screen.findByProps({ testID: 'automation-run-cause-technical' }).props.lines as readonly { label: string; value: string }[];
        expect(technical).toEqual(expect.arrayContaining([
            expect.objectContaining({ label: 'Trigger identity', value: expect.stringContaining('trigger-1 · revision 3') }),
            expect.objectContaining({ label: 'Observation source' }),
            expect.objectContaining({ value: 'happier.scm.github/pull-request-opened-v1' }),
        ]));
        // When it happened is a fact: its label, the time as the value (DESIGN-ACCEPT-6 NF-10).
        const occurred = screen.findAllByProps({ title: 'Occurred' }).find(node => typeof node.props.detail === 'string');
        expect(occurred?.props.detail).toEqual(expect.any(String));
        expect(screen.getTextContent()).not.toContain('Occurred:');
        expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
    });

    it('explains when the contributed Action cannot run at the selected placement', async () => {
        const screen = await respond(run({ errorCode: 'plugin_action_execution_placement_unavailable' }));

        expect(screen.getTextContent()).toContain('workflows.problem.preExecution.actionUnavailable');
        expect(screen.getTextContent()).not.toContain('plugin_action_execution_placement_unavailable');
    });

    it('explains when a spawned step could not read its lead Session context', async () => {
        const screen = await respond(run({ errorCode: 'context_source_unavailable' }));

        expect(screen.getTextContent()).toContain('session.startFailure.cause.context_source_unavailable');
        expect(screen.getTextContent()).not.toContain('errors.operationFailed');
    });

    it('renders retired exact-turn history from the immutable cause', async () => {
        const triggerId = AutomationTriggerIdSchema.parse('turn-trigger-retired');
        const screen = await respond(run({ triggerId, triggerRetired: true, cause: {
            kind: 'trigger', triggerId, triggerRevision: 7, triggerKind: 'sessionLifecycle',
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: {
                v: 1, kind: 'sessionLifecycle', event: 'parentTurnCompleted', occurredAt: 10,
                sourceSessionId: 'session-source', sourceTurnId: 'turn-exact',
            } }), occurredAt: 10,
            evidence: { event: 'parentTurnCompleted', sourceSessionId: 'session-source', sourceTurnId: 'turn-exact', policy: { kind: 'currentTurn' } },
        } }));
        expect(screen.getTextContent()).toContain('Trigger retired');
        expect(screen.findByProps({ title: 'Cause', detail: 'Turn completed successfully · Current turn only' })).toBeTruthy();
        expect(screen.findByProps({ title: 'Source session' }).props.copy).toBe('session-source');
        expect(screen.findByProps({ title: 'Exact source turn' }).props.copy).toBe('turn-exact');
    });

    it('retains cached status, announces failed refresh, and retries the direct read', async () => {
        harness.answer(serverId, DETAIL_PATH, { status: 503, body: { error: 'unavailable' } });
        const screen = await open();
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-detail-stale-refresh-error')).toBeTruthy());
        expect(screen.getTextContent()).toContain('Failed');
        const notice = screen.findByTestId('automation-run-detail-stale-refresh-error');
        expect(notice?.props.role).toBe('alert');
        expect(notice?.props.accessibilityLiveRegion).toBe('assertive');
        expect(screen.findAllByProps({ testID: 'automation-run-detail-load-error' })).toHaveLength(0);
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({ state: 'succeeded', updatedAt: 12 })) });
        await screen.pressByTestIdAsync('automation-run-detail-stale-refresh-retry');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Succeeded'));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(2);
    });

    it('keeps fresher direct status when Account currentness is unavailable and never paints retained bytes', async () => {
        const sealed = privateDetail(run({ updatedAt: 12, errorCode: 'workspace_unavailable' }));
        harness.answer(serverId, DETAIL_PATH, { body: sealed });
        // The Home reports a change of the Account's encryption, and reading the new state fails.
        harness.answer(serverId, '/v1/account/encryption/currentness', { status: 503, body: { error: 'unavailable' } });
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        invalidateAccountEncryptionModeCache({ serverId });
        const screen = await open();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.problem.workspaceUnavailable'));
        expect(screen.getTextContent()).toContain('Private Run detail is temporarily unavailable while account encryption changes.');
        expect(screen.getTextContent()).not.toContain('The admitted issue private');
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(sealed.executionInputEnvelope);
    });

    it('leads from a Run a Home check started to that check, instead of advice about an Event source', async () => {
        const row = privateDetail(run({ updatedAt: 12 }), 'The failed check', { eventRef: HOME_MONITOR_EVENT_REFS_V1.failed,
            sourceInstanceId: 'trigger-1', payload: { transition: 'failed' } });
        harness.answer(serverId, DETAIL_PATH, { body: row });
        const screen = await open();
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-home-check')).not.toBeNull());
        expect(screen.findAll(node => node.props.title === 'Observation source')).toHaveLength(0);
        await screen.pressByTestIdAsync('automation-run-home-check');
        expect(routerPushSpy).toHaveBeenLastCalledWith(buildServiceCheckHref({ serverId: RUN_HOME_IDENTITY, automationId: 'a1', triggerId: 'trigger-1', checkId: 'trigger-1' }));
    });

    it('opens admitted recipe, evidence, result and failure through canonical codecs and keeps them route-local', async () => {
        const sealed = privateDetail(run({ updatedAt: 12 }));
        const materialized = materializeAutomationRunExecutionRecipeV1({
            recipe: JSON.parse(sealed.executionInputEnvelope!), cause: sealed.cause, runId: sealed.id,
            accountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        if (materialized.kind !== 'available' || materialized.target.kind !== 'existingSession') {
            throw new Error('Expected canonical historical prompt materialization');
        }
        harness.answer(serverId, DETAIL_PATH, { body: sealed });
        const screen = await open();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('The admitted issue private result'));
        for (const [title, value] of [
            ['Source instance', 'repository-acme-example'], ['Payload', '{"issue":{"number":42}}'],
            ['Frozen prompt', materialized.target.prompt], ['Final result', 'The admitted issue private result'],
            ['Failure detail', 'The admitted issue private failure'],
        ]) {
            const row = screen.findByProps({ title });
            expect(row.props.copy).toBe(value);
            expect(row.props.subtitleLines).toBe(0);
            expect(row.props.mode).not.toBe('info');
        }
        const { storage } = await import('@/sync/domains/state/storage');
        expect(JSON.stringify(storage.getState().workflowRunsById)).not.toContain('The admitted issue private');
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain(sealed.executionInputEnvelope);
    });

    it('reveals the retained Workflow event body through the exact Run detail', async () => {
        const retained = privateDetail(run({ updatedAt: 12 }));
        const body = detail(retained, {
            triggerEvidenceEnvelope: retained.triggerEvidenceEnvelope,
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: retained.id },
        });
        harness.answer(serverId, DETAIL_PATH, { body });
        const { WorkflowOccurrenceRunDetails } = await import('./WorkflowOccurrenceRunContent');
        const screen = await renderScreen(<WorkflowOccurrenceRunDetails target={{
            kind: 'occurrence', automationId: body.automationId, runId: body.id,
        }} serverId={serverId} active />);
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('automation-run-event-payload.header')).toBeTruthy();
        });
        expect(screen.getTextContent()).not.toContain('{"issue":{"number":42}}');
        await screen.pressByTestIdAsync('automation-run-event-payload.header');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('{"issue":{"number":42}}'));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
    });

    it('leads to the preset when it has no room or another member’s computer creates its computers', async () => {
        const { runNamesItsPreset } = await import('./WorkflowOccurrenceRunContent');
        const { WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 } = await import('@happier-dev/protocol/workflows/workflowProgressV1');
        expect(runNamesItsPreset({ state: 'queued', errorCode: WORKFLOW_RUN_PRESET_LIMIT_WAIT_V1 })).toBe(true);
        expect(runNamesItsPreset({ state: 'failed', errorCode: 'placement_preset_managed_by_other_member' })).toBe(true);
        expect(runNamesItsPreset({ state: 'failed', errorCode: 'preset_not_found' })).toBe(false);
    });

    it.each([
        ['focused', 'found'],
        ['focused', 'refused'],
        ['addressed', 'found'],
    ] as const)('opens the preset for a preset-limited Run in its Home (%s, %s)', async (view, answer) => {
        const { AutomationDefinitionDetailSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { createWorkflowAutomationDetailFixture, selectWorkflowAutomationDetailsFixture, selectWorkflowAutomationListFixture } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { createPlainManagedMachinePresetFixture } = await import('@/dev/testkit/fixtures/machineProvisionerFixtures');
        const { createWorkflowDefinitionFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
        const { getServerProfileById, setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
        const addressedUrl = 'https://run-detail-b.test';
        const runHome = view === 'focused' ? serverId : await harness.addHome({
            name: 'Addressed preset Home', serverUrl: addressedUrl, accountId: 'account-a',
            active: false, currentAccount: true,
        });
        if (view === 'addressed') {
            const serverIdentityId = 'srv_run_detail_b';
            await setServerProfileIdentityForUrl(addressedUrl, serverIdentityId, runHome);
            harness.answer(runHome, '/v1/account/encryption/currentness', { body: createPlainAccountEncryptionCurrentnessFixture() });
            const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
            const { tryWriteServerEnabledBitInPlace } = await import('@happier-dev/protocol/features/serverEnabledBit');
            const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
            tryWriteServerEnabledBitInPlace(features, 'automations', true);
            tryWriteServerEnabledBitInPlace(features, 'workflows', true);
            harness.answer(runHome, '/v1/features', { body: features });
            harness.answer(runHome, '/v1/features/authenticated', { body: features });
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            primeServerFeaturesSnapshot({ serverId: runHome, snapshot: { status: 'ready', features } });
        }
        await harness.setActionPolicy(runHome, ['workflow.trigger.list'], 'ui', 'allowed');
        const homeId = getServerProfileById(runHome)!.serverIdentityId!;
        const preset = createPlainManagedMachinePresetFixture({ id: 'cloud', homeId, revision: 1, name: 'Cloud', owner: { kind: 'account', accountId: 'account-a' },
            launch: { provider: { pluginId: 'custom.compute', localId: 'vm' }, schemaVersion: 1, name: 'Cloud', choices: {} } });
        const fixture = createWorkflowAutomationDetailFixture({ id: 'a1', revision: 1, triggerId: 'daily' });
        const rows = [AutomationDefinitionDetailSchema.parse({ ...fixture, assignments: [], executionRecipe: { ...fixture.executionRecipe, workflow: { t: 'plain', v: {
            workspace: { directory: '~', sessionPlacement: { kind: 'preset', homeId, presetId: preset.id } }, executionTarget: { kind: 'session' },
            inlineDefinition: createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } } }) } } } })];
        harness.answer(runHome, 'POST /v3/automations/query', { select: input => ({ body: input !== null && typeof input === 'object'
            && 'details' in input && input.details === true ? selectWorkflowAutomationDetailsFixture(rows, input)
            : selectWorkflowAutomationListFixture(rows, input) }) });
        harness.answer(runHome, 'POST /v1/machines/presets/get', { body: answer === 'found' ? { kind: 'found', preset } : { kind: 'refused', code: 'permission_denied' } });
        harness.answer(runHome, DETAIL_PATH, { body: detail(run({}), { workflowRun: { recipeKind: 'workflow-v2', workflowRunId: 'run-1' } }) });
        const { WorkflowOccurrenceRunDetails } = await import('./WorkflowOccurrenceRunContent');
        const target = { kind: 'occurrence' as const, automationId: 'a1', runId: 'run-1' };
        const screen = await renderScreen(<WorkflowOccurrenceRunDetails target={target} serverId={runHome} active managedRunState="queued" showsPreset />);
        await waitForHomeGovernance(() => {
            expect(screen.findAllByProps({ title: 'Cause' }).length).toBeGreaterThan(0);
            expect(harness.requests.filter(request => request.path.split('?')[0] === '/v3/automations/query').map(request => request.serverId),
                JSON.stringify(harness.requests.map(({ serverId, path }) => [serverId, path]))).toContain(runHome);
        });
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor('/v1/machines/presets/get').map(request => request.serverId)).toEqual([runHome]);
        });
        if (answer === 'refused') return expect(screen.findByTestId('automation-run-open-preset')).toBeNull();
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-open-preset')?.props.detail).toBe('Cloud'));
        await screen.pressByTestIdAsync('automation-run-open-preset');
        expect(routerPushSpy).toHaveBeenCalledWith(`/settings/machines/presets/cloud?serverId=${homeId}`);
        if (view === 'addressed') {
            const { storage } = await import('@/sync/domains/state/storage');
            expect(storage.getState().profileScope?.serverId).toBe(connection!.serverId);
            expect(storage.getState().workflowTriggerSetsById['a1']).toBeUndefined();
        }
        await screen.update(<WorkflowOccurrenceRunDetails target={target} serverId={runHome} active managedRunState="running" />);
        expect(screen.findByTestId('automation-run-open-preset')).toBeNull();
    });

    it.each([
        ['finished', 'succeeded', {}, 60_000, true],
        ['still running', 'running', {}, 60_000, false],
        ['finished, its computer gone', 'succeeded', { allocation: 'confirmed-absent' }, 60_000, false],
        ['finished, its computer being deleted', 'succeeded', { desired: 'delete' }, 60_000, false],
        ['finished, its time over', 'succeeded', {}, -60_000, false],
        ['finished on an ordinary computer', 'succeeded', {}, null, false],
    ] as const)('says until when the computer made for a Run stays, and leads to it (%s)', async (_name, managedRunState, facts, endsIn, isSaid) => {
        const { answerHomeProvidedComputer } = await import('@/dev/testkit/fixtures/homeProvidedComputerFixture');
        const { getServerProfileById } = await import('@/sync/domains/server/serverProfiles');
        const homeId = getServerProfileById(serverId)!.serverIdentityId!;
        const read = answerHomeProvidedComputer({ homeId, custodianAccountId: 'account-a', enrollmentAccountId: 'account-a', ...facts });
        harness.answer(serverId, '/v1/machines/managed/actions/list', { body: { machines: [read] } });
        harness.answer(serverId, '/v1/machines/managed/actions/get', { body: { items: [{ managedId: read.machine.id, read }] } });
        const brokerRentalEndsAt = endsIn === null ? undefined : Date.now() + endsIn;
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({}), { ...(brokerRentalEndsAt ? { brokerRentalEndsAt } : {}),
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: 'run-1' } }) });
        const { WorkflowOccurrenceRunDetails } = await import('./WorkflowOccurrenceRunContent');
        const screen = await renderScreen(<WorkflowOccurrenceRunDetails target={{ kind: 'occurrence', automationId: 'a1', runId: 'run-1' }}
            serverId={serverId} active managedRunState={managedRunState} managedRunMachineId="guest" />);
        await waitForHomeGovernance(() => expect(screen.findAllByProps({ title: 'Cause' }).length).toBeGreaterThan(0));
        if (!isSaid) {
            await flushHookEffects();
            return expect(screen.findByTestId('automation-run-computer')).toBeNull();
        }
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-computer')?.props.detail)
            .toBe(`Kept until ${formatAsOfTime(brokerRentalEndsAt!)}`));
        await screen.pressByTestIdAsync('automation-run-computer');
        expect(routerPushSpy).toHaveBeenCalledWith(`/settings/machines/managed/cloud?serverId=${homeId}`);
    });

    it('reads the selected Event body only when its disclosure opens', async () => {
        await harness.setActionPolicy(serverId, ['workflow.run.get'], 'ui', 'allowed');
        const retained = privateDetail(run({ updatedAt: 12 }));
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId: 'account-a', runId: retained.id },
            finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Separate Workflow result' },
                producerInvocation: { recordId: 'result-invocation' } },
        }));
        const body = detail(retained, {
            resultEnvelope,
            triggerEvidenceEnvelope: retained.triggerEvidenceEnvelope,
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: retained.id },
        });
        if (body.cause.kind !== 'trigger' || body.cause.triggerKind !== 'pluginEvent') throw new Error('Expected Event cause');
        harness.answer(serverId, DETAIL_PATH, { body });
        const { WorkflowEventCarries } = await import('../events/WorkflowEventDetail');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const scope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!scope) throw new Error('Expected the active Event feed Account');
        const screen = await renderScreen(<WorkflowEventCarries automatable={false} testID="selected-event" {...{
            active: true, scope,
            presentation: {
                fact: { kind: 'pluginEvent', key: 'observed-event', coverage: 'retained' as const, cause: body.cause,
                    occurredAt: body.cause.occurredAt, automationId: body.automationId, runId: body.id, sourceRevision: body.revision },
                title: 'Repository event', subtitle: null, glyph: 'lightning', agentId: null, rowTitle: null,
                needsYou: false, lines: [], open: null, runsStarted: [],
            },
        }} />);
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('selected-event:payload.header');
        await waitForHomeGovernance(() => expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('{"issue":{"number":42}}'));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
        expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
        expect(harness.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(0);
    });

    it.each(['occurrence', 'managed'] as const)('offers repair for locked Event payloads in the addressed %s view', async view => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { AutomationStoredContentEnvelopeV1ReadSchema } = await import('@happier-dev/protocol/automations/automationStoredContentEnvelopeV1');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { default: sodium } = await import('@/encryption/libsodium.lib');
        const { WorkflowOccurrenceRunContent, WorkflowOccurrenceRunDetails } = await import('./WorkflowOccurrenceRunContent');
        const accountId = 'repair-reader';
        const device = sodium.crypto_box_seed_keypair(new Uint8Array(32).fill(4));
        const addressedHome = await harness.addHome({ name: 'Addressed Home', serverUrl: 'https://run-detail-b.test',
            accountId, active: false, accountEncryptionMode: 'e2ee', credentials: {
                token: createAccountTokenForTests(accountId, { currentAccount: true }),
                encryption: { publicKey: encodeBase64(device.publicKey), machineKey: encodeBase64(device.privateKey) },
            },
        });
        const secret = new Uint8Array(32).fill(7);
        harness.answer(addressedHome, '/v1/account/encryption/currentness', {
            body: createLegacyAccountEncryptionCurrentnessFixture({ secret }),
        });
        const retained = privateDetail();
        const envelope = AutomationStoredContentEnvelopeV1ReadSchema.parse(JSON.parse(retained.triggerEvidenceEnvelope!));
        if (envelope.t !== 'plain') throw new Error('Expected produced Event evidence');
        const ciphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'automation_trigger_evidence', material: { type: 'legacy', secret }, payload: envelope.v,
            randomBytes: length => new Uint8Array(length).fill(5),
        });
        const target = { kind: 'occurrence' as const, automationId: retained.automationId, runId: retained.id };
        const props = { target, serverId: addressedHome, active: true };
        const answer = (triggerEvidenceEnvelope: string) => harness.answer(addressedHome, DETAIL_PATH, {
            body: detail(run({ cause: retained.cause, triggerId: retained.triggerId }), { triggerEvidenceEnvelope }),
        });
        const mount = () => renderScreen(view === 'managed'
            ? <WorkflowOccurrenceRunDetails {...props} />
            : <WorkflowOccurrenceRunContent {...props} renderManagedRun={() => { throw new Error('Expected occurrence view'); }} />);

        answer(retained.triggerEvidenceEnvelope!);
        const invalid = await mount();
        await waitForHomeGovernance(() => expect(invalid.findByTestId('automation-run-event-payload.header')).toBeTruthy());
        await invalid.pressByTestIdAsync('automation-run-event-payload.header');
        await waitForHomeGovernance(() => expect(invalid.getTextContent()).toContain('Retained private detail uses a different Account encryption mode.'));
        expect(invalid.findByTestId('workflow-event-payload-relink')).toBeNull();
        await invalid.unmount();

        answer(JSON.stringify({ t: 'encrypted', c: ciphertext }));
        const locked = await mount();
        await waitForHomeGovernance(() => expect(locked.findByTestId('automation-run-event-payload.header')).toBeTruthy());
        await locked.pressByTestIdAsync('automation-run-event-payload.header');
        await waitForHomeGovernance(() => expect(locked.getTextContent()).toContain('This device does not have the current Account encryption key.'));
        await waitForHomeGovernance(() => expect(locked.findByTestId('workflow-event-payload-relink')).toBeTruthy());
        await locked.pressByTestIdAsync('workflow-event-payload-relink');
        expect(routerPushSpy).toHaveBeenLastCalledWith({ pathname: '/restore/show-qr', params: {
            serverId: addressedHome, repairAccountId: accountId,
        } });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        expect(captureActiveServerAccountScopeLifetime()?.scope.accountId).toBe('account-a');
    });

    it('links a locked Event to device repair on its exact Home and Account', async () => {
        const { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } = await import('@happier-dev/protocol/crypto/accountScopedCipher');
        const { AutomationStoredContentEnvelopeV1ReadSchema } = await import('@happier-dev/protocol/automations/automationStoredContentEnvelopeV1');
        const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
        const { createDataKeyAccountEncryptionCurrentnessFixture } = await import('@/dev/testkit/fixtures/accountEncryptionCurrentness');
        const { encodeBase64 } = await import('@/encryption/base64');
        const { default: sodium } = await import('@/encryption/libsodium.lib');
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { WorkflowEventCarries } = await import('../events/WorkflowEventDetail');
        const accountId = 'account-a';
        const secret = new Uint8Array(32).fill(7);
        const device = sodium.crypto_box_seed_keypair(new Uint8Array(32).fill(4));
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), encryption: {
            publicKey: encodeBase64(device.publicKey), machineKey: encodeBase64(device.privateKey),
        } };
        await connection?.dispose();
        connection = null;
        harness.answer(serverId, 'GET /v1/account/encryption', { body: { mode: 'e2ee', updatedAt: 0 } });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: createDataKeyAccountEncryptionCurrentnessFixture({
            machineKey: device.privateKey, publicKey: device.publicKey,
        }) });
        connection = await restoreServerAccountForTest({ serverUrl: 'https://run-detail.test', serverIdentityId: RUN_HOME_IDENTITY,
            accountId, credentials, request: harness.request });
        const scope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!scope) throw new Error('Expected the signed-in Event Account');
        const retained = privateDetail();
        const envelope = AutomationStoredContentEnvelopeV1ReadSchema.parse(JSON.parse(retained.triggerEvidenceEnvelope!));
        if (envelope.t !== 'plain' || retained.cause.kind !== 'trigger' || retained.cause.triggerKind !== 'pluginEvent') {
            throw new Error('Expected contributed Event evidence');
        }
        const ciphertext = sealAccountScopedBlobCiphertext({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            kind: 'automation_trigger_evidence', material: { type: 'legacy', secret }, payload: envelope.v,
            randomBytes: length => new Uint8Array(length).fill(5),
        });
        harness.answer(serverId, '/v1/account/encryption/currentness', { body: {
            ...createLegacyAccountEncryptionCurrentnessFixture({ secret }), version: 2, updatedAt: 2,
        } });
        invalidateAccountEncryptionModeCache({ serverId });
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({ cause: retained.cause, triggerId: retained.triggerId }), {
            triggerEvidenceEnvelope: JSON.stringify({ t: 'encrypted', c: ciphertext }),
        }) });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}>
            <WorkflowEventCarries active automatable scope={scope} testID="locked-event" presentation={{
                fact: { kind: 'pluginEvent', key: 'locked-event', coverage: 'retained', cause: retained.cause,
                    automationId: retained.automationId, runId: retained.id, occurredAt: retained.cause.occurredAt,
                    sourceRevision: retained.revision },
                title: 'Repository event', subtitle: null, glyph: 'lightning', agentId: null, rowTitle: null,
                needsYou: false, lines: [{ key: 'machine', label: 'Machine', value: 'Observing laptop' }], open: null, runsStarted: [],
            }} />
        </InjectedAuthProvider>);
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(0);
        await screen.pressByTestIdAsync('locked-event:payload.header');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('This device does not have the current Account encryption key.'));
        expect(screen.getTextContent()).toContain('Observing laptop');
        expect(screen.getTextContent()).not.toContain('{"issue":{"number":42}}');
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
        await screen.pressByTestIdAsync('workflow-event-payload-relink');
        expect(routerPushSpy).toHaveBeenCalledExactlyOnceWith({ pathname: '/restore/show-qr', params: {
            serverId: scope.serverId, repairAccountId: accountId,
        } });
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
    });

    it.each([['Folder', 'person'], ['Folder', 'agent'], ['Webhook', 'person'], ['Folder', 'retry'], ['Folder', 'blank']] as const)(
        'opens the ordinary editor from a selected %s Event for the %s with its exact disabled source', async (transport, caller) => {
        const { AutomationTriggerCreateRequestSchema } = await import('@happier-dev/protocol/automations/automationApiV3');
        const { PluginWebhookEndpointIdV1Schema } = await import('@happier-dev/protocol/plugins/webhooks/endpointV1');
        const { createWorkflowTriggerIncompleteSeed, projectWorkflowDraftIncompleteTriggers } = await import('../triggers/workflowTriggerStarts');
        const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { readWorkflowDefinitionDraftSeed } = await import('@/sync/domains/workflows/workflowDefinitionDraftSeed');
        const { useWorkflowEventIntents } = await import('../events/WorkflowEventDetail');
        const { RoundButton } = await import('@/components/ui/buttons/RoundButton');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active Event feed Account');
        const { scope } = lifetime;
        const automationId = 'a1';
        const triggerId = AutomationTriggerIdSchema.parse('selected-trigger');
        const eventRef = transport === 'Folder' ? { pluginId: 'happier.machine.services', localId: 'folder-file-arrived' }
            : { pluginId: 'happier.scm.forge.github', localId: 'automation/pull-request-lifecycle-v1' };
        const sourceInstanceId = transport === 'Folder' ? 'folder-1' : 'repository-42';
        const sourceConfig = transport === 'Folder' ? { v: 1, machineId: 'machine-1', directoryPath: '/files/inbox' }
            : { repositoryId: '42' };
        const displayLabel = transport === 'Folder' ? '/files/inbox' : 'acme/example';
        const observationTransport = transport === 'Folder'
            ? { kind: 'checkpointedPull', watcherMaterializationRef: {
                machineId: 'machine-1', pluginId: eventRef.pluginId, materializationId: 'materialization-1',
            } } as const
            : { kind: 'durablePush', webhookEndpointId: PluginWebhookEndpointIdV1Schema.parse('wh_ep_AAECAwQFBgcICQoLDA0ODw'),
                webhookRoutingSourceInstanceId: sourceInstanceId, endpointMaterializationRef: {
                    machineId: 'machine-1', pluginId: eventRef.pluginId, materializationId: 'materialization-1',
                }, setup: { kind: 'accountEndpointV1', credential: 'serverGenerated' } } as const;
        const trigger = { kind: 'pluginEvent', enabled: true, eventRef, sourceInstanceId, sourceConfig, displayLabel,
            sourceContractVersion: 1, filter: null, maximumObservationAgeMs: null, observationTransport } as const;
        const write = AutomationTriggerCreateRequestSchema.parse({ triggerId, trigger });
        const stored = createWorkflowAutomationTriggerDetailFixture(automationId, write, 1);
        if (stored.kind !== 'pluginEvent') throw new Error('Expected configured Event source');
        const detailPath = `/v3/automations/${automationId}`;
        const source = { body: {
            ...createWorkflowAutomationDetailFixture({ id: automationId, revision: 1 }), triggers: [stored],
        } };
        const recovering = caller === 'retry' || caller === 'blank';
        harness.answer(serverId, detailPath, recovering ? { status: 404, body: { error: 'automation_not_found' } } : source);
        const occurredAt = 1234;
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId: stored.sourceSelectorId,
            occurredAt, occurrenceId: 'observed-42', payload: transport === 'Folder' ? { relativePath: 'receipt.pdf', sizeBytes: 42 }
                : { number: 42 } });
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId, evidence });
        const presentation: WorkflowEventPresentation = {
            fact: { kind: 'pluginEvent', key: 'observed-plugin-event', coverage: 'retained', runId: 'run-1', automationId,
                occurredAt, sourceRevision: 1, cause: { kind: 'trigger', triggerKind: 'pluginEvent', triggerId,
                    triggerRevision: stored.revision, occurredAt, occurrenceKey, evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId } } },
            title: 'Selected Event', subtitle: null, glyph: 'lightning', agentId: null, rowTitle: null,
            needsYou: false, lines: [], open: null, runsStarted: [],
        };
        function ObservedEvent() {
            const intents = useWorkflowEventIntents(presentation, true, { scope });
            return intents.automatePluginEvent ? <RoundButton testID="automate-selected-event" title="Automate this event"
                onPress={intents.automatePluginEvent} /> : null;
        }
        if (caller === 'agent') {
            const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
            const { CurrentUiContextCommandsProvider, useCurrentUiContextComposedCommands } =
                await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
            const { usePublishCurrentUiContext } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
            const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
            const { CurrentUiContextSnapshotV1Schema } = await import('@happier-dev/protocol/plugins/ui/currentUiContext');
            function Publication() {
                const commands = useCurrentUiContextComposedCommands();
                const enrichment = React.useMemo(() => ({ commands }), [commands]);
                usePublishCurrentUiContext(enrichment);
                return null;
            }
            const screen = await renderMountedCurrentUiContext(<CurrentUiContextCommandsProvider authority={lifetime}>
                <Publication /><ObservedEvent />
            </CurrentUiContextCommandsProvider>);
            expect(harness.requestsFor(`/v3/automations/${automationId}`)).toHaveLength(0);
            const executor = createDefaultActionExecutor();
            const agent = { surface: 'agent' as const };
            const current = await executor.execute('ui.current_context.read', {}, agent);
            if (!current.ok) throw new Error('Expected the mounted Event commands');
            const command = CurrentUiContextSnapshotV1Schema.parse(current.result).commands
                .find(item => item.title === 'workflows.events.automatePluginEvent');
            if (!command) throw new Error('Expected the selected Event command');
            await act(async () => {
                expect(await executor.execute('ui.current_context.command.invoke', { commandId: command.id }, agent)).toMatchObject({ ok: true });
            });
            await screen.unmount();
            expect(await executor.execute('ui.current_context.command.invoke', { commandId: command.id }, agent)).toMatchObject({ ok: false });
        } else {
            const screen = await renderScreen(<ObservedEvent />);
            expect(harness.requestsFor(detailPath)).toHaveLength(0);
            await screen.pressByTestIdAsync('automate-selected-event');
            if (recovering) {
                await waitForHomeGovernance(() => expect(modalAlertSpy).toHaveBeenCalled());
                expect(routerPushSpy).not.toHaveBeenCalled();
                const recovery = modalAlertSpy.mock.lastCall?.[2]?.find(button => button.text === (caller === 'retry'
                    ? 'common.retry' : 'workflows.events.startBlankDraft'));
                expect(recovery?.onPress).toBeTypeOf('function');
                harness.answer(serverId, detailPath, source);
                await act(async () => { recovery?.onPress?.(); });
            }
        }
        await waitForHomeGovernance(() => expect(routerPushSpy).toHaveBeenCalledTimes(1));
        const route = routerPushSpy.mock.calls[0]?.[0];
        expect(route).toMatchObject({ pathname: '/workflows/[id]', params: { id: 'new', serverId: scope.serverId } });
        const seed = readWorkflowDefinitionDraftSeed(route.params.definitionDraftSeedId, scope);
        if (caller === 'blank') {
            expect(seed).toBeDefined();
            expect(seed?.trigger).toBeUndefined();
            expect(seed?.retainedEvent).toBeUndefined();
            expect(seed?.definition).toBeUndefined();
        } else if (observationTransport.kind === 'checkpointedPull') {
            expect(seed).toMatchObject({ trigger: { ...trigger, enabled: false } });
        } else {
            expect(seed?.trigger).toBeUndefined();
            const incomplete = createWorkflowTriggerIncompleteSeed(seed ?? undefined);
            expect(incomplete?.pending).toMatchObject([{ enabled: false, when: { value: null, eventRef }, eventEditSeed: {
                eventRef, source: { sourceInstanceId, sourceConfig }, observation: { kind: 'durablePush',
                    webhookEndpointId: observationTransport.webhookEndpointId, webhookRoutingSourceInstanceId: sourceInstanceId },
            } }]);
            if (!incomplete) throw new Error('Expected the endpoint to require setup');
            const publicDraft = projectWorkflowDraftIncompleteTriggers(incomplete);
            expect(JSON.stringify(publicDraft)).not.toContain(observationTransport.webhookEndpointId);
        }
        expect(harness.requestsFor(detailPath)).toHaveLength(caller === 'retry' ? 2 : 1);
        expect(harness.requestsFor('/v3/automations').filter(request => request.method === 'POST')).toHaveLength(0);
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(0);
    });

    it('shows a pending Event draft read and drops it when its selection changes', async () => {
        const { createWorkflowAutomationDetailFixture, createWorkflowAutomationTriggerDetailFixture } =
            await import('@/dev/testkit/harness/workflowAutomationHttpBoundary');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { useWorkflowEventIntents, WorkflowPluginEventAutomateButton } = await import('../events/WorkflowEventDetail');
        const scope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!scope) throw new Error('Expected the active Event feed Account');
        const body = privateDetail(run({ updatedAt: 12 }));
        if (body.cause.kind !== 'trigger' || body.cause.triggerKind !== 'pluginEvent') throw new Error('Expected Event cause');
        const { eventRef } = body.cause.evidence;
        const definitionRead = createDeferred<void>();
        const allowRead = createDeferred<void>();
        const trigger = createWorkflowAutomationTriggerDetailFixture(body.automationId, {
            triggerId: body.cause.triggerId, trigger: { kind: 'pluginEvent', enabled: true, eventRef,
                sourceInstanceId: 'repository-acme-example', sourceContractVersion: 1, sourceConfig: {}, displayLabel: 'Repository',
                maximumObservationAgeMs: null, filter: null, observationTransport: { kind: 'socket', watcherMaterializationRef: {
                    machineId: 'machine-1', pluginId: eventRef.pluginId, materializationId: 'repo-watcher',
                } } },
        }, body.cause.triggerRevision);
        if (trigger.kind !== 'pluginEvent') throw new Error('Expected configured Event source');
        const evidence = buildAutomationPluginEventOccurrenceEvidenceV1({ eventRef, sourceSelectorId: trigger.sourceSelectorId,
            occurredAt: body.cause.occurredAt, occurrenceId: 'repository-issue-42', payload: { number: 42 } });
        const occurrenceKey = deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence });
        const detailPath = `/v3/automations/${body.automationId}`;
        harness.answer(serverId, detailPath, { select: async () => {
            definitionRead.resolve();
            await allowRead.promise;
            return { body: { ...createWorkflowAutomationDetailFixture({ id: body.automationId, revision: body.revision }),
                triggers: [trigger] } };
        } });
        const presentation: WorkflowEventPresentation = {
            fact: { kind: 'pluginEvent', key: 'event:a', coverage: 'retained',
                cause: { ...body.cause, occurrenceKey, evidence: { eventRef, sourceSelectorId: evidence.sourceSelectorId } },
                occurredAt: body.cause.occurredAt, automationId: body.automationId, runId: body.id, sourceRevision: body.revision },
            title: 'Repository event', subtitle: null, glyph: 'lightning', agentId: null, rowTitle: null,
            needsYou: false, lines: [], open: null, runsStarted: [],
        };
        function ObservedEvent({ active }: { active: boolean }) {
            const intents = useWorkflowEventIntents(presentation, active, { scope });
            return intents.automatePluginEvent ? <WorkflowPluginEventAutomateButton testID="automate-pending-event"
                size="small" automate={intents.automatePluginEvent} /> : null;
        }
        const screen = await renderScreen(<ObservedEvent active />);
        await screen.pressByTestIdAsync('automate-pending-event');
        try {
            await definitionRead.promise;
            expect(screen.findByTestId('automate-pending-event')?.props.accessibilityState?.busy).toBe(true);
            await screen.update(<ObservedEvent active={false} />);
        } finally {
            allowRead.resolve();
        }
        await act(async () => {});
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(modalAlertSpy).not.toHaveBeenCalled();
        await screen.update(<ObservedEvent active />);
        await screen.pressByTestIdAsync('automate-pending-event');
        await waitForHomeGovernance(() => expect(routerPushSpy).toHaveBeenCalledTimes(1));
    });

    it.each([
        { home: 'focused', provider: 'GitHub' },
        { home: 'addressed', provider: 'GitHub' },
        { home: 'addressed', provider: 'Folder' },
    ] as const)('previews the edited $provider filter against the exact retained Event on the $home Home without running the Workflow', async ({ home, provider }) => {
        const { WorkflowTriggerSection } = await import('../triggers/WorkflowTriggerSection');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const { areServerProfileIdentifiersEquivalent } = await import('@/sync/domains/server/serverProfiles');
        const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
        const eventHome = home === 'addressed' ? await harness.addHome({ name: 'Another Home', serverUrl: 'https://run-detail-b.test',
            accountId: 'account-a', active: false, currentAccount: true }) : serverId;
        const addressedAccount = home === 'addressed' ? await captureLazyActionAccountContext(eventHome) : null;
        const lifetime = addressedAccount?.accountLifetime ?? captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected the active draft Account');
        expect(areServerProfileIdentifiersEquivalent(lifetime.scope.serverId, eventHome)).toBe(true);
        const folder = provider === 'Folder' ? {
            eventRef: FOLDER_FILE_ARRIVED_EVENT_REF_V1, sourceInstanceId: 'watched-folder',
            payload: { relativePath: 'selected-invoice.pdf', sizeBytes: 2400, arrivedAt: 10, sourceInstanceId: 'watched-folder' },
        } : undefined;
        const retained = privateDetail(run({ updatedAt: 12 }), undefined, folder);
        const body = detail(retained, {
            triggerEvidenceEnvelope: retained.triggerEvidenceEnvelope,
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: retained.id },
        });
        if (body.cause.kind !== 'trigger' || body.cause.triggerKind !== 'pluginEvent') throw new Error('Expected Event cause');
        const { eventRef } = body.cause.evidence;
        const source = { eventRef, sourceInstanceId: folder?.sourceInstanceId ?? 'repository-acme-example', sourceContractVersion: 1 };
        const field = folder ? '/sizeBytes' : '/issue/number';
        harness.answer(eventHome, DETAIL_PATH, { body });
        const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="observed" set={null}
            accountLifetime={lifetime} retainedEvent={{ ...source, automationId: body.automationId, runId: body.id,
                occurrenceKey: body.cause.occurrenceKey }}
            draft={{ adds: [{ clientId: 'repo', trigger: { ...source, kind: 'pluginEvent', enabled: false,
                sourceConfig: {}, displayLabel: provider, maximumObservationAgeMs: null,
                filter: { v: 1, all: [{ field, op: 'eq', value: 99 }] },
                observationTransport: { kind: folder ? 'checkpointedPull' : 'socket', watcherMaterializationRef: {
                    machineId: 'machine-1', pluginId: eventRef.pluginId, materializationId: 'repo-watcher',
                } },
            } }], updates: {}, removes: [] }}
            onChangeDraft={vi.fn()} status="ready" onRetry={vi.fn()} stepsUnsaved
            whereTarget={null} whereSummary={null} inputs={[]} />);
        try {
            expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(0);
            if (folder) expect(screen.getTextContent()).not.toContain(folder.payload.relativePath);
            await screen.pressByTestIdAsync('observed-trigger:new:repo-test');
            await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(field));
            expect(screen.getTextContent()).toContain('workflows.triggers.activity.filterRejected');
            if (folder) {
                expect(screen.getTextContent()).toContain(folder.payload.relativePath);
                expect(screen.getTextContent()).toContain(formatHappierDataBytes(folder.payload.sizeBytes, { kind: 'storage' }));
            }
            expect(harness.requestsFor(DETAIL_PATH).map(request => request.serverId)).toEqual([eventHome]);
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(0);
            expect(harness.requestsFor('/v3/automations/runs/workflow-storage')).toHaveLength(0);
        } finally {
            addressedAccount?.dispose();
        }
    });

    it.each([
        { reason: 'machine_delivery_pending', title: 'automations.detail.runDetail.waitForMachineEncryption' },
        { reason: MANAGED_RENTAL_OWNER_WAKE_REQUIRED, title: 'managedWake.ownRentalWakeRequired', ownerAccountId: 'account-a' },
        { reason: MANAGED_RENTAL_OWNER_WAKE_REQUIRED, title: 'managedWake.rentalOwnerWakeRequired', ownerAccountId: 'account-b' },
    ] as const)('keeps a Run cancellable and clears its $reason hold on the selected Machine change ($title)', async ({ reason, title, ...hold }) => {
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { storage } = await import('@/sync/domains/state/storage');
        routeParamsState.serverId = serverId;
        const machineId = 'machine-1';
        const readinessRow = 'automation-run-detail-readiness-hold';
        const queuedRun = run({ state: 'queued', errorCode: null, attempt: 0, executionDispatchState: null, executionAttempt: 0 });
        storage.getState().applyMachines([createMachineFixture({
            id: machineId, metadata: { displayName: 'Build box', host: 'build', platform: 'linux', happyCliVersion: '0.3',
                happyHomeDir: '/home/test', homeDir: '/home/test' },
        })]);
        harness.answer(serverId, DETAIL_PATH, { body: { ...detail(queuedRun),
            retainedReadinessHold: reason === MANAGED_RENTAL_OWNER_WAKE_REQUIRED
                ? { reason, ...hold, machineId } : { reason, machineId },
        } });
        const screen = await open(queuedRun);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(readinessRow)?.props).toMatchObject({
            title, detail: 'Build box',
        }));
        expect(screen.findByProps({ title: 'common.cancel' }).props.onPress).toEqual(expect.any(Function));
        if (reason === MANAGED_RENTAL_OWNER_WAKE_REQUIRED) {
            await screen.pressByTestIdAsync(readinessRow);
            expect(routerPushSpy).toHaveBeenLastCalledWith(machinePageHref({ door: 'rail', target: { machineId, serverId: RUN_HOME_IDENTITY } }));
        }
        const requestCount = harness.requestsFor(DETAIL_PATH).length;
        const publishAcknowledgement = (entityId: string) => publishHomeAccountChange(serverId, [entityId], {
            feedPageConsumed: true, changeKinds: ['machine'], automationRunsAffect: false,
        });
        await act(async () => publishAcknowledgement('unrelated-machine'));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(requestCount);

        harness.answer(serverId, DETAIL_PATH, { body: detail(queuedRun) });
        await act(async () => publishAcknowledgement(machineId));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(readinessRow)).toBeNull());
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(requestCount + 1);
        expect(screen.findByProps({ title: 'common.cancel' }).props.onPress).toEqual(expect.any(Function));
        await act(async () => publishAcknowledgement(machineId));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(requestCount + 1);
    });

    it.each(['names its Home', 'names no Home'] as const)('follows a waiting Run to its end when the link %s', async (link) => {
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        const { buildAutomationRunSummaryChangeEntityIdV1 } = await import('@happier-dev/protocol/changes');
        routeParamsState.serverId = link === 'names its Home' ? serverId : undefined;
        const readinessRow = 'automation-run-detail-readiness-hold';
        const waiting = run({ state: 'queued', errorCode: null, attempt: 0, executionDispatchState: null, executionAttempt: 0, updatedAt: 12 });
        harness.answer(serverId, DETAIL_PATH, { body: { ...detail(waiting),
            retainedReadinessHold: { reason: 'machine_delivery_pending', machineId: 'machine-1' } } });
        // The page is opened from outside, so no list has loaded this Run.
        const screen = await open(null);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(readinessRow)).toBeTruthy());
        const change = (state: 'running' | 'succeeded', updatedAt: number) => act(async () => {
            harness.answer(serverId, DETAIL_PATH, { body: detail(run({ ...waiting, state, attempt: 1, revision: updatedAt, updatedAt })) });
            publishHomeAccountChange(serverId, [buildAutomationRunSummaryChangeEntityIdV1('a1', waiting.id)], {
                feedPageConsumed: true, changeKinds: ['automation'] });
        });
        await change('running', 13);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Running'));
        expect(screen.findHostByTestId(readinessRow)).toBeNull();
        await change('succeeded', 14);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Succeeded'));
        expect(screen.getTextContent()).not.toContain('Running');
    });

    it('shows the requester’s typed failure when the occurrence never started a step', async () => {
        const row = run({ state: 'failed', errorCode: 'target_unavailable', updatedAt: 12 });
        const screen = await respond(row, {
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'plain',
                correspondence: { automationId: 'a1', runId: row.id },
                detail: 'The selected Agent cannot run in the background.',
                failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable',
                    httpStatus: null, diagnostic: { reason: 'detached_execution_unavailable' } },
            })),
        });
        await waitForHomeGovernance(() => expect(screen.findByProps({
            title: 'workflows.problem.preExecution.detachedExecutionUnavailable',
        })).toBeTruthy());
    });

    it('uses the same Preset remedy for the failed Run and its Activity entry', async () => {
        const row = run({ state: 'failed', errorCode: 'target_unavailable', updatedAt: 12 });
        const screen = await respond(row, {
            events: [{ at: 11, type: 'run_failed', machineId: null, errorCode: row.errorCode,
                executionAttempt: null, outcome: null, reason: null }],
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'plain',
                correspondence: { automationId: 'a1', runId: row.id },
                detail: 'The workflow’s selected target is unavailable.',
                failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable',
                    httpStatus: null, diagnostic: { reason: 'profile_unavailable' } },
            })),
        });
        const remedy = 'The Preset this step uses is no longer available. Open the Workflow and choose another Preset.';
        await waitForHomeGovernance(() => expect(screen.findByProps({ title: remedy })).toBeTruthy());
        expect(screen.findByProps({ title: 'automations.detail.runMeta.historyEvent.run_failed' })?.props.subtitle).toBe(remedy);
    });

    it('names whose setting stopped a scheduled start, in the failed Run and its Activity entry', async () => {
        const row = run({ state: 'failed', errorCode: 'target_unavailable', updatedAt: 12 });
        const screen = await respond(row, {
            events: [{ at: 11, type: 'run_failed', machineId: null, errorCode: row.errorCode,
                executionAttempt: null, outcome: null, reason: null }],
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'plain', correspondence: { automationId: 'a1', runId: row.id },
                detail: 'The workflow’s selected target is unavailable.',
                failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable',
                    httpStatus: null, diagnostic: { reason: 'selection_unavailable', settingSource: 'project' } },
            })),
        });
        const said = () => screen.findByProps({ title: 'automations.detail.runMeta.historyEvent.run_failed' })?.props.subtitle;
        await waitForHomeGovernance(() => expect(said()).toContain('leveledSettings.place.project'));
        expect(said()).toContain('workflows.problem.preExecution.settingUnreadable');
        expect(screen.findByProps({ title: said() })).toBeTruthy();
    });

    it('names the computer a missing Agent belongs on and opens its Agents page', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1',
            access: { custodian: { accountId: 'account-a', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' } })]);
        const row = run({ state: 'failed', errorCode: 'target_unavailable', updatedAt: 12, claimedByMachineId: 'machine-1' });
        const screen = await respond(row, {
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'plain', correspondence: { automationId: 'a1', runId: row.id }, detail: 'The selected Agent is not installed.',
                failureCause: { phase: 'workflow.trigger_admission', errorClass: 'Error', errorCode: 'target_unavailable',
                    httpStatus: null, diagnostic: { reason: 'agent_not_installed', agentId: 'opencode' } },
            })),
        });
        await waitForHomeGovernance(() => expect(screen.findByProps({ title: 'machineAgents.blockNotInstalled' })).toBeTruthy());
        await screen.pressByTestIdAsync('automation-run-agent-setup');
        const route = routerPushSpy.mock.calls.at(-1)?.[0];
        expect(JSON.stringify(route)).toContain('machine-1');
        expect(JSON.stringify(route)).toContain('agents');
    });

    it('points an older preview enrollment to the Previews settings, not to its Trigger', async () => {
        const errorCode = 'workflow_trigger_target_save_required';
        const row = run({ state: 'failed', errorCode, updatedAt: 12 });
        const screen = await respond(row, {
            errorDetailEnvelope: JSON.stringify(sealAutomationRunFailureDetailStoredEnvelopeV1({
                mode: 'plain', correspondence: { automationId: 'a1', runId: row.id }, detail: 'Change a Previews setting.',
                failureCause: { phase: 'workflow.trigger_admission.preview_source', errorClass: 'Error', errorCode, httpStatus: null },
            })),
        });
        await waitForHomeGovernance(() => expect(screen.findByProps({ title: 'errors.workflowPreviewSaveRequired' })).toBeTruthy());
    });

    it('retires Account A private detail when the same route switches to Account B and B reads fail', async () => {
        harness.answer(serverId, DETAIL_PATH, { body: privateDetail(run({ state: 'running', updatedAt: 12, errorCode: 'account-a-direct-status' }), 'Account A') });
        const screen = await open();
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Account A private result'));
        harness.answer(serverId, DETAIL_PATH, { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, LIST_PATH, { status: 503, body: { error: 'unavailable' } });
        await act(async () => {
            await harness.switchAccount(serverId, 'account-b');
            await connection?.dispose();
            await connectAccount('account-b');
        });
        const { WorkflowRunScreen } = await import('../screens/WorkflowRunScreen');
        await screen.update(<WorkflowRunScreen />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-detail-load-error')).toBeTruthy());
        expect(screen.getTextContent()).not.toContain('Account A');
        expect(screen.getTextContent()).not.toContain('account-a-direct-status');
        expect(screen.getTextContent()).not.toContain('Running');
    });

    it('distinguishes invalid templates, uncertain dispatch and retained mode mismatch', async () => {
        const screen = await respond(run({ updatedAt: 12, errorCode: 'invalid_template', executionDispatchState: 'outcomeUnknown' }), {
            executionInputEnvelope: 'invalid-recipe', resultEnvelope: JSON.stringify({ t: 'encrypted', c: 'sealed-private-result' }),
        });
        expect(screen.getTextContent()).toContain('The admitted template was invalid. This Run will not dispatch or retry.');
        expect(screen.getTextContent()).not.toContain('invalid_template');
        expect(screen.getTextContent()).toContain('Dispatch outcome is unknown. Happier will not dispatch the frozen target again.');
        expect(screen.getTextContent()).toContain('Retained private detail is invalid.');
        expect(screen.getTextContent()).toContain('Retained private detail uses a different Account encryption mode.');
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('sealed-private-result');
    });

    it('names uncertain state, native identity, and ordered transition history in product language', async () => {
        const screen = await respond(run({ state: 'outcome_uncertain', executionDispatchState: 'outcomeUnknown', errorCode: null }), {
            executionNativeRunId: 'native-run-9', executionNativeCallId: 'native-call-9', executionNativeSidechainId: 'native-sidechain-9',
            events: [ { at: 10, type: 'run_started', machineId: 'machine-1', errorCode: null, executionAttempt: null, outcome: null, reason: null },
                { at: 20, type: 'run_outcome_uncertain', machineId: null, errorCode: null, executionAttempt: null, outcome: null, reason: 'cancelled_after_dispatch_permitted' } ],
        });
        const text = screen.getTextContent();
        for (const value of ['Outcome uncertain', 'native-run-9', 'Call native-call-9', 'Sidechain native-sidechain-9', 'Started running', 'Cancelled after the external execution had already been permitted']) expect(text).toContain(value);
        expect(text.indexOf('Started running')).toBeLessThan(text.indexOf('Cancelled after'));
        expect(text).not.toContain('outcome_uncertain');
        expect(text).not.toContain('run_started');
        expect(text).not.toContain('cancelled_after_dispatch_permitted');
    });

    it('explains cancellation while the assigned machine could still be executing', async () => {
        const screen = await respond(run({ state: 'outcome_uncertain' }), { events: [{ at: 20, type: 'run_outcome_uncertain', machineId: null, errorCode: null, executionAttempt: null, outcome: null, reason: 'cancelled_while_running' }] });
        expect(screen.getTextContent()).toContain('Cancelled while the assigned machine could still have been executing');
        expect(screen.getTextContent()).not.toContain('cancelled_while_running');
    });

    it('surfaces assignment, attempt, dispatch and reply handoff facts without raw tokens', async () => {
        const { storage } = await import('@/sync/domains/state/storage');
        storage.getState().applyMachines([createMachineFixture({ id: 'machine-1', metadata: { displayName: 'Build box', host: 'build', platform: 'linux', happyCliVersion: '0.3', happyHomeDir: '/home/test', homeDir: '/home/test' } })]);
        const screen = await respond(run({ state: 'running', errorCode: null, attempt: 2, claimedAt: 20, claimedByMachineId: 'machine-1', leaseExpiresAt: 30, startedAt: 21, executionDispatchState: 'retryWaiting', executionAttempt: 3, replyHandoffState: 'awaitingResult', replyHandoffAttempt: 1, replyHandoffDueAt: 40 }));
        const tree = JSON.stringify(screen.tree.toJSON());
        for (const value of ['Attempt 2', 'Build box', 'Waiting to retry', 'Dispatch attempt 3', 'Awaiting result', 'Handoff attempt 1', 'Next handoff attempt:']) expect(tree).toContain(value);
        expect(tree).not.toContain('retryWaiting');
        expect(tree).not.toContain('awaitingResult');
    });

    it('omits assignment and handoff rows without facts', async () => {
        const screen = await respond(run());
        for (const value of ['Claimed by', 'Claim lease expires:', 'Reply handoff', 'Next handoff attempt:']) expect(screen.getTextContent()).not.toContain(value);
        expect(JSON.stringify(screen.tree.toJSON())).not.toContain('Attempt 1');
    });

    it('does not let an older direct response regress cached status or reveal its private recipe', async () => {
        const pending = createDeferred<void>();
        let currentnessRequests = 0;
        const stale = privateDetail(run({ state: 'running', updatedAt: 11, errorCode: 'stale-direct-status' }), 'Stale');
        harness.answer(serverId, DETAIL_PATH, { body: stale, respondAfter: pending.promise });
        harness.answer(serverId, '/v1/account/encryption/currentness', { select: () => {
            currentnessRequests += 1;
            return { body: createPlainAccountEncryptionCurrentnessFixture() };
        } });
        const screen = await open(run({ state: 'cancelled', updatedAt: 20, finishedAt: 20, errorCode: null }));
        await waitForHomeGovernance(() => expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1));
        // The late response re-reads the Account's encryption before it may open anything.
        const { invalidateAccountEncryptionModeCache } = await import('@/sync/api/account/apiAccountEncryptionMode');
        await act(async () => {
            invalidateAccountEncryptionModeCache({ serverId });
            pending.resolve();
        });
        await waitForHomeGovernance(() => expect(currentnessRequests).toBeGreaterThan(0));
        await flushHookEffects();
        expect(screen.getTextContent()).toContain('Cancelled');
        expect(screen.getTextContent()).not.toContain('stale-direct-status');
        expect(screen.getTextContent()).not.toContain('Stale private');
        expect(screen.findAllByProps({ title: 'common.cancel' })).toHaveLength(0);
    });

    it('asks before cancelling and then cancels once through the canonical Run Action', async () => {
        await harness.setActionPolicy(serverId, 'workflow.run.cancel', 'ui', 'ask');
        const cancelPath = '/v3/automations/runs/workflow-storage';
        harness.answer(serverId, 'POST ' + cancelPath, { body: { intent: 'cancelled', run: createWorkflowRunSummaryFixture({
            id: 'run-1', ownerAccountId: 'account-a', state: 'cancelled', revision: 2,
            workflowCustodyState: null, finishedAt: new Date(12).toISOString(),
        }) } });
        // The existing HTTP route remains supported, but this surface must use the one public Action.
        const legacyCancelPath = '/v3/automations/runs/run-1/cancel';
        const queuedRun = run({ state: 'queued', errorCode: null });
        // Keep the direct response consistent with the cached Run: an equally
        // current terminal response correctly removes the Cancel control.
        harness.answer(serverId, DETAIL_PATH, { body: detail(queuedRun) });
        const screen = await open(queuedRun);
        act(() => { screen.findByProps({ title: 'common.cancel' }).props.onPress(); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(harness.requestsFor(cancelPath)).toHaveLength(0);
        expect(modalAlertSpy.mock.calls).toEqual([]);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        // The approved execution publishes the cancelled Run to the projection this screen reads.
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Cancelled'));
        expect(screen.findAllByProps({ title: 'common.cancel' })).toHaveLength(0);
        expect(harness.requestsFor(cancelPath)).toHaveLength(1);
        expect(harness.requestsFor(legacyCancelPath)).toHaveLength(0);
    });

    it('cancels through the Run owner and fences the pre-cancel direct response', async () => {
        await harness.setActionPolicy(serverId, 'workflow.run.cancel', 'ui', 'allowed');
        const pending = createDeferred<void>();
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({ state: 'running', updatedAt: 12, errorCode: 'stale-direct-after-cancel' })), respondAfter: pending.promise });
        const cancelPath = '/v3/automations/runs/workflow-storage';
        harness.answer(serverId, 'POST ' + cancelPath, { body: { intent: 'cancelled', run: createWorkflowRunSummaryFixture({
            id: 'run-1', ownerAccountId: 'account-a', state: 'cancelled', revision: 2,
            workflowCustodyState: null, finishedAt: new Date(12).toISOString(),
        }) } });
        const legacyCancelPath = '/v3/automations/runs/run-1/cancel';
        const screen = await open(run({ state: 'queued', errorCode: null }));
        await waitForHomeGovernance(() => expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1));
        // A fresh read after the mutation observes the canonical cancelled row;
        // only the already-issued response remains deliberately stale.
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({ state: 'cancelled', revision: 2,
            finishedAt: 12, updatedAt: 12, errorCode: null })) });
        await act(async () => screen.findByProps({ title: 'common.cancel' }).props.onPress());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Cancelled'));
        await act(async () => pending.resolve());
        expect(screen.getTextContent()).not.toContain('stale-direct-after-cancel');
        expect(screen.findAllByProps({ title: 'common.cancel' })).toHaveLength(0);
        expect(harness.requestsFor(cancelPath)).toHaveLength(1);
        expect(harness.requestsFor(legacyCancelPath)).toHaveLength(0);
        expect(modalAlertSpy.mock.calls).toEqual([]);
    });

    it('routes blocked reply handoff through configurable Action approval before the Run write', async () => {
        const retryPath = '/v3/automations/runs/run-1/retry-reply-handoff';
        const row = run({ state: 'succeeded', replyHandoffState: 'blocked', replyHandoffAttempt: 2 });
        harness.answer(serverId, 'POST ' + retryPath, { body: { run: { ...row, revision: 2, replyHandoffState: 'ready', updatedAt: 12 } } });
        await harness.requireUiApproval(serverId, 'automation.run.reply_handoff.retry');
        const screen = await respond(row);
        screen.pressByTestId('automation-run-retry-reply-handoff');
        await waitForHomeGovernance(() => expect(screen.findByTestId('actions.confirmation-review.decision-approve')).not.toBeNull());
        expect(harness.requestsFor(retryPath)).toHaveLength(0);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
        await screen.pressByTestIdAsync('actions.confirmation-review.decision-approve');
        await waitForHomeGovernance(() => expect(harness.requestsFor(retryPath)).toHaveLength(1));
        expect(harness.requestsFor(retryPath)).toHaveLength(1);
    });

    it('does not issue HTTP for an occurrence Action disabled in this Home', async () => {
        const path = '/v3/automations/runs/run-1/retry-reply-handoff';
        await harness.setActionPolicy(serverId, 'automation.run.reply_handoff.retry', 'ui', 'off');
        const screen = await respond(run({ state: 'succeeded', replyHandoffState: 'blocked' }));
        await screen.pressByTestIdAsync('automation-run-retry-reply-handoff');
        expect(harness.requestsFor(path)).toHaveLength(0);
        expect(harness.artifacts(serverId).list()).toHaveLength(0);
    });

    it('shows the typed redelivery revision conflict in the occurrence detail', async () => {
        const path = '/v3/automations/runs/run-1/deliver-result-again';
        harness.answer(serverId, 'POST ' + path, { status: 409, body: { error: 'automation_run_revision_conflict' } });
        const screen = await respond(run({ state: 'succeeded', replyHandoffState: 'accepted', revision: 7 }));
        await screen.pressByTestIdAsync('automation-run-deliver-result-again');
        expect(harness.requestsFor(path).map(request => request.input)).toEqual([{ expectedRevision: 7 }]);
        await waitForHomeGovernance(() => expect(modalAlertSpy).toHaveBeenCalled());
        const buttons = modalAlertSpy.mock.lastCall?.[2];
        buttons?.find(button => button.text === 'approvals.technicalDetails')?.onPress?.();
        const technicalDetails = modalAlertSpy.mock.lastCall?.[1];
        expect(technicalDetails).toContain('automation_run_revision_conflict');
        expect(technicalDetails).toMatch(/approvals\.failureTechnicalLabels\.requestId: \S+/);
    });

    it('recovers blocked reply handoff through the Run owner', async () => {
        const retryPath = '/v3/automations/runs/run-1/retry-reply-handoff';
        const row = run({ state: 'succeeded', replyHandoffState: 'blocked', replyHandoffAttempt: 2 });
        harness.answer(serverId, 'POST ' + retryPath, { body: { run: { ...row, revision: 2, replyHandoffState: 'ready', updatedAt: 12 } } });
        const screen = await respond(row);
        await screen.pressByTestIdAsync('automation-run-retry-reply-handoff');
        expect(harness.requestsFor(retryPath)).toHaveLength(1);
        const { storage } = await import('@/sync/domains/state/storage');
        const { workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
        expect(storage.getState().workflowRunsById[workflowRunStoreKey(row.id)].automation?.replyHandoffState).toBe('ready');
    });

    it('shows the reply refusal on the existing handoff row without changing the Run result', async () => {
        const screen = await respond(run({ state: 'succeeded', replyHandoffState: 'blocked', replyHandoffAttempt: 1 }), {
            events: [
                { at: 10, type: 'reply_handoff_blocked', machineId: null, errorCode: 'targetMismatch', executionAttempt: null, outcome: null, reason: null },
                { at: 11, type: 'reply_handoff_blocked', machineId: null, errorCode: 'actionUnavailable', executionAttempt: null, outcome: null, reason: null },
            ],
        });
        const row = screen.findByProps({ testID: 'automation-run-reply-handoff' });
        expect(row.props.subtitle).toContain('pluginRuntime.actionUnavailable');
        expect(row.props.subtitle).toContain('Error: actionUnavailable');
        expect(row.props.subtitle).not.toContain('targetMismatch');
    });

    it('does not offer recovery that the server cannot dispatch', async () => {
        const screen = await respond(run({ state: 'succeeded', replyHandoffState: 'blocked' }), { replyHandoffRecoverable: false });
        expect(screen.findAllByProps({ testID: 'automation-run-retry-reply-handoff' })).toHaveLength(0);
        expect(screen.findByProps({ testID: 'automation-run-reply-handoff-unrecoverable' })).toBeTruthy();
        expect(harness.requestsFor('/v3/automations/runs/run-1/retry-reply-handoff')).toHaveLength(0);
    });

    it('delivers accepted custody again only after confirmation and sends the exact displayed revision', async () => {
        await harness.setActionPolicy(serverId, 'automation.run.result.redeliver', 'ui', 'ask');
        const row = run({ state: 'succeeded', replyHandoffState: 'accepted', revision: 7 });
        const path = '/v3/automations/runs/run-1/deliver-result-again';
        harness.answer(serverId, 'POST ' + path, { body: { run: { ...row, revision: 8, updatedAt: 12, replyHandoffState: 'ready' } } });
        const screen = await respond(row);
        expect(screen.findAllByProps({ testID: 'automation-run-retry-reply-handoff' })).toHaveLength(0);
        await screen.pressByTestIdAsync('automation-run-deliver-result-again');
        expect(harness.requestsFor(path)).toHaveLength(0);
        await harness.setActionPolicy(serverId, 'automation.run.result.redeliver', 'ui', 'allowed');
        await screen.pressByTestIdAsync('automation-run-deliver-result-again');
        expect(harness.requestsFor(path)).toHaveLength(1);
        expect(harness.requestsFor(path)[0].input).toEqual({ expectedRevision: 7 });
    });

    it('keeps a reused uncached route loading until its own request settles', async () => {
        const screen = await respond(run());
        const pending = createDeferred<void>();
        const nextPath = detailPath('a2', 'run-2');
        harness.answer(serverId, nextPath, { body: detail(run({ id: 'run-2', automationId: 'a2' })), respondAfter: pending.promise });
        harness.answer(serverId, '/v3/automations/a2/runs?limit=20', { body: { runs: [], nextCursor: null }, respondAfter: pending.promise });
        routeParamsState.id = 'a2';
        routeParamsState.runId = 'run-2';
        const { WorkflowRunScreen } = await import('../screens/WorkflowRunScreen');
        await screen.update(<WorkflowRunScreen />);
        expect(screen.findAllByType('ActivitySpinner')).toHaveLength(1);
        expect(screen.getTextContent()).not.toContain('runs.runDetails.failedToLoad');
        await act(async () => pending.resolve());
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('run run-2'));
    });

    it.each(['occurrence', 'managed'] as const)('shows the canonical managed Run and preserves Channels recovery from a %s route', async (target) => {
        routeParamsState.target = target;
        const row = run({ state: 'succeeded', replyHandoffState: 'blocked',
            cause: { kind: 'conversation', occurredAt: 1, occurrenceKey: AutomationOccurrenceKeyV1Schema.parse('A'.repeat(43)) } });
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        } });
        const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'automation', automationId: 'a1' }, inputs: {}, machineId: 'machine-a',
                executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
                authorization: { principal: { kind: 'host' } } },
        });
        if (!materialized.ok) throw new Error(`Workflow fixture admission refused: ${materialized.error.code}`);
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: 'account-a', runId: row.id },
            acceptedSnapshot: materialized.snapshot,
        }));
        const resultEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowFinalResultStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'final_result', accountId: 'account-a', runId: row.id },
            finalResult: { kind: 'happier.workflow-final-result.v1', result: { kind: 'text', value: 'Reply from the Workflow' },
                producerInvocation: { recordId: 'analyze-invocation' } },
        }));
        const workflowRun = createWorkflowRunSummaryFixture({ id: row.id, ownerAccountId: 'account-a', machineId: 'machine-a',
            origin: { kind: 'automation', automationId: 'a1' }, state: 'succeeded', workflowCustodyState: 'settled' });
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: row.id, ownerAccountId: 'account-a',
            access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
            recipients: [], visibleTeamId: null, ownerAccountCurrentness: {
                mode: 'plain', version: 1, contentKeyFingerprint: null,
            },
        });
        // The network supplies actual canonical stored envelopes, never a mocked private projection.
        harness.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: (input) => {
            const operation = input !== null && typeof input === 'object' && 'operation' in input ? input.operation : undefined;
            if (operation === 'get') return { body: { run: workflowRun, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope, keyCensus } };
            if (operation === 'run-key.census') return { body: keyCensus };
            if (operation === 'invocations.list') return { body: { invocations: [], parentRevision: workflowRun.revision } };
            return { status: 400, body: { error: 'unexpected_storage_operation' } };
        } });
        harness.answer(serverId, DETAIL_PATH, { body: { ...detail(row, { replyHandoffRecoverable: true, resultEnvelope,
            events: [{ at: 10, type: 'run_started', machineId: 'machine-a', errorCode: null, executionAttempt: null, outcome: null, reason: null }],
        }),
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: row.id } } });
        await cache([]);
        const { WorkflowRunScreen } = await import('../screens/WorkflowRunScreen');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<AppPaneProvider><ModalProvider><WorkflowRunScreen /></ModalProvider></AppPaneProvider>);
        await waitForHomeGovernance(() => expect(routerReplaceSpy.mock.calls.length > 0
            || screen.findAllByProps({ testID: 'workflow-run-screen' }).length > 0).toBe(true));
        expect(screen.findAllByProps({ testID: 'workflow-run-screen' }).length).toBeGreaterThan(0);
        expect(routerPushSpy).not.toHaveBeenCalled();
        expect(screen.findAllByProps({ testID: 'automation-run-open-workflow' })).toHaveLength(0);
        expect(screen.findAllByProps({ testID: 'automation-run-detail-header' })).toHaveLength(0);
        await waitForHomeGovernance(() => expect(screen.findAllByProps({ testID: 'automation-run-retry-reply-handoff' }).length).toBeGreaterThan(0));
        expect(screen.getTextContent()).toContain('Conversation');
        expect(screen.getTextContent()).toContain('Started running');
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
        const retryPath = '/v3/automations/runs/run-1/retry-reply-handoff';
        harness.answer(serverId, 'POST ' + retryPath, { body: { run: { ...row, revision: 2, replyHandoffState: 'ready', updatedAt: 12 } } });
        await screen.pressByTestIdAsync('automation-run-retry-reply-handoff');
        expect(harness.requestsFor(retryPath)).toHaveLength(1);
    });

    it('opens a managed failure whose occurrence has no accepted snapshot correspondence', async () => {
        const row = { ...run({ state: 'failed', errorCode: 'workspace_unavailable',
            claimedAt: 10, claimedByMachineId: 'machine-a', leaseExpiresAt: 20 }), workflowRunState: 'failed' as const };
        await seedWorkflowSummary(row);
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, { events: [
            { at: 11, type: 'run_failed', machineId: 'machine-a', errorCode: 'source_unavailable',
                executionAttempt: null, outcome: null, reason: null },
        ] }) });
        const { WorkflowRunScreen } = await import('../screens/WorkflowRunScreen');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<AppPaneProvider><ModalProvider><WorkflowRunScreen embedded /></ModalProvider></AppPaneProvider>);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.problem.sourceUnavailable'));
        expect(screen.findAllByProps({ testID: 'workflow-run-screen' }).length).toBeGreaterThan(0);
        const visible = screen.getTextContent();
        expect(visible).toContain('workflows.run.untitled');
        expect(visible).toContain('workflows.problem.workspaceUnavailable');
        expect(visible).toContain('workflows.problem.sourceUnavailable');
        expect(visible).not.toContain('source_unavailable');
        expect(visible).not.toContain('workflows.run.occurrenceTechnical.lease');
        expect(visible).not.toContain('Updated:');
    });

    it('lists a skipped time as skipped instead of as a failed operation', async () => {
        const row = { ...run({ state: 'cancelled', errorCode: 'overlap_coalesced' }), workflowRunState: 'skipped' as const };
        await seedWorkflowSummary(row);
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, { events: [
            { at: 11, type: 'run_skipped', machineId: null, errorCode: 'overlap_coalesced',
                executionAttempt: null, outcome: null, reason: null },
        ] }) });
        const { WorkflowRunScreen } = await import('../screens/WorkflowRunScreen');
        const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
        const { ModalProvider } = await import('@/modal');
        const screen = await renderScreen(<AppPaneProvider><ModalProvider><WorkflowRunScreen embedded /></ModalProvider></AppPaneProvider>);
        await waitForHomeGovernance(() => expect(screen.findAllByProps({ title: 'workflows.runState.skipped' }).length).toBeGreaterThan(0));
        expect(screen.getTextContent()).not.toContain('Lifecycle change');
        expect(screen.getTextContent()).not.toContain('errors.operationFailed');
    });

    it('opens the visible Session from a skipped attention Run and withdraws the link when the Session is removed', async () => {
        const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/run-cause');
        const { createSessionFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
        const { buildScopedSessionRouteHref } = await import('@/hooks/session/sessionRouteServerScope');
        const { storage } = await import('@/sync/domains/state/storage');
        const triggerId = AutomationTriggerIdSchema.parse('attention-trigger-skipped');
        const sourceSessionId = 'opaque-attention-session';
        const sourceTurnId = 'opaque-attention-turn';
        const occurredAt = 10;
        const requestEvidence = { event: 'userActionRequired' as const, sourceSessionId, sourceTurnId,
            requestId: 'attention-request-skipped', requestKind: 'user_action' as const };
        const cause = AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 1,
            triggerKind: 'sessionLifecycle', occurredAt,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'sessionLifecycle', occurredAt, ...requestEvidence } }),
            evidence: { ...requestEvidence, attentionKind: 'decision', policy: { kind: 'everyMatch' } } });
        const row = { ...run({ state: 'cancelled', cause, triggerId }), workflowRunState: 'skipped' as const };
        await seedWorkflowSummary(row);
        const source = createSessionFixture({ id: sourceSessionId, serverId: RUN_HOME_IDENTITY, ownerAccountId: 'account-a',
            encryptionMode: 'plain', metadata: { ...createSessionFixture().metadata!, name: 'Checkout review' } });
        const otherHome = createSessionFixture({ ...source, serverId: 'other-home',
            metadata: { ...source.metadata!, name: 'Unrelated review' } });
        await act(async () => storage.setState(state => ({ sessions: { ...state.sessions, [sourceSessionId]: source } })));
        harness.answer(serverId, DETAIL_PATH, { body: detail(row) });
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Checkout review'));
        const sourceRow = screen.findByProps({ title: 'Source session', subtitle: 'Checkout review' });
        await act(async () => sourceRow.props.onPress());
        expect(routerPushSpy).toHaveBeenCalledWith(buildScopedSessionRouteHref({ sessionId: sourceSessionId, serverId: RUN_HOME_IDENTITY }));
        expect(screen.getTextContent()).not.toContain(sourceSessionId);
        expect(screen.getTextContent()).not.toContain(sourceTurnId);
        await screen.pressByTestIdAsync('automation-run-cause-technical');
        expect(screen.getTextContent()).toContain(sourceSessionId);
        expect(screen.getTextContent()).toContain(sourceTurnId);
        await act(async () => {
            storage.getState().deleteSession(sourceSessionId, RUN_HOME_IDENTITY);
            storage.setState(state => ({ sessions: { ...state.sessions, [sourceSessionId]: otherHome } }));
        });
        expect(screen.getTextContent()).not.toContain('Unrelated review');
        expect(screen.findByProps({ title: 'Source session', subtitle: 'message.sessionReferenceUnavailable' }).props.onPress).toBeUndefined();
    });

    it.each(['occurrence', 'managed', 'pull-request occurrence'] as const)('opens the canonical interrupted Run (%s)', async target => {
        const state = 'interrupted' as const;
        const { AutomationRunCauseSchema } = await import('@happier-dev/protocol/automations/run-cause');
        const triggerId = AutomationTriggerIdSchema.parse('attention-trigger');
        const occurredAt = 10;
        const requestEvidence = { event: 'userActionRequired' as const, sourceSessionId: 'session-source', sourceTurnId: 'turn-source',
            requestId: 'request-source', requestKind: 'user_action' as const };
        const pr = target === 'pull-request occurrence' ? await createPullRequestOccurrence() : null;
        const cause = pr?.cause ?? AutomationRunCauseSchema.parse({ kind: 'trigger', triggerId, triggerRevision: 1,
            triggerKind: 'sessionLifecycle', occurredAt,
            occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'sessionLifecycle', occurredAt, ...requestEvidence } }),
            evidence: { ...requestEvidence, attentionKind: 'decision', policy: { kind: 'everyMatch' } } });
        // The occurrence projection is deliberately older than the managed Run: only the managed
        // summary owns the outcome. The immutable cause says nothing about a later human answer.
        const row = { ...run({ state: 'running', cause, triggerId: 'triggerId' in cause ? cause.triggerId : triggerId, errorCode: null }), workflowRunState: 'running' as const };
        const workflowRun = await seedWorkflowSummary({ ...row, workflowRunState: state, errorCode: 'workflow_step_timeout' }, 2);
        const { machineId } = workflowRun;
        if (machineId === null) throw new Error('Expected the interrupted Run fixture to have an execution Machine');
        const definition = createWorkflowDefinitionFixture({ defaults: {
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } },
        }, blocks: [{ kind: 'step', id: 'classify-attention',
            document: { text: 'Classify this attention request.', references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
        const materialized = await materializeWorkflowAcceptedSnapshotV1({ definition, admission: { kind: 'user' },
            effects: { resolveTargetAvailability: async () => true },
            context: { source: { kind: 'automation', automationId: row.automationId }, inputs: {}, machineId,
                executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } },
                actionCaller: { kind: 'automationRun', runId: row.id, automationId: row.automationId, cause },
                authorization: { principal: { kind: 'host' } } },
        });
        if (!materialized.ok) throw new Error(`Workflow fixture admission refused: ${materialized.error.code}`);
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: workflowRun.ownerAccountId, runId: row.id },
            acceptedSnapshot: materialized.snapshot,
        }));
        const keyCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: row.id, ownerAccountId: workflowRun.ownerAccountId,
            access: 'owner', encryptionMode: 'plain', dataEncryptionKey: null, callerDataEncryptionKey: null,
            recipients: [], visibleTeamId: null,
            ownerAccountCurrentness: { mode: 'plain', version: 1, contentKeyFingerprint: null },
        });
        const root = createWorkflowInvocationIndexFixture({ id: 'attention-root', runId: row.id, lifecycle: 'needs_attention' });
        const leaf = createWorkflowInvocationIndexFixture({ id: 'attention-agent', runId: row.id, parentRecordId: root.id,
            sequence: '1', lifecycle: 'needs_attention' });
        const invocationRows = [root, leaf].map(index => {
            const isRoot = index.id === root.id;
            const progress = WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1',
                invocationPath: { blockId: isRoot ? '$root' : 'classify-attention', scope: [] }, blockKind: isRoot ? 'root' : 'step',
                attempt: index.attempt, logicalInvocationRecordId: index.id, reason: { code: 'workflow_step_timeout' } });
            const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ mode: 'plain',
                binding: { v: 1, purpose: 'invocation_progress', accountId: workflowRun.ownerAccountId, runId: row.id,
                    recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId,
                    memberOrdinal: index.memberOrdinal, attempt: index.attempt }, progress }));
            return { index, contentEnvelope, parentRevision: workflowRun.revision };
        });
        // The real storage adapter opens the canonical sealed snapshot and child progress.
        harness.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: input => {
            if (input === null || typeof input !== 'object' || !('operation' in input)) return { status: 400, body: { error: 'invalid_operation' } };
            if (input.operation === 'get') return { body: { run: workflowRun, acceptedEnvelope, checkpointEnvelope: null, resultEnvelope: null, keyCensus } };
            if (input.operation === 'run-key.census') return { body: keyCensus };
            if (input.operation === 'invocations.list') {
                const listed = invocationRows.filter(value =>
                    (!('invocationId' in input) || value.index.id === input.invocationId)
                    && (!('parentRecordId' in input) || value.index.parentRecordId === input.parentRecordId)
                    && (!('memberOrdinal' in input) || value.index.memberOrdinal === input.memberOrdinal)
                    && (!('lifecycles' in input) || !Array.isArray(input.lifecycles) || input.lifecycles.includes(value.index.lifecycle)));
                return { body: { invocations: listed.map(value => value.index), parentRevision: workflowRun.revision,
                    ...('progressEnvelopes' in input && input.progressEnvelopes === true ? {
                        keyCensus, progressEnvelopesByInvocationId: Object.fromEntries(listed.map(value => [value.index.id, value.contentEnvelope])),
                    } : {}) } };
            }
            if (input.operation === 'invocations.get') return { body: { invocation: invocationRows.find(value => 'invocationId' in input && value.index.id === input.invocationId) } };
            return { status: 400, body: { error: 'unexpected_storage_operation' } };
        } });
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, {
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: row.id },
        }) });
        routeParamsState.target = target === 'managed' ? target : 'occurrence';
        if (pr !== null) {
            harness.answer(serverId, DETAIL_PATH, { body: detail(row, {
                workflowRun: { recipeKind: 'workflow-v2', workflowRunId: row.id },
                triggerEvidenceEnvelope: createCanonicalJsonSigningInput({ t: 'plain', v: pr.evidence }),
            }) });
            routeParamsState.serverId = serverId;
            const { Dimensions } = await import('react-native');
            const phone = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 2, fontScale: 1 });
            onTestFinished(() => { phone.mockRestore(); });
            const runHref = `/workflows/runs/${row.id}?target=occurrence&automationId=${row.automationId}`;
            const returnHref = `${runHref}&serverId=${encodeURIComponent(serverId)}`;
            const stepHref = `${runHref}&invocationId=${leaf.id}&serverId=${encodeURIComponent(serverId)}`;
            const openHref = async (href: string) => {
                const params = new URLSearchParams(href.split('?')[1]);
                routeParamsState.target = params.get('target') === 'occurrence' ? 'occurrence' : 'managed';
                routeParamsState.id = params.get('automationId') ?? '';
                routeParamsState.serverId = params.get('serverId') ?? undefined;
                routeParamsState.invocationId = params.get('invocationId') ?? undefined;
                return open(row);
            };
            const openFromMap = async (map: Awaited<ReturnType<typeof open>>) => {
                await waitForHomeGovernance(() => {
                    expect(map.findByTestId('workflow-run-flow-node-classify-attention')).toBeTruthy();
                    expect(map.findAllByProps({ title: 'Cause' }).some(item => String(item.props.detail).includes('acme/widgets #7'))).toBe(true);
                });
                await map.pressByTestIdAsync('workflow-run-flow-node-classify-attention');
                expect(routerPushSpy).toHaveBeenLastCalledWith(stepHref);
                await map.unmount();
                const inspector = await openHref(routerPushSpy.mock.lastCall?.[0]);
                await waitForHomeGovernance(() => expect(inspector.findByTestId('workflow-run-selected-header.close')).toBeTruthy());
                return inspector;
            };

            const inspector = await openFromMap(await open(row));
            const renderBack = inspector.findAll(node => typeof node.props.options?.headerLeft === 'function')[0]?.props.options.headerLeft;
            const header = await renderScreen(renderBack({}));
            await header.pressByTestIdAsync('workflow-run-back');
            expect(routerReplaceSpy).toHaveBeenLastCalledWith(returnHref);
            await header.unmount();
            await inspector.unmount();
            const reopened = await openFromMap(await openHref(routerReplaceSpy.mock.lastCall?.[0]));
            await reopened.pressByTestIdAsync('workflow-run-selected-header.close');
            expect(routerReplaceSpy).toHaveBeenLastCalledWith(returnHref);
            await reopened.unmount();
            const returned = await openHref(routerReplaceSpy.mock.lastCall?.[0]);
            await waitForHomeGovernance(() => expect(returned.findAllByProps({ title: 'Cause' })
                .some(item => String(item.props.detail).includes('acme/widgets #7'))).toBe(true));
            await returned.unmount();
            return;
        }
        const screen = await open(row);
        // The canonical Run opens the failed attempt; its recovery card owns the cause while open.
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('workflows.recovery.stepTimedOut'));
        const { WorkflowInvocationDetail } = await import('./WorkflowInvocationDetail');
        const selected = screen.findByType(WorkflowInvocationDetail);
        expect(selected.props.lifecycle).toBe('needs_attention');
        expect(selected.props.progress).toMatchObject({ reason: { code: 'workflow_step_timeout' } });
        const selectedProgress = WorkflowProgressEnvelopeV1Schema.parse(selected.props.progress);
        expect(selectedProgress.invocationPath.blockId).toBe(
            selectedProgress.logicalInvocationRecordId === root.id ? '$root' : 'classify-attention');
        expect([root.id, leaf.id]).toContain(selectedProgress.logicalInvocationRecordId);
        expect(selected.props.recovery.failureCause).toMatchObject({ kind: 'reported_failure',
            code: 'workflow_step_timeout', message: null, headline: 'workflows.recovery.stepTimedOut' });
        expect(screen.findByTestId('workflow-run-attention-source-recovery')).not.toBeNull();
        expect(screen.getTextContent()).toContain(`workflows.runState.${state}`);
        expect(screen.getTextContent()).toContain('workflows.run.attentionSourceRecovery');
        await screen.pressByTestIdAsync('workflow-run-attention-source-recovery');
        const { buildScopedSessionRouteHref } = await import('@/hooks/session/sessionRouteServerScope');
        expect(routerPushSpy).toHaveBeenCalledWith(buildScopedSessionRouteHref({ sessionId: 'session-source', serverId: RUN_HOME_IDENTITY }));
        expect(harness.requests.filter(request => request.path.includes('/sessions/session-source'))).toHaveLength(0);
        await seedWorkflowSummary({ ...row, workflowRunState: 'succeeded', errorCode: null }, 3);
        await waitForHomeGovernance(() => expect(screen.findByTestId('workflow-run-attention-source-recovery')).toBeNull());
        await screen.unmount();
    });

    it('names the pull request a PR comment start opened on the managed Run header and its cause', async () => {
        const { triggerId, evidence, cause } = await createPullRequestOccurrence();
        const row = { ...run({ state: 'failed', errorCode: 'workflow_step_timeout', cause, triggerId }), workflowRunState: 'interrupted' as const };
        const summary = createWorkflowRunSummaryFixture({ id: row.id, ownerAccountId: 'account-a', machineId: 'machine-a',
            origin: { kind: 'automation', automationId: row.automationId, cause }, state: row.workflowRunState,
            errorCode: row.errorCode, workflowCustodyState: 'settled', revision: 1 });
        const { storage } = await import('@/sync/domains/state/storage');
        const { workflowRunRowFromSummary } = await import('@/sync/store/domains/workflowRuns');
        await act(async () => storage.getState().upsertWorkflowRuns([workflowRunRowFromSummary(summary)], storage.getState().profileScope));
        harness.answer(serverId, DETAIL_PATH, { body: detail(row, {
            workflowRun: { recipeKind: 'workflow-v2', workflowRunId: row.id },
            triggerEvidenceEnvelope: createCanonicalJsonSigningInput({ t: 'plain', v: evidence }),
        }) });
        const screen = await open(row);
        const namesPullRequest = (node: unknown): boolean => String(node).includes('acme/widgets #7');
        await waitForHomeGovernance(() => expect(screen.findAllByProps({ title: 'Cause' })
            .some(item => namesPullRequest(item.props.detail))).toBe(true));
        const textOf = (node: ReturnType<typeof screen.findByTestId>): string => node === null || node === undefined ? ''
            : node.children.map(child => typeof child === 'string' ? child : textOf(child)).join('');
        expect(namesPullRequest(textOf(screen.findByTestId('workflow-run-origin')))).toBe(true);
        await screen.unmount();
    });

    it('keeps ordinary managed failures free of attention-source recovery', async () => {
        const row = { ...run({ state: 'failed', errorCode: 'workflow_step_timeout' }), workflowRunState: 'interrupted' as const };
        await seedWorkflowSummary(row);
        harness.answer(serverId, DETAIL_PATH, { body: detail(row) });
        const screen = await open(row);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Cause'));
        expect(screen.getTextContent()).toContain('workflows.runState.interrupted');
        expect(screen.findByTestId('workflow-run-attention-source-recovery')).toBeNull();
        await screen.unmount();
    });

    it('acquires occurrence details only while the managed Run is presented', async () => {
        const { WorkflowOccurrenceRunDetails } = await import('./WorkflowOccurrenceRunContent');
        const target = { kind: 'occurrence', automationId: 'a1', runId: 'run-1' } as const;
        const screen = await renderScreen(<WorkflowOccurrenceRunDetails target={target} serverId={serverId} active={false} />);
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(0);
        await screen.update(<WorkflowOccurrenceRunDetails target={target} serverId={serverId} active />);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Cause'));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
    });

    it('keeps the Run visible and retries its Automation history independently', async () => {
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({ state: 'succeeded', errorCode: null })) });
        harness.answer(serverId, LIST_PATH, { status: 503, body: { error: 'unavailable' } });
        const screen = await open(null);
        try {
            await waitForHomeGovernance(() => {
                expect(screen.getTextContent()).toContain('Succeeded');
                expect(screen.findByTestId('automation-run-history-read-error')).toBeTruthy();
                expect(screen.findByTestId('automation-run-detail-stale-refresh-error')).toBeNull();
            });
            harness.answer(serverId, LIST_PATH, { body: { runs: [], nextCursor: null } });
            await screen.pressByTestIdAsync('automation-run-history-retry');
            await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-history-read-error')).toBeNull());
            expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(1);
            expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);
        } finally { await screen.unmount(); }
    });

    it('announces retry when a cold direct read and root-page refresh fail, then recovers', async () => {
        harness.answer(serverId, DETAIL_PATH, { status: 503, body: { error: 'unavailable' } });
        harness.answer(serverId, LIST_PATH, { status: 503, body: { error: 'unavailable' } });
        const screen = await open(null);
        await waitForHomeGovernance(() => expect(screen.findByTestId('automation-run-detail-load-error')).toBeTruthy());
        const error = screen.findByTestId('automation-run-detail-load-error');
        if (!error) throw new Error('Expected the cold-read load error notice');
        expect(error.props.role).toBe('alert');
        expect(error.props['aria-live']).toBe('assertive');
        harness.answer(serverId, DETAIL_PATH, { body: detail(run({ state: 'succeeded', errorCode: null })) });
        harness.answer(serverId, LIST_PATH, { body: { runs: [], nextCursor: null } });
        await screen.pressByTestIdAsync('automation-run-detail-load-error-action');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('Succeeded'));
        expect(harness.requestsFor(DETAIL_PATH)).toHaveLength(2);
        expect(harness.requestsFor(LIST_PATH)).toHaveLength(2);
    });
});
