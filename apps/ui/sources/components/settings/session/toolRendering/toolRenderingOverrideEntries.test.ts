import { describe, expect, it, vi } from 'vitest';
import { resolveToolRenderingOverrideEntries } from './toolRenderingOverrideEntries';

vi.mock('@expo/vector-icons', () => ({
    Ionicons: () => null,
    Octicons: () => null,
}));

// The catalog imports native UI primitives; keep its labels and normalization real.
vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock();
});
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

describe('resolveToolRenderingOverrideEntries', () => {
    it('distinguishes independently configurable tools with the same transcript title', () => {
        const entries = resolveToolRenderingOverrideEntries();
        const edit = entries.find((entry) => entry.toolName === 'Edit');
        const multiEdit = entries.find((entry) => entry.toolName === 'MultiEdit');

        expect(edit).toBeDefined();
        expect(multiEdit).toBeDefined();
        expect(edit?.title).not.toBe(multiEdit?.title);
        expect(new Set(entries.map((entry) => entry.title)).size)
            .toBe(entries.length);
    });
    it('covers normalized canonical tool names without stale omissions or alias duplicates', () => {
        const entries = resolveToolRenderingOverrideEntries();
        expect(entries).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ toolName: 'Delete' }),
                expect.objectContaining({ toolName: 'WorkspaceIndexingPermission' }),
                expect.objectContaining({ toolName: 'SubAgent' }),
            ]),
        );

        expect(entries.filter((entry) => entry.toolName === 'SubAgent')).toHaveLength(1);
    });
});
