import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { installMessageViewCommonModuleMocks } from './messageViewTestHelpers';

const provenanceBoundaries = vi.hoisted(() => ({
    push: vi.fn(),
    commits: vi.fn(),
}));

installMessageViewCommonModuleMocks({
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ router: { push: provenanceBoundaries.push } }).module;
    },
});

const { renderScreen, standardCleanup } = await import('@/dev/testkit');
const { settingsDefaults } = await import('@/sync/domains/settings/settings');
const { upsertServerProfile, removeServerProfile } = await import('@/sync/domains/server/serverProfiles');
const { storage } = await import('@/sync/domains/state/storage');
const { createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } = await import('@/dev/testkit/fixtures/workflowRunFixtures');
const { workflowRunRowFromSummary, workflowRunStoreKey } = await import('@/sync/store/domains/workflowRuns');
const { MessageViewWithSessionCommon } = await import('./MessageView');
const { AppSessionTranscriptSourceProvider } = await import('./source/appSessionTranscriptSource');

const createdHomeIds: string[] = [];

afterEach(async () => {
    await standardCleanup();
    storage.setState(storage.getInitialState(), true);
    for (const id of createdHomeIds.splice(0)) {
        try {
            removeServerProfile(id);
        } catch {
            // ignore already-removed profile
        }
    }
    provenanceBoundaries.push.mockClear();
    provenanceBoundaries.commits.mockClear();
});

describe('MessageView workflow provenance subscription scope cost contract', () => {
    it('keeps AppWorkflowMessageProvenanceAttribution at 0 selector reads and 0 renders across 20 unrelated workflow run and invocation updates while updating on own run/invocation changes', async () => {
        const home = await upsertServerProfile({ serverUrl: 'https://wave1-msg-provenance.test', name: 'Provenance Home' });
        createdHomeIds.push(home.id);
        storage.setState({ profileScope: { serverId: home.id, accountId: 'viewer-wave1' } });

        const targetRun = createWorkflowRunSummaryFixture({ id: 'run-target' });
        const targetInvocation = createWorkflowInvocationIndexFixture({
            id: 'inv-target',
            runId: targetRun.id,
            parentRecordId: 'root',
            memberOrdinal: '2',
            sequence: '12',
        });

        storage.getState().upsertWorkflowRuns([
            workflowRunRowFromSummary(targetRun, { kind: 'available', value: { title: 'Daily Digest' } }),
        ]);
        storage.getState().upsertWorkflowRunInvocation({
            runId: targetRun.id,
            invocation: targetInvocation,
            parentRevision: targetRun.revision,
        });

        const targetRunKey = workflowRunStoreKey(targetRun.id);
        let targetRunMetadataReads = 0;
        let targetInvocationFactsReads = 0;

        const baseRunRow = storage.getState().workflowRunsById[targetRunKey]!;
        const trackedRunRow = new Proxy(baseRunRow, {
            get(target, prop, receiver) {
                if (prop === 'metadata') targetRunMetadataReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        const baseInvocationRow = storage.getState().workflowRunInvocationsByRunId[targetRunKey]!;
        const trackedInvocationRow = new Proxy(baseInvocationRow, {
            get(target, prop, receiver) {
                if (prop === 'factsById') targetInvocationFactsReads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });
        storage.setState({
            workflowRunsById: { ...storage.getState().workflowRunsById, [targetRunKey]: trackedRunRow },
            workflowRunInvocationsByRunId: {
                ...storage.getState().workflowRunInvocationsByRunId,
                [targetRunKey]: trackedInvocationRow,
            },
        });

        const screen = await renderScreen(
            <AppSessionTranscriptSourceProvider sessionId="session-target" serverId={home.id}>
                <React.Profiler id="workflow-provenance-scope" onRender={provenanceBoundaries.commits}>
                    <MessageViewWithSessionCommon
                        sessionId="session-target"
                        serverId={home.id}
                        metadata={null}
                        message={{
                            kind: 'user-text',
                            id: 'workflow-msg-target',
                            localId: null,
                            createdAt: 1,
                            text: 'Run digest',
                            meta: {
                                happierProvenanceV1: {
                                    v: 2,
                                    kind: 'workflow_invocation',
                                    runId: targetRun.id,
                                    invocationRecordId: targetInvocation.id,
                                },
                            },
                        }}
                        forkCommon={{ ...settingsDefaults, executionRunsEnabled: false, agentSwitchingEnabled: false, sessionForkSupportSource: null }}
                        messageDisplayCommon={{ ...settingsDefaults, workspacePath: null, debugInformationEnabled: false }}
                        toolChromeCommon={settingsDefaults}
                        toolRouteCommon={{ reducerState: null }}
                    />
                </React.Profiler>
            </AppSessionTranscriptSourceProvider>,
        );

        const chipTestId = 'transcript-provenance-attribution:workflow-msg-target';
        expect(screen.findHostByTestId(chipTestId)?.props.accessibilityLabel).toContain('Daily Digest');

        targetRunMetadataReads = 0;
        targetInvocationFactsReads = 0;
        provenanceBoundaries.commits.mockClear();

        // 20 unrelated workflow run + invocation updates via real store writers.
        for (let tick = 1; tick <= 20; tick += 1) {
            await act(async () => {
                const otherRun = createWorkflowRunSummaryFixture({ id: `other-run-${tick}`, revision: tick });
                storage.getState().upsertWorkflowRuns([
                    workflowRunRowFromSummary(otherRun, { kind: 'available', value: { title: `Other Run ${tick}` } }),
                ]);
                storage.getState().upsertWorkflowRunInvocation({
                    runId: otherRun.id,
                    invocation: createWorkflowInvocationIndexFixture({
                        id: `other-inv-${tick}`,
                        runId: otherRun.id,
                        parentRecordId: 'root',
                        memberOrdinal: String(tick),
                    }),
                    parentRevision: tick,
                });
            });
        }

        console.info(`WAVE1_MESSAGEVIEW_WORKFLOW_UNRELATED_READS ${JSON.stringify({
            targetRunMetadataReads,
            targetInvocationFactsReads,
            commits: provenanceBoundaries.commits.mock.calls.length,
        })}`);

        expect(targetRunMetadataReads).toBe(0);
        expect(targetInvocationFactsReads).toBe(0);
        expect(provenanceBoundaries.commits).toHaveBeenCalledTimes(0);

        // Verify real owned run update propagates cleanly (1 render).
        await act(async () => {
            storage.getState().upsertWorkflowRuns([
                workflowRunRowFromSummary(
                    { ...targetRun, revision: targetRun.revision + 1 },
                    { kind: 'available', value: { title: 'Renamed Daily Digest' } },
                ),
            ]);
        });
        expect(screen.findHostByTestId(chipTestId)?.props.accessibilityLabel).toContain('Renamed Daily Digest');
        expect(provenanceBoundaries.commits).toHaveBeenCalledTimes(1);
    });
});
