import 'fake-indexeddb/auto';
import * as React from 'react';
import { WorkflowRunsForSubject } from '@happier-dev/plugin-ui/components';
import { projectTriageEntryAutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { TriageEntryRefV1Schema } from '@happier-dev/protocol/tasks/entryRefV1';
import { sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { afterEach, expect, it, vi } from 'vitest';

import { act, createDeferred, renderScreen, standardCleanup } from '@/dev/testkit';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunListStorageFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { serveActionHomes, type ServedHomeRequest } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { initializeRealAppRuntimeForTests } from '@/dev/testkit/harness/realAppRuntimeHarness';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';
import { HappierUiEnvironmentProvider } from '../../../../../../packages/plugin-ui/src/environment/context';
import { projectHappierUiEnvironment } from '../../../../../../packages/plugin-ui/src/environment/projectEnvironment';
import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';

vi.mock('socket.io-client', async original =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

await initializeRealAppRuntimeForTests();
afterEach(standardCleanup);

it('mounts the selected entry’s Runs through the host and retires a settled Wait on Home push', async () => {
    const subject = TriageEntryRefV1Schema.parse({
        source: { pluginId: 'happier.github', localId: 'issues' },
        kindId: 'pullRequest',
        collisionScope: 'installation:42/project:73',
        entryId: '17',
    });
    const accountId = 'subject-run-viewer';
    const serverIdentityId = 'srv_subjectRunAddressedTest';
    const run = createWorkflowRunSummaryFixture({ id: 'selected-entry-run', ownerAccountId: accountId, origin: { kind: 'direct' },
        state: 'running', revision: 1, attentionRequired: true, invocationAttentionRequired: true });
    const prompt = 'Can we release the checked revision?';
    const document = { text: prompt, references: [], attachments: [] };
    const definition = createWorkflowDefinitionFixture({ blocks: [{
        kind: 'wait', id: 'wait', document,
    }] });
    const page = await createWorkflowRunListStorageFixture({ runs: [run], definition, metadata: { title: 'Release checks' } });
    const index = createWorkflowInvocationIndexFixture({ id: 'release-wait', runId: run.id, lifecycle: 'waiting_for_review' });
    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
        mode: 'plain', binding: { v: 1, purpose: 'invocation_progress', accountId, runId: run.id,
            recordId: index.id, sequence: index.sequence, parentRecordId: index.parentRecordId, memberOrdinal: index.memberOrdinal,
            attempt: index.attempt },
        progress: { kind: 'happier.workflow-progress.v1', blockKind: 'wait', attempt: index.attempt,
            invocationPath: { blockId: 'wait', scope: [] }, logicalInvocationRecordId: index.id,
            input: { document, input: [] }, wait: { waitKind: 'Release approval' } },
    }));
    let response = { ...page, invocationProgressByRunId: { [run.id]: [{ index, contentEnvelope }] } };
    const features = createRootLayoutFeaturesResponse();
    const reads: ServedHomeRequest[] = [];
    const firstRead = createDeferred<void>();
    const home = await serveActionHomes({
        homes: [
            { key: 'addressed', serverUrl: 'https://plugin-subject-runs.test', accountId, serverIdentityId },
            { key: 'focused', serverUrl: 'https://plugin-subject-runs-focused.test', accountId: 'other-viewer' },
        ],
        route: request => {
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json(features);
            if (request.path !== '/v3/automations/runs/workflow-storage') {
                return createEmptyAccountBootstrapHttpResponse(request.url.pathname + request.url.search, {
                    method: request.method, headers: request.headers,
                }) ?? undefined;
            }
            reads.push(request);
            firstRead.resolve();
            return request.home === 'addressed' && request.accountId === accountId
                ? Response.json(response)
                : new Response(null, { status: 403 });
        },
    });
    const account = await captureLazyActionAccountContext(home.homes.addressed!.id);
    try {
        const host = createPluginUiPrivatePresentationHost(undefined, { automations: {
            accountLifetime: account.accountLifetime, target: { kind: 'app' }, isCurrent: account.accountLifetime.isCurrent,
        } });
        const screen = await renderScreen(
            <HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture())}>
                <PluginUiPresentationHostProviderInternal host={host}>
                    <WorkflowRunsForSubject subject={subject} />
                </PluginUiPresentationHostProviderInternal>
            </HappierUiEnvironmentProvider>,
        );
        try {
            await act(async () => { await vi.dynamicImportSettled(); });
            expect(screen.findByTestId('workflow-subject-runs')).not.toBeNull();
            await act(async () => { await firstRead.promise; });
            await vi.waitFor(() => expect(screen.findByTestId(`workflow-subject-runs:${run.id}`)).not.toBeNull());
            const findWait = () => screen.findAllByProps({ accessibilityLabel: `${t('workflows.destination.history.review')}. ${prompt}` })
                .find(node => typeof node.props.onPress === 'function');
            expect(findWait()).toBeDefined();
            expect(reads.map(({ home, accountId, body }) => ({ home, accountId, body }))).toEqual([{
                home: 'addressed',
                accountId,
                body: expect.objectContaining({
                    operation: 'list', subjectIndex: projectTriageEntryAutomationSubjectV1(serverIdentityId, subject),
                    includeSubjectActiveWaits: true, request: expect.not.objectContaining({ subject }),
                }),
            }]);
            response = { ...page, runs: [{ ...run, revision: 2, attentionRequired: false, invocationAttentionRequired: false }],
                invocationProgressByRunId: { [run.id]: [] } };
            await act(async () => publishHomeAccountChange(home.homes.addressed!.id, [`workflow-run:${run.id}`]));
            await vi.waitFor(() => expect(findWait()).toBeUndefined());
            expect(screen.findByTestId(`workflow-subject-runs:${run.id}`)).not.toBeNull();
            expect(reads).toHaveLength(2);
            expect(reads[1]).toMatchObject({ home: 'addressed', accountId, body: {
                operation: 'list', subjectIndex: projectTriageEntryAutomationSubjectV1(serverIdentityId, subject),
                request: expect.objectContaining({ runIds: [run.id] }),
            } });
        } finally {
            await screen.unmount();
        }
    } finally {
        account.dispose();
        await home.dispose();
    }
});
