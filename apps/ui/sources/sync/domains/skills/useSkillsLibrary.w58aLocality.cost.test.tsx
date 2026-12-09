import { afterEach, expect, it, vi } from 'vitest';
import { act, renderHook, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';

installDisconnectedServerSocketBoundary();
const nativeScan = vi.hoisted(() => vi.fn<(input: unknown) => Promise<unknown>>());
vi.mock('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc', () => ({ machineRpcWithServerScope: nativeScan }));

const { storage } = await import('@/sync/domains/state/storage');
const { useSkillsLibrary } = await import('./useSkillsLibrary');

afterEach(() => {
    standardCleanup();
});

it('targeted useSkillsLibrary({ skillIds }) executes 0 re-renders across 25 unrelated artifact & skill revision updates, and reacts to its own skill', async () => {
    const previousState = storage.getState();
    const scope = { serverId: 'server-w58a-skills', accountId: 'account-w58a-skills' };
    try {
        storage.setState({
            settingsScope: scope,
            profileScope: scope,
            isDataReady: true,
            artifactsLoaded: true,
        });

        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useSkillsLibrary(scope, { enabled: false, skillIds: ['visible-skill'] });
        }, { flushOptions: { cycles: 1, turns: 4 } });

        try {
            const settledRenders = renders;
            await act(async () => {
                for (let i = 0; i < 25; i += 1) {
                    storage.getState().addArtifact({
                        id: `unrelated-skill-${i}`,
                        kindHint: 'prompt_bundle.v2',
                        title: `Unrelated ${i}`,
                        header: {
                            v: 1,
                            kind: 'prompt_bundle.v2',
                            title: `Unrelated ${i}`,
                            bundleSchemaId: 'skills.skill_md_v1',
                        } as any,
                        headerVersion: 1,
                        bodyVersion: 1,
                        seq: i + 10,
                        createdAt: 1,
                        updatedAt: i + 10,
                        storageMode: 'plain',
                        isDecrypted: true,
                    });
                }
            });

            expect(renders - settledRenders).toBe(0);

            // Real-change control: updating the demanded skill artifact must wake the hook.
            const beforeTargetUpdate = renders;
            await act(async () => {
                storage.getState().addArtifact({
                    id: 'visible-skill',
                    kindHint: 'prompt_bundle.v2',
                    title: 'Visible Updated',
                    header: {
                        v: 1,
                        kind: 'prompt_bundle.v2',
                        title: 'Visible Updated',
                        bundleSchemaId: 'skills.skill_md_v1',
                    } as any,
                    headerVersion: 99,
                    bodyVersion: 1,
                    seq: 999,
                    createdAt: 1,
                    updatedAt: 999,
                    storageMode: 'plain',
                    isDecrypted: true,
                });
            });

            expect(renders).toBeGreaterThan(beforeTargetUpdate);
        } finally {
            await hook.unmount();
        }
    } finally {
        storage.setState(previousState);
    }
});
