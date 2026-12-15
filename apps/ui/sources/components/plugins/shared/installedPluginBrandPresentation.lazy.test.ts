import {
    PluginProjectionInstalledPackageV2Schema,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { computePluginUiArtifactSha256DigestV1 } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createValidPluginBrandPngFixture, renderHook } from '@/dev/testkit';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';

const lazyMarks = vi.hoisted(() => ({
    inspectorLoads: 0,
    siblingLoads: 0,
    inspectorBytes: null as Uint8Array | null,
    siblingBytes: null as Uint8Array | null,
    tampered: false,
}));

vi.mock('@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts', () => ({
    BUNDLED_PLUGIN_UI_APP_ARTIFACTS: [],
    BUNDLED_PLUGIN_UI_APP_DECLARATIONS: [],
    BUNDLED_PLUGIN_PACKAGED_RESOURCES: [],
    BUNDLED_PLUGIN_BRAND_MARKS: [
        {
            pluginId: 'happier.inspector',
            displayName: 'Inspector',
            resourceId: 'brand-icon',
            releaseVersion: '1.0.0',
            get digest() {
                return computePluginUiArtifactSha256DigestV1(lazyMarks.inspectorBytes!);
            },
            loadBytes: async () => {
                lazyMarks.inspectorLoads += 1;
                if (lazyMarks.tampered) return new Uint8Array([1, 2, 3, 4]);
                return lazyMarks.inspectorBytes!;
            },
        },
        {
            pluginId: 'happier.unrelated.sibling',
            displayName: 'Sibling',
            resourceId: 'brand-icon',
            releaseVersion: '1.0.0',
            get digest() {
                return computePluginUiArtifactSha256DigestV1(lazyMarks.siblingBytes!);
            },
            loadBytes: async () => {
                lazyMarks.siblingLoads += 1;
                return lazyMarks.siblingBytes!;
            },
        },
    ],
}));

import {
    peekLoadedBundledPluginUiArtifacts,
    resetLoadedBundledPluginUiArtifactsForTests,
} from '@/sync/domains/plugins/availability/bundledPluginUiArtifactsLoader';
import {
    clearAdmittedBundledBrandsForTests,
    readInstalledPluginBrandPresentation,
    useBundledPluginBrandPresentation,
    useBundledPluginBrandPresentationResolution,
    useInstalledPluginBrandPresentation,
} from './installedPluginBrandPresentation';

function createLifetime(): ActiveServerAccountScopeLifetime {
    return {
        scope: { serverId: 'srv-1', accountId: 'acc-1' },
        isCurrent: () => true,
        onRetire: () => ({ dispose: () => undefined }),
    };
}

describe('lazy bundled plugin brand presentation', () => {
    beforeEach(() => {
        lazyMarks.inspectorLoads = 0;
        lazyMarks.siblingLoads = 0;
        lazyMarks.inspectorBytes = createValidPluginBrandPngFixture();
        lazyMarks.siblingBytes = createValidPluginBrandPngFixture();
        lazyMarks.tampered = false;
        resetLoadedBundledPluginUiArtifactsForTests();
        clearAdmittedBundledBrandsForTests();
    });

    afterEach(() => {
        clearAdmittedBundledBrandsForTests();
    });

    it('loads the inventory chunk and only the requested brand asset on demand, then caches synchronously on remount', async () => {
        expect(peekLoadedBundledPluginUiArtifacts()).toBeNull();
        expect(lazyMarks.inspectorLoads).toBe(0);
        expect(lazyMarks.siblingLoads).toBe(0);

        const first = await renderHook(() => useBundledPluginBrandPresentation('happier.inspector', 'Inspector'));
        try {
            await vi.waitFor(() => {
                expect(first.getCurrent()?.bytes).toEqual(lazyMarks.inspectorBytes);
            });
            expect(lazyMarks.inspectorLoads).toBe(1);
            expect(lazyMarks.siblingLoads).toBe(0);
        } finally {
            await first.unmount();
        }

        // Remount hits the admitted LRU cache synchronously on first render with 0 additional asset loads.
        const seen: Array<ReturnType<typeof useBundledPluginBrandPresentation>> = [];
        const second = await renderHook(() => {
            const value = useBundledPluginBrandPresentation('happier.inspector', 'Inspector');
            seen.push(value);
            return value;
        });
        try {
            expect(seen[0]?.bytes).toEqual(lazyMarks.inspectorBytes);
            expect(lazyMarks.inspectorLoads).toBe(1);
            expect(lazyMarks.siblingLoads).toBe(0);
        } finally {
            await second.unmount();
        }
    });

    it('deduplicates concurrent in-flight loadBytes calls for the same bundled brand mark', async () => {
        const hook = await renderHook(() => ({
            a: useBundledPluginBrandPresentation('happier.inspector', 'Inspector A'),
            b: useBundledPluginBrandPresentation('happier.inspector', 'Inspector B'),
        }));
        try {
            await vi.waitFor(() => {
                expect(hook.getCurrent().a?.bytes).toEqual(lazyMarks.inspectorBytes);
                expect(hook.getCurrent().b?.bytes).toEqual(lazyMarks.inspectorBytes);
            });
            expect(lazyMarks.inspectorLoads).toBe(1);
            expect(lazyMarks.siblingLoads).toBe(0);
        } finally {
            await hook.unmount();
        }
    });

    it('settles an unmarked package so its declared glyph can replace the temporary blank slot', async () => {
        const seen: Array<ReturnType<typeof useBundledPluginBrandPresentationResolution>> = [];
        const hook = await renderHook(() => {
            const resolution = useBundledPluginBrandPresentationResolution('happier.unmarked');
            seen.push(resolution);
            return resolution;
        });
        try {
            expect(seen[0]).toEqual({ presentation: null, resolving: true });
            await vi.waitFor(() => expect(hook.getCurrent()).toEqual({ presentation: null, resolving: false }));
            expect(lazyMarks.inspectorLoads + lazyMarks.siblingLoads).toBe(0);
        } finally {
            await hook.unmount();
        }
    });

    it('resolves installed bundled packages via lazy loadBytes and fails closed on digest mismatch', async () => {
        const controller = new AbortController();
        const pkg = PluginProjectionInstalledPackageV2Schema.parse({
            id: 'happier.inspector',
            displayName: 'Inspector',
            version: '1.0.0',
            enabled: true,
            source: { kind: 'bundled', locator: '@happier-dev/plugins-inspector' },
        });
        const input = {
            installedPackage: pkg,
            machineId: null,
            signal: controller.signal,
            accountLifetime: createLifetime(),
            isCurrent: () => true,
        };

        const seen: Array<ReturnType<typeof useInstalledPluginBrandPresentation>> = [];
        const hook = await renderHook(() => {
            const presentation = useInstalledPluginBrandPresentation(input);
            seen.push(presentation);
            return presentation;
        });
        try {
            // The slot stays blank until the declared artwork arrives; a letter would read as a package without any.
            expect(seen[0]).toEqual({ displayName: 'Inspector', resolving: true });
            await vi.waitFor(() => {
                expect(hook.getCurrent()).toMatchObject({
                    displayName: 'Inspector',
                    bytes: lazyMarks.inspectorBytes,
                });
            });
            expect(lazyMarks.inspectorLoads).toBe(1);
            expect(lazyMarks.siblingLoads).toBe(0);
        } finally {
            await hook.unmount();
        }

        // Tampered bytes must be rejected by digest verification and fall back to neutral text identity.
        clearAdmittedBundledBrandsForTests();
        lazyMarks.tampered = true;
        let result: Awaited<ReturnType<typeof readInstalledPluginBrandPresentation>> = null;
        await act(async () => {
            result = await readInstalledPluginBrandPresentation(input);
        });
        expect(result).toEqual({ displayName: 'Inspector' });
        expect((result as { bytes?: Uint8Array } | null)?.bytes).toBeUndefined();
    });
});
