import * as React from 'react';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { loadVitestModuleForNodeRequire } from '@/dev/vitestRnShim';
import type { WorkflowResultReadingRow } from '../presentation/workflowResultReading';

// Only the Home's HTTP and the platform are replaced; the stores and the deployment reader stay real.
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
installDisconnectedServerSocketBoundary();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
await loadSyncSingletonForTests();
const executorBridge = await loadVitestModuleForNodeRequire(
    new URL('../../../sync/ops/actions/defaultActionExecutor.ts', import.meta.url), () => import('@/sync/ops/actions/defaultActionExecutor'));
afterAll(() => executorBridge.dispose());
const { VirtualizedList } = await import('@/components/ui/lists/virtualized');
const { WorkflowInvocationDetail } = await import('./WorkflowInvocationDetail');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { t } = await import('@/text');

const HOME = 'srv_run_app';
const APP = '/v1/deployments/environments/env-shop';
let homeId: string;
let connection: Awaited<ReturnType<typeof restoreServerAccountForTest>> | null = null;

beforeEach(async () => {
    await homes.reset();
    homeId = await homes.addHome({ name: 'Home', serverUrl: 'https://run-app.test', accountId: 'account-a', serverIdentityId: HOME, accountEncryptionMode: 'plain', currentAccount: true });
    connection = await restoreServerAccountForTest({ serverUrl: 'https://run-app.test', accountId: 'account-a', serverIdentityId: HOME,
        credentials: { token: createAccountTokenForTests('account-a', { currentAccount: true }) }, request: homes.request });
});
afterEach(async () => {
    await standardCleanup();
    if (connection) { await connection.dispose(); connection = null; installHomeGovernanceBoundaries(homes); }
});

async function answerShop() {
    const environment = createDeploymentEnvironmentHeaderV1({ id: 'env-shop', serverId: HOME, contentArtifactId: 'content-shop', owner: { kind: 'account', accountId: 'account-a' } });
    const account = await captureLazyActionAccountContext(homeId);
    try {
        await account.createArtifactDocument({ artifactId: 'content-shop', header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Shop' },
            body: JSON.stringify({ ...createDeploymentEnvironmentDetailV1({ environment }).content, name: 'Shop' }) });
    } finally { account.dispose(); }
    homes.answer(homeId, APP, { body: { ok: true, environment, targetLinks: [] } });
}

const NO_WAY_ON = {
    canInspectExecution: false, canReattach: false, canRetrySameConversation: false, canRetryFreshAgent: false, canRetry: false,
    retryCausalInvocationIds: [], unavailableReasons: { reattach: null, retry: null, continueSameConversation: null, continueFreshAgent: null },
    canContinuePrepared: false, canRestoreWorkspace: false, canStartReviewedNewRun: false, canRunWithAnotherAgent: false,
    preparedRecovery: null, requiresUncertaintyAcknowledgement: false, waitingForStop: false, remainingNotStartedSiblingCount: null,
    workspaceUnavailable: false, workspace: null,
} as const;

/** The step "Deploy environment" on its Run's page, as the Run saved what the step was given. */
async function openDeployStep() {
    const screen = await renderScreen(<WorkflowInvocationDetail lifecycle="completed" testIDPrefix="workflow-run" recovery={NO_WAY_ON} workspaceSourceLabel={null}
        continuationText={undefined} onChangeContinuationText={() => {}} replacementText={undefined} onChangeReplacementText={() => {}}
        progress={WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', invocationPath: { blockId: 'ship', scope: [] },
            blockKind: 'action', attempt: '0', logicalInvocationRecordId: 'inv-ship', execution: { kind: 'action', actionId: 'deployments.deploy',
                localInputId: 'ship-input', actionRequestId: 'request-1', input: { serverId: HOME, environmentId: 'env-shop', targetLinkId: 'link-shop', expectedRevision: 1 } } })} />);
    // The list measures before it draws, so what it was given to draw is read.
    return () => (screen.findAllByType(VirtualizedList)[0]!.props.data as readonly WorkflowResultReadingRow[])
        .map(({ label, text }) => `${label}: ${text}`).join('\n');
}

it('names the app a step deployed instead of its id', async () => {
    await answerShop();
    const given = await openDeployStep();
    await vi.waitFor(() => expect(given()).toContain('Shop'));
    expect(given()).toContain(t('workflows.triggers.card.subjectKinds.app.label'));
    expect(given()).not.toContain('env-shop');
});

it.each([
    ['removed', { status: 404, body: { ok: false, error: 'deployment_unavailable' } }],
    ['unreadable', { status: 503, body: { error: 'unavailable' } }],
])('says in the editor’s word that the app of a step is %s, never its id', async (_case, answer) => {
    homes.answer(homeId, APP, answer);
    const given = await openDeployStep();
    await vi.waitFor(() => expect(given()).toContain(t('common.unavailable')));
    expect(given()).not.toContain('env-shop');
});
