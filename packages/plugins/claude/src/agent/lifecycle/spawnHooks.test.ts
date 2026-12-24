import { describe, expect, it, vi } from 'vitest';
import type { AgentDaemonSpawnRuntimeSelectionV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import {
    augmentClaudeDaemonSpawnEnv,
    resolveClaudeDaemonSpawnPrerequisites,
} from './spawnHooks.js';
import { resolveClaudeNativeBaseLaunchEnvironment } from '../runtime/launchSettings.js';
import { resolveConfiguredClaudeConfigDir } from '../surfaces/sessions/external/source.js';

describe('resolveClaudeDaemonSpawnPrerequisites', () => {
    it('reuses the daemon tool lookup admitted during Provider preflight', async () => {
        const resolveSystemTool = vi.fn(async () => ({ ok: true as const, command: 'claude', args: [] }));
        const context = { tools: { resolveSystemTool } };
        await expect(resolveClaudeDaemonSpawnPrerequisites({}, context)).resolves.toEqual({ decision: 'allow' });
        await expect(resolveClaudeDaemonSpawnPrerequisites({ payload: { runtimeSelection: {
            providerToolPrerequisitesAdmitted: true, env: { CLAUDE_CONFIG_DIR: 'materialized' },
        } } }, context)).resolves.toEqual({ decision: 'allow' });
        expect(resolveSystemTool).toHaveBeenCalledTimes(1);
    });

    it('resolves Claude through the daemon tool-resolution context', async () => {
        const resolveSystemTool = vi.fn(async () => ({
            ok: true as const,
            command: '/usr/local/bin/claude',
            args: [],
        }));

        await expect(resolveClaudeDaemonSpawnPrerequisites({}, {
            tools: { resolveSystemTool },
        })).resolves.toEqual({ decision: 'allow' });

        expect(resolveSystemTool).toHaveBeenCalledWith(expect.objectContaining({
            toolId: 'claude',
            lookupNames: ['claude'],
            sourcePreference: 'system-first',
        }));
    });

    it('fails closed when the daemon tool-resolution context is unavailable', async () => {
        await expect(resolveClaudeDaemonSpawnPrerequisites({})).resolves.toMatchObject({
            decision: 'deny',
            reasonCode: 'claude_cli_unavailable',
        });
    });

    it('returns daemon tool-resolution failures as typed denials', async () => {
        await expect(resolveClaudeDaemonSpawnPrerequisites({}, {
            tools: {
                resolveSystemTool: async () => ({
                    ok: false as const,
                    errorMessage: 'Claude CLI is missing',
                }),
            },
        })).resolves.toMatchObject({
            decision: 'deny',
            reasonCode: 'claude_cli_unavailable',
            errorMessage: expect.stringContaining('Claude CLI is missing'),
        });
    });
});

describe('augmentClaudeDaemonSpawnEnv', () => {
    it('restores the saved native directory before the daemon default, while honoring an explicit launch selection', () => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/daemon-default');
        try {
            const runtimeDescriptorV1 = { v: 1, agentId: 'claude', agent: { configDir: '/saved-account' } };
            expect(augmentClaudeDaemonSpawnEnv({ payload: { runtimeSelection: { runtimeDescriptorV1 } } }))
                .toMatchObject({ CLAUDE_CONFIG_DIR: '/saved-account' });
            expect(augmentClaudeDaemonSpawnEnv({ payload: { runtimeSelection: { runtimeDescriptorV1, env: { OTHER: 'value' } } } }))
                .toMatchObject({ CLAUDE_CONFIG_DIR: '/saved-account' });
            expect(augmentClaudeDaemonSpawnEnv({ payload: { runtimeSelection: { runtimeDescriptorV1, env: { CLAUDE_CONFIG_DIR: '/selected-account' } } } }))
                .toMatchObject({ CLAUDE_CONFIG_DIR: '/selected-account' });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('preserves the materialized requester auth home instead of the shared daemon home', () => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/daemon-owner/claude');
        try {
            const runtimeSelection = {
                runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { configDir: '/saved-account' } },
                env: { CLAUDE_CONFIG_DIR: '/requester/private/claude' },
            } satisfies AgentDaemonSpawnRuntimeSelectionV1;

            expect(augmentClaudeDaemonSpawnEnv({
                payload: { agentId: 'claude', runtimeSelection },
            })).toEqual({ CLAUDE_CONFIG_DIR: '/requester/private/claude' });
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each([
        { launch: 'a connected account with its own state', env: { CLAUDE_CONFIG_DIR: '/account/claude' }, saved: undefined, folder: '/account/claude' },
        { launch: 'a reopened Session', env: {}, saved: '/saved-account', folder: '/saved-account' },
        { launch: 'the folder the daemon itself inherited', env: {}, saved: undefined, folder: '/inherited/claude' },
        { launch: 'only the daemon\'s history folder is named', env: {}, saved: undefined, inherited: null, folder: '/daemon-history/claude' },
    ])('lets the Session look up its history where Claude starts: $launch', ({ env, saved, inherited, folder }) => {
        vi.stubEnv('CLAUDE_CONFIG_DIR', inherited === null ? undefined : '/inherited/claude');
        vi.stubEnv('HAPPIER_CLAUDE_CONFIG_DIR', '/daemon-history/claude');
        try {
            const child = { ...process.env, ...augmentClaudeDaemonSpawnEnv({ payload: { runtimeSelection: { env,
                ...(saved ? { runtimeDescriptorV1: { v: 1, agentId: 'claude', agent: { configDir: saved } } } : {}) } } }) };
            expect(resolveClaudeNativeBaseLaunchEnvironment({ processEnv: child }).CLAUDE_CONFIG_DIR).toBe(folder);
            expect(resolveConfiguredClaudeConfigDir({ env: child })).toBe(folder);
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('does not force CLAUDE_CONFIG_DIR when no override is set', () => {
        expect(augmentClaudeDaemonSpawnEnv({
            payload: { runtimeSelection: {
                env: {},
            } },
        })).toEqual({});
    });

    it('publishes an explicit CLAUDE_CONFIG_DIR override when set', () => {
        expect(augmentClaudeDaemonSpawnEnv({
            payload: { runtimeSelection: {
                env: {
                    CLAUDE_CONFIG_DIR: '/tmp/claude-config',
                },
            } },
        })).toEqual({
            CLAUDE_CONFIG_DIR: '/tmp/claude-config',
        });
    });

    it('prefers CLAUDE_CONFIG_DIR over HAPPIER_CLAUDE_CONFIG_DIR', () => {
        expect(augmentClaudeDaemonSpawnEnv({
            payload: { runtimeSelection: {
                env: {
                    CLAUDE_CONFIG_DIR: ' /tmp/claude-primary ',
                    HAPPIER_CLAUDE_CONFIG_DIR: '/tmp/claude-secondary',
                },
            } },
        })).toEqual({
            CLAUDE_CONFIG_DIR: '/tmp/claude-primary',
            HAPPIER_CLAUDE_CONFIG_DIR: '/tmp/claude-primary',
        });
    });

    it('preserves only Claude\'s exact external sandbox assertion for the session runner', () => {
        expect(augmentClaudeDaemonSpawnEnv({
            payload: { runtimeSelection: {
                env: {
                    IS_SANDBOX: '1',
                },
            } },
        })).toEqual({
            IS_SANDBOX: '1',
        });

        expect(augmentClaudeDaemonSpawnEnv({
            payload: { runtimeSelection: {
                env: {
                    IS_SANDBOX: '0',
                },
            } },
        })).toEqual({});
    });
});
