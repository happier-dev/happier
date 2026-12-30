import * as React from 'react';
import { act } from 'react';
import { expect, it, onTestFinished, vi } from 'vitest';
import { HappierComposerChip } from '@happier-dev/plugin-ui/presentation';
import { SESSION_PERMISSION_MODE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionRequestEnvelopeV1Schema, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createSessionReadBatchFetchBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { storeBulkSessionComposerSeed } from '@/components/sessions/authoring/bulk/bulkSessionComposerHandoff';
import { t } from '@/text';
import type { SessionPermissionMode } from '@happier-dev/protocol/sessions/metadata/sessionPermissionModes';

import '@/sync/syncEngine';
import { flushHookEffects } from '@/dev/testkit/hooks/flushHookEffects';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { serveAccountHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createSessionReadBatchHttpBoundary } from '@/dev/testkit/harness/sessionReadBatchHttpBoundary';
import { createPlainSessionByIdResponseFixture, createPlainSessionCurrentProjectionRecordFixture, createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createCommittedFiberRenderCounter, readTestRendererRoot } from '@/dev/testkit/performance/committedFiberCounts';
import { useHydratedBulkSessionAuthoringFacts } from '@/components/sessions/authoring/bulk/useHydratedBulkSessionAuthoringFacts';
import { useCrossSessionAuthoringFieldControl } from '@/components/sessions/authoring/controls/useCrossSessionAuthoringFieldControl';
import { storage } from '@/sync/domains/state/storageStore';
import { useBulkSessionControlTargets } from './BulkSessionControlTargets';
import { useBulkSessionTargetNames } from './useBulkSessionTargetIdentities';

const route = vi.hoisted(() => ({ dataId: '' }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => route,
}).module);

it('previews how many Sessions receive a permission change without sending a message', async () => {
    const homes = createHomeGovernanceHarness();
    const request = createSessionReadBatchFetchBoundary(homes.request);
    installHomeGovernanceBoundaries({ ...homes, request });
    onTestFinished(() => homes.reset());
    await import('@/sync/ops/actions/defaultActionExecutor');
    const sessionId = 'shared-session';
    const delivered: unknown[] = [];
    const targets = [];
    for (const accountId of ['alice', 'bob']) {
        const serverUrl = `https://bulk-preview-${accountId}.test`;
        const machineId = `${accountId}-machine`;
        const serverId = await homes.addHome({
            name: accountId, serverUrl, accountId, serverIdentityId: `srv_bulk_preview_${accountId}`,
            active: accountId === 'alice', currentAccount: true,
        });
        const actionId = SESSION_PERMISSION_MODE_SET_ACTION_ID_V1;
        homes.answer(serverId, `POST /v1/actions/${actionId}`, { select: (body) => {
            const { requestId, target, input } = ExternalActionRequestEnvelopeV1Schema.parse(body);
            delivered.push({ serverId, target, input });
            return { body: ExternalActionResponseEnvelopeV1Schema.parse({
                v: 1, actionId, requestId, execution: { ok: true, result: { ok: true, updatedAt: 123 } },
            }) };
        } });
        const session = createSessionFixture({ id: sessionId, active: true,
            metadata: { path: '/repo', host: 'host', machineId, flavor: 'codex' },
        });
        homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: createPlainSessionByIdResponseFixture(session) });
        targets.push({ serverId, sessionId });
    }
    const skipped = { serverId: targets[0]!.serverId, sessionId: 'refused-session' };
    homes.answer(skipped.serverId, `/v2/sessions/${skipped.sessionId}`, { status: 403, body: { error: 'forbidden' } });
    const connection = await restoreServerAccountForTest({
        serverUrl: 'https://bulk-preview-alice.test', accountId: 'alice',
        additionalRequestOrigins: ['https://bulk-preview-bob.test'], request,
        credentials: { token: createAccountTokenForTests('alice', { currentAccount: true }) },
    });
    onTestFinished(() => connection.dispose());
    const { BulkSessionComposeRoute } = await import('./BulkSessionComposeScreen');
    const { AgentInput } = await import('@/components/sessions/agentInput');
    route.dataId = storeBulkSessionComposerSeed({ targets: [...targets, skipped] });
    const screen = await renderScreen(<BulkSessionComposeRoute />);
    onTestFinished(() => screen.unmount());
    const composer = () => screen.findByType<typeof AgentInput>(AgentInput);
    await waitForHomeGovernance(() => expect(composer().props.allowedPermissionModes).toContain('read-only'));

    await act(async () => { composer().props.onPermissionModeChange?.('read-only'); });
    const preview = screen.getTextContent();
    expect(composer().props.isSendDisabled).toBe(false);
    await act(async () => { composer().props.onSend?.(); });
    await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('session.participants.bulk.summaryChanged', { count: 2 })));
    expect(screen.findByTestId('bulk-compose-results-skipped')).not.toBeNull();
    expect(delivered).toHaveLength(2);
    expect(delivered).toEqual(expect.arrayContaining(targets.map(({ serverId }) => ({
        serverId, target: { kind: 'session', sessionId }, input: { sessionId, permissionMode: 'read-only', applyTiming: 'immediate' },
    }))));
    expect(preview).toContain(t('session.participants.bulk.willApply', { count: 2 }));
});

it('keeps probes and chips quiet on unrelated target publications and intersects once on an authoring change', async () => {
    let permissionMode: SessionPermissionMode = 'default';
    let metadataVersion = 1;
    let catalogRevision = 1;
    let title = 'First target';
    const sessionIds = ['a', 'b', 'c'];
    const boundary = createSessionReadBatchHttpBoundary(request => {
        const id = request.path.match(/^\/v2\/sessions\/([abc])$/)?.[1];
        if (!id) return undefined;
        return Response.json({ session: createPlainSessionCurrentProjectionRecordFixture({
            id, active: true, metadataVersion: id === 'a' ? metadataVersion : 1,
            metadata: { path: '/repo', host: 'host', flavor: 'codex', machineId: 'machine',
                permissionMode: id === 'a' ? permissionMode : 'default',
                sessionModelsV1: { v: 1, agentId: 'codex', updatedAt: catalogRevision, currentModelId: 'default',
                    availableModels: [{ id: 'default', name: 'Default' }, { id: 'other', name: `Other ${catalogRevision}` }] },
            },
        }) });
    });
    const homes = await serveAccountHomes({
        homes: [{ key: 'home', serverUrl: 'https://bulk-controls.test', accountId: 'account' }],
        route: request => boundary.handle(request),
    });
    onTestFinished(() => homes.dispose());
    const previous = storage.getState();
    onTestFinished(() => storage.setState(previous, true));
    const serverId = homes.homes.home!.id;
    const addresses = sessionIds.map(sessionId => ({ serverId, sessionId }));
    const row = createSessionFixture({ id: 'a', serverId, metadataVersion,
        metadata: { path: '/repo', host: 'host', name: title } });
    storage.setState({ sessionListRowsByServerId: { [serverId]: { a: row } } });

    const counts = createCommittedFiberRenderCounter();
    let readRoot: ReturnType<typeof readTestRendererRoot> | undefined;
    const selections: string[] = [];
    let firstTargetName: string | undefined;
    function ComposerControls() {
        const { facts } = useHydratedBulkSessionAuthoringFacts(addresses);
        [firstTargetName] = useBulkSessionTargetNames(addresses);
        const { targets, probes } = useBulkSessionControlTargets(facts);
        const control = useCrossSessionAuthoringFieldControl({
            field: 'permissionMode', targets: targets ?? noTargets, agentSwitchingEnabled: true, mixedLabel: 'Mixed',
        });
        const label = control.kind === 'options' ? control.unselectedLabel ?? control.selectedOptionId : '';
        React.useEffect(() => { selections.push(label); }, [control, label]);
        return <>{probes}<HappierComposerChip onPress={noop} accessibilityLabel={label} /></>;
    }
    const screen = await renderScreen(<React.Profiler id="bulk-controls"
        onRender={() => { if (readRoot) counts.onCommitRoot(readRoot()); }}>
        <ComposerControls />
    </React.Profiler>);
    onTestFinished(() => screen.unmount());
    await expect.poll(() => selections.at(-1)).toBe('default');
    await flushHookEffects();
    readRoot = readTestRendererRoot(screen.tree.root);
    const publish = async (seq: number) => {
        await act(async () => storage.setState({ sessionListRowsByServerId: {
            [serverId]: { a: {
                ...row, seq, updatedAt: seq, metadataVersion, thinking: seq % 2 === 0,
                metadata: { ...row.metadata!, name: title },
            } },
        } }));
        await flushHookEffects();
    };

    counts.start();
    selections.length = 0;
    for (let seq = 2; seq <= 51; seq++) await publish(seq);
    const initialReads = boundary.componentRequests.length;
    catalogRevision++;
    metadataVersion++;
    await publish(52);
    await expect.poll(() => boundary.componentRequests.length).toBeGreaterThan(initialReads);
    await flushHookEffects();
    expect.soft({
        probes: counts.read().renders.get('MachineProbe') ?? 0,
        chips: counts.read().rendersFor(HappierComposerChip),
        intersections: selections,
    }).toEqual({ probes: 0, chips: 0, intersections: [] });

    counts.start();
    title = 'Renamed target';
    metadataVersion++;
    await publish(53);
    expect(firstTargetName).toBe('Renamed target');
    expect.soft(counts.read().renders.get('MachineProbe') ?? 0).toBe(0);

    counts.start();
    permissionMode = 'read-only';
    metadataVersion++;
    await publish(54);
    await expect.poll(() => selections.at(-1)).toBe('Mixed');
    expect(selections).toEqual(['Mixed']);
    expect(counts.read().rendersFor(HappierComposerChip)).toBeGreaterThan(0);
});

const noTargets = Object.freeze([]);
const noop = () => {};
