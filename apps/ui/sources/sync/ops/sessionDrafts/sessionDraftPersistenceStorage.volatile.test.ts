import { beforeEach, describe, expect, it, vi } from 'vitest';

// Browser records are the web build's draft store, so the runtime under test is web.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock(
        {
            Platform: {
                OS: 'web' as const,
            },
        }
    );
});

async function load() {
    vi.resetModules();
    const persistence = await import('@/sync/domains/state/persistenceStorage');
    const drafts = await import('./sessionDraftPersistenceStorage');
    const demo = await import('@/sync/domains/state/demoRuntimeInstallation');
    return { persistence, drafts, demo };
}

describe('session draft storage selection', () => {
    beforeEach(() => vi.resetModules());

    it('uses the volatile app store, not browser records, once the demo runtime is installed', async () => {
        const { persistence, drafts, demo } = await load();
        demo.markDemoRuntimeInstalled();
        expect(drafts.getSessionDraftPersistenceStorage()).toBe(persistence.getPersistenceStorage());
    });

    it('keeps browser records on a normal web runtime', async () => {
        const { persistence, drafts } = await load();
        expect(drafts.getSessionDraftPersistenceStorage()).not.toBe(persistence.getPersistenceStorage());
    });
});
