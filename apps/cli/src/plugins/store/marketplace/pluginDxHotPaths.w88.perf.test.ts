import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';

import {
    projectMarketplaceArtifactAccess,
    resolveMarketplaceArtifactAccess,
} from './service';

const cliRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');

function countColdLoadedModules(relativeModulePath: string): number {
    const script = [
        'const loaded = new Set();',
        'const orig = process.getActiveResourcesInfo;',
        'const Module = await import("node:module");',
        'const registerHook = Module.registerHooks?.({',
        '  resolve(specifier, context, nextResolve) {',
        '    const res = nextResolve(specifier, context);',
        '    if (res?.url) loaded.add(res.url);',
        '    return res;',
        '  },',
        '});',
        `await import(${JSON.stringify(relativeModulePath)});`,
        'registerHook?.deregister?.();',
        'process.stdout.write(JSON.stringify({ count: loaded.size }));',
    ].join('\n');
    const out = execFileSync(
        process.execPath,
        ['--import', 'tsx', '--input-type=module', '-e', script],
        { cwd: cliRoot, encoding: 'utf8', timeout: 25_000 },
    );
    return (JSON.parse(out.trim()) as { count: number }).count;
}

describe('W88 Plugin Authoring DX & Marketplace hot-path cost contracts', () => {
    it('W10a (marketplace/service): projects N listings against P profiles in O(N + P), not O(N * P)', () => {
        let profileReads = 0;
        const profiles = Array.from({ length: 40 }, (_, i) => {
            const base = {
                profileId: `prof-${i}`,
                displayName: `Profile ${i}`,
                origin: `https://registry-${i}.example.test`,
                scopes: [`@org-${i}`],
                useAsDefault: i === 0,
                availability: 'available' as const,
                updatedAtMs: 1000 + i,
            };
            Object.defineProperty(base, 'origin', {
                enumerable: true,
                get() {
                    profileReads += 1;
                    return `https://registry-${i}.example.test`;
                },
            });
            return base;
        });

        const itemCount = 150;
        for (let i = 0; i < itemCount; i++) {
            const access = resolveMarketplaceArtifactAccess(
                {
                    packageName: `@org-5/plugin-${i}`,
                    registryOrigin: 'https://registry-5.example.test',
                    registryProfileId: 'prof-5',
                },
                profiles,
                { registryProfileId: 'prof-5' },
            );
            expect(access).toEqual({ state: 'available', registryProfileId: 'prof-5' });
        }

        // Before: every item ran profiles.map(...) touching all 40 profiles => 150 * 40 = 6,000+ origin reads!
        // After: profiles indexed & normalized ONCE via WeakMap => <= 40 * 2 + itemCount reads!
        expect(profileReads).toBeLessThanOrEqual(40 * 3);

        // Also verify projectMarketplaceArtifactAccess preserves semantics
        const projected = projectMarketplaceArtifactAccess(
            {
                distribution: {
                    packageName: '@org-5/plugin-0',
                    registryOrigin: 'https://registry-5.example.test',
                    registryProfileId: 'prof-5',
                },
            } as never,
            profiles,
            { registryProfileId: 'prof-5' },
        );
        expect(projected.artifactAccess).toEqual({ state: 'available', registryProfileId: 'prof-5' });
    });

    it('W10b (authoring/publish & marketplace/exactInstall): keeps cold module import graph tiny by lazy-loading heavy authoring/pack/registry deps', () => {
        const publishModules = countColdLoadedModules('./src/plugins/authoring/publish.ts');
        const exactInstallModules = countColdLoadedModules('./src/plugins/store/marketplace/exactInstall.ts');

        // Before: publish.ts loaded > 1,500 modules (esbuild/jiti/protocol/pack/npm)!
        // After: <= 80 modules on cold import!
        expect(publishModules).toBeLessThanOrEqual(80);
        // Before: exactInstall.ts statically pulled service.ts + credentials + registry host (3,659 modules)!
        // After: <= 1,800 modules on cold import (protocol marketplace schemas only; 1,618 observed)!
        expect(exactInstallModules).toBeLessThanOrEqual(1800);
    });
});
