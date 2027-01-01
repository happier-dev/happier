import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkflowProjectTargetV1 } from '@happier-dev/protocol/workflows/workflowWorkspaceV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const { storage } = await import('@/sync/domains/state/storageStore');
const { SurfaceStateCard } = await import('@/components/ui/surfaces/SurfaceStateCard');
const { WorkflowRepositoryAddressRoute } = await import('./WorkflowRepositoryAddressRoute');

const scope = { serverId: 'home', accountId: 'alice' };
const lifetime: ServerAccountScopeLifetime = { scope, isCurrent: () => true, onRetire: () => ({ dispose: () => {} }) };
const checkout = (serverId: string, rootPath: string) => ({
    id: 'ref-ledger', serverId, machineId: 'machine', rootPath, createdAtMs: 0, lastOpenedAtMs: null, label: null,
});
const initial = storage.getState();

beforeEach(() => storage.setState({ profileScope: scope, projectAccountRows: createProjectAccountRowsFixture(scope, { status: 'loading', coverage: 'unknown' }) }));
afterEach(() => { standardCleanup(); storage.setState(initial, true); });

async function open(projectSourceId = 'ref-ledger', folder: Readonly<{ machineId?: string; rootPath?: string }> = {}) {
    const placements: WorkflowProjectTargetV1[] = [];
    const route = () => <WorkflowRepositoryAddressRoute projectSourceId={projectSourceId} {...folder} lifetime={lifetime}
        onOpenCollection={() => {}}>{project => { placements.push(project); return <></>; }}</WorkflowRepositoryAddressRoute>;
    const screen = await renderScreen(route());
    const state = () => screen.findAllByType(SurfaceStateCard).map(card => card.props.kind);
    const list = async (...workspaceRefs: ReturnType<typeof checkout>[]) => act(async () =>
        storage.setState({ projectAccountRows: createProjectAccountRowsFixture(scope, { workspaceRefs }) }));
    return { placements, state, list };
}

describe('a Workflow file opened by its address', () => {
    it('waits for the Account\'s checkouts, then resolves the addressed folder', async () => {
        const { placements, state, list } = await open();
        expect(state()).toEqual(['loading']);
        await list(checkout('home', '/work/ledger'));
        await list(checkout('home', '/work/ledger'), { ...checkout('home', '/work/other'), id: 'ref-other' });
        expect(placements.length).toBeGreaterThan(0);
        for (const project of placements) expect(project).toEqual({
            machineId: 'machine', directory: '/work/ledger', workspaceRefId: 'ref-ledger',
        });
    });

    it('says so when the Account holds no such checkout on this Home', async () => {
        const { placements, state, list } = await open('ref-gone');
        await list(checkout('home', '/work/ledger'));
        expect(state()).toEqual(['unavailable']);
        expect(placements).toEqual([]);
    });

    it('opens the folder through the Project that has it now when the addressed one is gone', async () => {
        const { placements, state, list } = await open('ref-gone', { machineId: 'machine', rootPath: '/work/ledger' });
        expect(state()).toEqual(['loading']);
        await list(checkout('home', '/work/ledger'));
        expect(placements.length).toBeGreaterThan(0);
        for (const project of placements) expect(project).toEqual({
            machineId: 'machine', directory: '/work/ledger', workspaceRefId: 'ref-ledger',
        });
    });
});
