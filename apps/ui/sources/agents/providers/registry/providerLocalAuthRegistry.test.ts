import { describe, expect, it } from 'vitest';
import { AGENT_IDS } from '@/agents/catalog/catalog';
import { getProviderCliInstallGuideUrl } from '@happier-dev/agents';

import { getProviderLocalAuthPlugin } from './providerLocalAuthRegistry';

describe('provider local auth registry', () => {
    it('covers every agent id with an explicit local auth plugin', () => {
        expect(new Set(AGENT_IDS.map((agentId) => getProviderLocalAuthPlugin(agentId)?.providerId ?? null))).toEqual(new Set(AGENT_IDS));
    });

    it('returns a Claude launch strategy that starts the CLI and submits /login as terminal input', () => {
        const plugin = getProviderLocalAuthPlugin('claude');
        const launches = plugin?.buildAuthLaunches?.({ resolvedPath: '/usr/local/bin/claude' }) ?? [];

        expect(launches).toEqual([{
            kind: 'primary',
            initialCommand: '/usr/local/bin/claude',
            initialInput: '/login\r',
        }]);
    });

    it('returns Codex primary and device-code launches that run the direct login commands', () => {
        const plugin = getProviderLocalAuthPlugin('codex');
        const launches = plugin?.buildAuthLaunches?.({ resolvedPath: '/usr/local/bin/codex' }) ?? [];

        expect(launches).toEqual([
            { kind: 'primary', initialCommand: '/usr/local/bin/codex login' },
            { kind: 'device_code', initialCommand: '/usr/local/bin/codex login --device-auth' },
        ]);
    });

    it('returns Copilot primary and device-code launches that run the direct login commands', () => {
        const plugin = getProviderLocalAuthPlugin('copilot');
        const launches = plugin?.buildAuthLaunches?.({ resolvedPath: '/usr/local/bin/copilot' }) ?? [];

        expect(launches).toEqual([
            { kind: 'primary', initialCommand: '/usr/local/bin/copilot login' },
            { kind: 'device_code', initialCommand: '/usr/local/bin/copilot login --device-code' },
        ]);
    });

    it('returns a Kilo launch strategy that starts the CLI and submits /connect as terminal input', () => {
        const plugin = getProviderLocalAuthPlugin('kilo');
        const launches = plugin?.buildAuthLaunches?.({ resolvedPath: '/usr/local/bin/kilo' }) ?? [];

        expect(launches).toEqual([{
            kind: 'primary',
            initialCommand: '/usr/local/bin/kilo',
            initialInput: '/connect\r',
        }]);
    });

    it('returns a Kiro launch strategy that runs the direct login command', () => {
        const plugin = getProviderLocalAuthPlugin('kiro');
        const launches = plugin?.buildAuthLaunches?.({ resolvedPath: '/usr/local/bin/kiro-cli' }) ?? [];

        expect(launches).toEqual([{
            kind: 'primary',
            initialCommand: '/usr/local/bin/kiro-cli login',
        }]);
    });

    it('logs Antigravity into its managed ACP server instead of the interactive CLI', () => {
        const plugin = getProviderLocalAuthPlugin('agy');
        expect(plugin?.buildAuthLaunches?.({
            resolvedPath: '/opt/antigravity/agy',
            resolvedCommand: '/opt/antigravity/agy',
        })).toEqual([{
            kind: 'primary',
            launch: { kind: 'happier_cli', args: ['agy', 'auth', 'login'] },
        }]);
    });

    it('projects Grok primary and device-code actions through the generic ordered contract', () => {
        const plugin = getProviderLocalAuthPlugin('grok');

        expect(plugin?.buildAuthLaunches?.({ resolvedPath: '/Applications/Grok Build/grok' })).toEqual([
            {
                kind: 'primary',
                initialCommand: "'/Applications/Grok Build/grok' login",
            },
            {
                kind: 'device_code',
                initialCommand: "'/Applications/Grok Build/grok' login --device-auth",
            },
        ]);
    });

    it('uses centralized provider setup guide URLs for local auth plugins', () => {
        for (const providerId of ['claude', 'codex', 'opencode', 'kiro', 'copilot'] as const) {
            expect(getProviderLocalAuthPlugin(providerId)?.docsUrl ?? null).toBe(getProviderCliInstallGuideUrl(providerId));
        }
    });

    it('prefers a resolved shell command when the CLI requires a runtime wrapper', () => {
        const plugin = getProviderLocalAuthPlugin('codex');
        const launches = plugin?.buildAuthLaunches?.({
            resolvedPath: '/opt/tools/fake-codex.js',
            resolvedCommand: `'bun' '/opt/tools/fake-codex.js'`,
            platform: 'darwin',
        }) ?? null;

        expect(launches?.[0]).toEqual({
            kind: 'primary',
            initialCommand: `'bun' '/opt/tools/fake-codex.js' login`,
        });
    });

    it('quotes a fallback resolvedPath when the CLI path contains spaces', () => {
        const plugin = getProviderLocalAuthPlugin('codex');
        const launches = plugin?.buildAuthLaunches?.({
            resolvedPath: '/Applications/Codex App/bin/codex',
            resolvedCommand: null,
            platform: 'darwin',
        }) ?? null;

        expect(launches?.[0]).toEqual({
            kind: 'primary',
            initialCommand: `'/Applications/Codex App/bin/codex' login`,
        });
    });
});
