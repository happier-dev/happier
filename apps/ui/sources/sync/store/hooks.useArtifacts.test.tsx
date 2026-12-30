import { afterEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderHook, standardCleanup } from '@/dev/testkit';
import { createUsageNoticeArtifactFixture } from '@/dev/testkit/fixtures/usageNoticeFixtures';
import { useArtifacts, useArtifactsCount } from '@/sync/domains/state/storage';
import { storage } from '@/sync/domains/state/storageStore';

afterEach(() => {
    vi.restoreAllMocks();
    standardCleanup();
});

describe('useArtifacts', () => {
    it('publishes available Artifact rows while unrelated initial Sync work is still pending', async () => {
        const previousState = storage.getState();
        const openNotice = createUsageNoticeArtifactFixture({ id: 'open-notice' });
        const draft = createUsageNoticeArtifactFixture({ id: 'draft-notice', draft: true });
        try {
            storage.setState((state) => ({
                ...state,
                isDataReady: false,
                artifactsLoaded: true,
                artifacts: {
                    [openNotice.id]: openNotice,
                    [draft.id]: draft,
                },
            }));

            const hook = await renderHook(() => useArtifacts());

            expect(hook.getCurrent()).toEqual([openNotice]);
            await hook.unmount();
        } finally {
            storage.setState(previousState, true);
        }
    });

    it('scopes useArtifactsCount to artifacts changes and tracks draft transitions and deletes', async () => {
        const previousState = storage.getState();
        const a1 = createUsageNoticeArtifactFixture({ id: 'art-1', draft: false });
        const a2 = createUsageNoticeArtifactFixture({ id: 'art-2', draft: false });
        const d1 = createUsageNoticeArtifactFixture({ id: 'art-draft-1', draft: true });
        let artifactMapEnumerations = 0;
        const wrapTracked = <T extends Record<string, unknown>>(obj: T): T => new Proxy(obj, {
            ownKeys(target) {
                artifactMapEnumerations += 1;
                return Reflect.ownKeys(target);
            },
        });
        try {
            storage.setState((state) => ({
                ...state,
                artifacts: wrapTracked({ [a1.id]: a1, [a2.id]: a2, [d1.id]: d1 }),
            }));

            let renders = 0;
            const hook = await renderHook(() => {
                renders += 1;
                return useArtifactsCount();
            });

            expect(hook.getCurrent()).toBe(2);
            const baselineRenders = renders;
            artifactMapEnumerations = 0;

            // Unrelated Session/Machine/socket ticks must not evaluate or re-render useArtifactsCount.
            for (let i = 0; i < 10; i += 1) {
                await act(async () => {
                    storage.setState((state) => ({
                        ...state,
                        socketLastConnectedAt: 1_000 + i,
                    }));
                });
            }
            expect(artifactMapEnumerations).toBe(0);
            expect(renders).toBe(baselineRenders);

            // Adding a non-draft artifact increments count; adding a draft does not,
            // without allocating intermediate Object.values / Array.prototype.filter arrays.
            const valuesSpy = vi.spyOn(Object, 'values');
            const filterSpy = vi.spyOn(Array.prototype, 'filter');
            const a3 = createUsageNoticeArtifactFixture({ id: 'art-3', draft: false });
            const d2 = createUsageNoticeArtifactFixture({ id: 'art-draft-2', draft: true });
            try {
                await act(async () => {
                    storage.setState((state) => ({
                        ...state,
                        artifacts: { ...state.artifacts, [a3.id]: a3 },
                    }));
                });
                expect(hook.getCurrent()).toBe(3);

                const rendersBeforeDraftAdd = renders;
                await act(async () => {
                    storage.setState((state) => ({
                        ...state,
                        artifacts: { ...state.artifacts, [d2.id]: d2 },
                    }));
                });
                expect(hook.getCurrent()).toBe(3);
                expect(renders).toBe(rendersBeforeDraftAdd);
                expect(valuesSpy).not.toHaveBeenCalled();
                expect(filterSpy).not.toHaveBeenCalled();
            } finally {
                valuesSpy.mockRestore();
                filterSpy.mockRestore();
            }

            // Draft -> published increments; published -> draft decrements.
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    artifacts: { ...state.artifacts, [d2.id]: { ...d2, draft: false } },
                }));
            });
            expect(hook.getCurrent()).toBe(4);

            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    artifacts: { ...state.artifacts, [a1.id]: { ...a1, draft: true } },
                }));
            });
            expect(hook.getCurrent()).toBe(3);

            // Deleting a non-draft decrements; deleting a draft leaves count unchanged.
            await act(async () => {
                storage.setState((state) => {
                    const next = { ...state.artifacts };
                    delete next[a2.id];
                    return { ...state, artifacts: next };
                });
            });
            expect(hook.getCurrent()).toBe(2);

            const rendersBeforeDraftDelete = renders;
            await act(async () => {
                storage.setState((state) => {
                    const next = { ...state.artifacts };
                    delete next[d1.id];
                    return { ...state, artifacts: next };
                });
            });
            expect(hook.getCurrent()).toBe(2);
            expect(renders).toBe(rendersBeforeDraftDelete);

            // Clearing all artifacts returns 0.
            await act(async () => {
                storage.setState((state) => ({
                    ...state,
                    artifacts: {},
                }));
            });
            expect(hook.getCurrent()).toBe(0);

            await hook.unmount();
        } finally {
            storage.setState(previousState, true);
        }
    });
});
