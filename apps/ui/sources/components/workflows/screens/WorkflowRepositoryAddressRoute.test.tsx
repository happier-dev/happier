import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { storage } = await import('@/sync/domains/state/storageStore');
const { readRepositoryWorkflowEditorSeed } = await import('@/sync/domains/workflows/workflowRepositoryEditorSeed');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { WorkflowRepositoryAddressRoute } = await import('./WorkflowRepositoryAddressRoute');

const scope = { serverId: 'home', accountId: 'alice' };
const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const workflow = 'repo:.happier/workflows/export-as-csv.yaml';
const checkout = (serverId: string, rootPath: string) => ({
    id: 'ref-ledger', serverId, machineId: 'machine', rootPath, createdAtMs: 0, lastOpenedAtMs: null, label: null,
});
const initial = storage.getState();

beforeEach(() => storage.setState({ profileScope: scope, projectAccountRows: createProjectAccountRowsFixture(scope, { status: 'loading', coverage: 'unknown' }) }));
afterEach(() => { standardCleanup(); storage.setState(initial, true); });

async function open(projectSourceId = 'ref-ledger') {
    const seeds: string[] = [];
    const route = () => <WorkflowRepositoryAddressRoute projectSourceId={projectSourceId} workflow={workflow} lifetime={lifetime}
        onOpenCollection={() => {}}>{seedId => { seeds.push(seedId); return <></>; }}</WorkflowRepositoryAddressRoute>;
    const screen = await renderScreen(route());
    const state = () => screen.findAllByType(SurfaceStateCard).map(card => card.props.kind);
    const list = async (...workspaceRefs: ReturnType<typeof checkout>[]) => act(async () =>
        storage.setState({ projectAccountRows: createProjectAccountRowsFixture(scope, { workspaceRefs }) }));
    return { seeds, state, list };
}

describe('a Workflow file opened by its address', () => {
    it('waits for the Account\'s checkouts, then opens the file in the folder of the one addressed, once', async () => {
        const { seeds, state, list } = await open();
        expect(state()).toEqual(['loading']);
        await list(checkout('home', '/work/ledger'));
        await list(checkout('home', '/work/ledger'), { ...checkout('home', '/work/other'), id: 'ref-other' });
        expect(new Set(seeds).size).toBe(1);
        expect(readRepositoryWorkflowEditorSeed(seeds[0]!, scope)).toEqual({
            workflow, project: { machineId: 'machine', directory: '/work/ledger', workspaceRefId: 'ref-ledger' },
        });
    });

    it('says so when the Account holds no such checkout on this Home', async () => {
        const { seeds, state, list } = await open('ref-gone');
        await list(checkout('home', '/work/ledger'));
        expect(state()).toEqual(['unavailable']);
        expect(seeds).toEqual([]);
    });
});
