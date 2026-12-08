import { describe, expect, it } from 'vitest';

import { resolvePluginStorePathLayout } from './pathLayout';

describe('resolvePluginStorePathLayout cache cost contract', () => {
    it('reuses the exact frozen layout object across repeated calls with identical path inputs and invalidates on any relevant env change', () => {
        const baseEnv: NodeJS.ProcessEnv = {
            HOME: '/tmp/happier-home-a',
            PATH: '/usr/bin',
        };
        const first = resolvePluginStorePathLayout('/tmp/happier-home-a/.happier', baseEnv);
        const second = resolvePluginStorePathLayout('/tmp/happier-home-a/.happier', {
            HOME: '/tmp/happier-home-a',
            PATH: '/usr/local/bin:/usr/bin',
            UNRELATED_VAR: 'changed',
        });

        expect(second).toBe(first);

        // Changing HAPPIER_MANAGED_TOOLS_ROOT must invalidate and return a fresh layout.
        const withExternalTools = resolvePluginStorePathLayout('/tmp/happier-home-a/.happier', {
            HOME: '/tmp/happier-home-a',
            HAPPIER_MANAGED_TOOLS_ROOT: '/opt/happier-tools',
        });
        expect(withExternalTools).not.toBe(first);
        expect(withExternalTools.generationsDir).toContain('/opt/happier-tools');

        // Changing happyHomeDir must invalidate and return a fresh layout.
        const differentHome = resolvePluginStorePathLayout('/tmp/happier-home-b/.happier', baseEnv);
        expect(differentHome).not.toBe(first);
        expect(differentHome.happyHomeDir).toBe('/tmp/happier-home-b/.happier');

        // Changing HOME must invalidate when it affects externalToolsRoot containment.
        const differentEnvHome = resolvePluginStorePathLayout('/tmp/happier-home-a/.happier', {
            HOME: '/tmp/happier-home-b',
        });
        expect(differentEnvHome).not.toBe(first);
    });
});
