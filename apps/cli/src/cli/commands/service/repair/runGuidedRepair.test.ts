import { access, mkdir, writeFile } from 'node:fs/promises';
import { basename, delimiter, dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AutomaticStartupEntry, RepairFinding } from '@/diagnostics/doctorRepair';
import { classifyCurrentlyRunning } from '@/diagnostics/doctorRepair/classifyCurrentlyRunning';
import { uninstallSelectedDaemonService } from '@/daemon/service/cli';
import { planDaemonServiceInstall } from '@/daemon/service/plan';
import { withTempDir } from '@/testkit/fs/tempDir';

const { promptConfirmYesNoMock, spawnSyncMock } = vi.hoisted(() => ({
    promptConfirmYesNoMock: vi.fn(async (_prompt: string, _options?: { default?: 'yes' | 'no' }) => true),
    spawnSyncMock: vi.fn(),
}));

const { promptMultipleChoiceMock } = vi.hoisted(() => ({
    promptMultipleChoiceMock: vi.fn(async (
        _prompt: string,
        _choices: unknown,
        _options?: unknown,
    ) => 'replace'),
}));

vi.mock('@/terminal/prompts/promptConfirmYesNo', () => ({
    promptConfirmYesNo: (prompt: string, options?: { default?: 'yes' | 'no' }) =>
        promptConfirmYesNoMock(prompt, options),
}));

vi.mock('@/terminal/prompts/promptMultipleChoice', () => ({
    promptMultipleChoice: (prompt: string, choices: unknown, options?: unknown) =>
        promptMultipleChoiceMock(prompt, choices, options),
}));

vi.mock('node:child_process', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:child_process')>();
    return {
        ...actual,
        spawnSync: spawnSyncMock,
    };
});

import { runGuidedRepair } from './runGuidedRepair';

describe('runGuidedRepair', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllEnvs();
        promptConfirmYesNoMock.mockReset();
        promptConfirmYesNoMock.mockResolvedValue(true);
        promptMultipleChoiceMock.mockReset();
        promptMultipleChoiceMock.mockResolvedValue('replace');
        spawnSyncMock.mockReset();
    });

    it('updates an alpha CLI on the alpha channel', async () => {
        spawnSyncMock.mockReturnValue({ status: 0 });
        await runGuidedRepair({
            findings: [{
                kind: 'cli_self_update_available', severity: 'info', autoApplyWithoutPrompt: false,
                releaseChannel: 'alpha', currentVersion: '0.12.0', latestVersion: '0.12.1',
            }],
            currentCli: { releaseChannel: 'alpha', version: '0.12.0', invoker: 'halpha' },
        });
        expect(spawnSyncMock).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(['self', 'update', '--channel=alpha']), expect.any(Object));
    });

    it('stops the stale repair walk after a successful self update', async () => {
        spawnSyncMock.mockReturnValue({ status: 0 });
        const result = await runGuidedRepair({
            findings: [{
                kind: 'cli_self_update_available', severity: 'info', autoApplyWithoutPrompt: false,
                releaseChannel: 'dev', currentVersion: '0.12.0', latestVersion: '0.12.1',
            }, {
                kind: 'machine_not_registered_for_profile', severity: 'warning', autoApplyWithoutPrompt: false,
                serverId: 'cloud', serverName: 'Cloud', serverUrl: 'https://example.test',
            }],
            currentCli: { releaseChannel: 'dev', version: '0.12.0', invoker: 'hdev' },
        });
        expect(result).toBe(false);
        expect(spawnSyncMock).toHaveBeenCalledTimes(1);
        expect(spawnSyncMock).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(['self', 'update', '--dev']), expect.any(Object));
    });

    it.each(['keep', 'switch'] as const)('handles later findings and startup consent after choosing %s', async (choice) => {
        promptMultipleChoiceMock.mockResolvedValue(choice);
        promptConfirmYesNoMock.mockResolvedValue(false);
        spawnSyncMock.mockReturnValue({ status: 0 });
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});
        const startupQuestion = vi.fn(async () => true);

        const shouldApply = await runGuidedRepair({
            findings: [{
                kind: 'channel_switch_recommended', severity: 'info', autoApplyWithoutPrompt: false,
                toChannel: 'dev', willActiveServerChange: false, targetChannelHasLocalRelay: false,
                fromStack: {
                    releaseChannel: 'preview', ringId: 'preview', hasCurrentCli: false, archetype: 'cli-daemon-hosted',
                    activeServerUrl: 'https://example.test', isHostedCloudActive: true,
                    localRelay: null, runningDaemon: null, automaticStartup: null,
                },
            }, {
                kind: 'machine_not_registered_for_profile', severity: 'warning', autoApplyWithoutPrompt: false,
                serverId: 'cloud', serverName: 'Cloud', serverUrl: 'https://example.test',
            }],
            currentCli: { releaseChannel: 'dev', version: '0.12.0', invoker: 'hdev' },
            confirmAutomaticStartupPlan: startupQuestion,
        });

        const displayed = output.mock.calls.flat().join('\n');
        if (choice === 'keep') {
            expect.soft(displayed).not.toContain('Re-run');
            expect.soft(promptConfirmYesNoMock).toHaveBeenCalledWith(expect.stringContaining('register this machine'), { default: 'yes' });
            expect.soft(startupQuestion).toHaveBeenCalledOnce();
            expect.soft(shouldApply).toBe(true);
            expect(spawnSyncMock).not.toHaveBeenCalled();
        } else {
            expect(displayed).toContain('Re-run');
            expect(promptConfirmYesNoMock).not.toHaveBeenCalled();
            expect(startupQuestion).not.toHaveBeenCalled();
            expect(shouldApply).toBe(false);
            expect(spawnSyncMock).toHaveBeenCalledWith(expect.any(String), expect.arrayContaining(['daemon', 'start']), expect.any(Object));
        }
    });

    it('reports a failed optional relay install after switching the daemon', async () => {
        promptMultipleChoiceMock.mockResolvedValue('switch');
        spawnSyncMock.mockReturnValueOnce({ status: 0 }).mockReturnValueOnce({ status: 1 });
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});

        const shouldApply = await runGuidedRepair({
            findings: [{
                kind: 'channel_switch_recommended', severity: 'info', autoApplyWithoutPrompt: false,
                toChannel: 'dev', willActiveServerChange: false, targetChannelHasLocalRelay: false,
                fromStack: {
                    releaseChannel: 'preview', ringId: 'preview', hasCurrentCli: false, archetype: 'cli-daemon-hosted',
                    activeServerUrl: 'http://localhost:3005', isHostedCloudActive: false,
                    localRelay: {
                        releaseChannel: 'preview', ringId: 'preview', mode: 'user', version: '0.2.1-preview.1',
                        serviceActive: true, serviceEnabled: true, healthy: true,
                        relayUrl: 'http://localhost:3005', port: 3005, installRoot: null,
                    },
                    runningDaemon: null, automaticStartup: null,
                },
            }],
            currentCli: { releaseChannel: 'dev', version: '0.12.0-dev.1', invoker: 'hdev' },
        });

        const displayed = output.mock.calls.flat().join('\n');
        expect(shouldApply).toBe(false);
        expect(displayed).toContain('Re-run');
        expect(displayed).toContain('Could not install the local dev relay');
        expect(displayed).toContain('hdev relay host install --channel dev');
    });

    it.each([false, true])('starts daemon repair using the finding Home (runtime-only: %s)', async (isRuntimeOnly) => {
        spawnSyncMock.mockReturnValue({
            pid: 1234,
            output: [],
            stdout: undefined,
            stderr: undefined,
            status: 0,
            signal: null,
        } satisfies Partial<ReturnType<typeof import('node:child_process').spawnSync>>);

        const finding: RepairFinding = {
            kind: 'machine_not_registered_for_profile',
            severity: 'warning',
            autoApplyWithoutPrompt: false,
            serverId: 'scoped-server',
            serverName: 'Scoped Server',
            serverUrl: 'https://scoped.example.test',
            ...(isRuntimeOnly ? { isRuntimeOnly: true } : {}),
        };

        const result = await runGuidedRepair({
            findings: [finding],
            currentCli: {
                releaseChannel: 'stable',
                version: '0.0.0-test',
                invoker: 'happier',
            },
        });

        expect(result).toBe(false);
        expect(promptConfirmYesNoMock).toHaveBeenCalledOnce();

        const childArgs = spawnSyncMock.mock.calls[0]?.[1] as string[] | undefined;
        expect(childArgs).toBeDefined();
        const expected = isRuntimeOnly ? ['daemon', 'start'] : ['--server', 'scoped-server', 'daemon', 'start'];
        expect(childArgs?.slice(-expected.length)).toEqual(expected);
    });

    it.each([false, true])('updates the installed system Relay only after confirmation (confirmed: %s)', async (confirmed) => {
        promptConfirmYesNoMock.mockResolvedValue(confirmed);
        spawnSyncMock.mockReturnValue({ status: 0 });
        await runGuidedRepair({
            findings: [{
                kind: 'local_relay_version_stale', severity: 'info', autoApplyWithoutPrompt: false,
                latestVersion: '0.12.3',
                entry: {
                    releaseChannel: 'preview', ringId: 'preview', mode: 'system', version: '0.12.1',
                    serviceActive: true, serviceEnabled: true, healthy: true,
                    relayUrl: 'http://127.0.0.1:41873', port: 41873, installRoot: null,
                },
            }],
            currentCli: { releaseChannel: 'preview', version: '0.12.3', invoker: 'hprev' },
        });

        if (confirmed) {
            expect(spawnSyncMock.mock.calls[0]?.[1]).toEqual(
                expect.arrayContaining(['relay', 'host', 'install', '--channel', 'preview', '--mode', 'system', '--preserve-active-server', '--yes']),
            );
        } else {
            expect(spawnSyncMock).not.toHaveBeenCalled();
        }
    });

    it.each([true, false])('names the pinned service before the person answers %s', async (confirmed) => {
        spawnSyncMock.mockReturnValue({ status: 0 });
        promptConfirmYesNoMock.mockResolvedValue(confirmed);
        await runGuidedRepair({
            findings: [{
                kind: 'background_service_not_running', severity: 'info', autoApplyWithoutPrompt: false,
                entry: {
                    serverId: 'studio', name: 'Studio', releaseChannel: 'preview', ringId: 'preview',
                    mode: 'user', targetMode: 'pinned', running: false, relayUrl: 'https://studio.example.test',
                    configuredCliVersion: null, runningCliVersion: null,
                    path: '/home/test/.config/systemd/user/happier-daemon-preview.studio.service',
                    happierHomeDir: '/home/test/.happier', isForeignHome: false,
                    installedDefinitionMatchesExpected: null, isLegacyChannelScoped: false,
                },
            }],
            currentCli: { releaseChannel: 'preview', version: '0.12.3', invoker: 'hprev' },
        });
        expect.soft(promptConfirmYesNoMock.mock.calls[0]?.[0]).toContain('Studio');
        if (confirmed) {
            expect(spawnSyncMock.mock.calls[0]?.[1]?.slice(-11)).toEqual([
                '--server', 'studio', 'service', 'start', '--mode', 'user', '--ring', 'preview', '--instance', 'studio', '--takeover',
            ]);
        } else {
            expect(spawnSyncMock).not.toHaveBeenCalled();
        }
    });

    it.each(['start', 'restart'] as const)('uses the discovered system-only definition to %s', async (action) => {
        spawnSyncMock.mockReturnValue({ status: 0 });
        const entry: AutomaticStartupEntry = {
            serverId: 'default', name: 'System background service', releaseChannel: 'preview', ringId: 'preview',
            mode: 'system', targetMode: 'default-following', running: action === 'restart', relayUrl: null,
            configuredCliVersion: null, runningCliVersion: null, managedServerIds: ['studio'],
            path: '/etc/systemd/system/happier-daemon.default.service', happierHomeDir: '/home/test/.happier',
            isForeignHome: false, installedDefinitionMatchesExpected: true, isLegacyChannelScoped: false,
        };
        const findings: readonly RepairFinding[] = action === 'start' ? [{
            kind: 'background_service_not_running', severity: 'info', autoApplyWithoutPrompt: false, entry,
        }] : classifyCurrentlyRunning({
            automaticStartup: [entry],
            currentCliReleaseChannel: 'preview', currentCliVersion: '1.0.0', currentServerId: 'studio',
            platform: 'linux', uid: 1000,
            running: [{
                serverId: 'studio', pid: 4321, httpPort: null, startedBy: 'manual',
                startedWithReleaseChannel: 'preview', startedWithCliVersion: '0.9.0',
                matchesCurrentCli: false, staleStateFile: false,
            }],
        });
        await runGuidedRepair({ findings, currentCli: { releaseChannel: 'preview', version: '1.0.0', invoker: 'hprev' } });

        if (action === 'start') {
            expect.soft(promptConfirmYesNoMock.mock.calls[0]?.[0]).toContain('default Home');
        }
        expect(spawnSyncMock.mock.calls[0]?.[1].slice(-5)).toEqual(['service', action, '--mode', 'system', '--takeover']);
        expect(spawnSyncMock.mock.calls[0]?.[2].env).toMatchObject({
            HAPPIER_DAEMON_SERVICE_TARGET_MODE: 'default-following',
            HAPPIER_DAEMON_SERVICE_CHANNEL: 'preview',
        });
    });

    it.each([0, 1])('uses the old service removal outcome when replacing a switched stack (%s)', (uninstallStatus) =>
    withTempDir('guided-switch-service-', async (home) => {
        await writeFile(join(home, 'systemctl'), '', { mode: 0o755 });
        vi.stubEnv('PATH', [home, process.env.PATH ?? ''].join(delimiter));
        spawnSyncMock.mockImplementation((file, args: string[]) => {
            const failed = basename(file) === 'systemctl' && args.includes('disable') && uninstallStatus !== 0;
            return { status: failed ? 1 : 0, stdout: '', stderr: failed ? 'Service manager denied access' : '' };
        });
        const output = vi.spyOn(console, 'log').mockImplementation(() => {});
        const happierHomeDir = join(home, '.happier');
        const runtime = { platform: 'linux' as const, uid: 501, userHomeDir: home, happierHomeDir };
        const installed = planDaemonServiceInstall({
            ...runtime, channel: 'preview', targetMode: 'default-following', instanceId: 'default',
            serverUrl: 'https://stable.example.test', publicServerUrl: 'https://stable.example.test',
            webappUrl: 'https://stable.example.test', nodePath: process.execPath, entryPath: '/opt/happier/index.mjs',
        }).files[0]!;
        const legacyPath = join(dirname(installed.path), 'happier-daemon.preview.default.service');
        await mkdir(dirname(installed.path), { recursive: true });
        await writeFile(installed.path, installed.content);
        await writeFile(legacyPath, installed.content);

        const finding: RepairFinding = {
            kind: 'channel_switch_recommended',
            severity: 'info',
            autoApplyWithoutPrompt: false,
            toChannel: 'dev',
            willActiveServerChange: true,
            targetChannelHasLocalRelay: false,
            fromStack: {
                releaseChannel: 'preview',
                ringId: 'preview',
                hasCurrentCli: false,
                archetype: 'cli-daemon-hosted',
                activeServerUrl: 'https://stable.example.test',
                isHostedCloudActive: true,
                localRelay: null,
                runningDaemon: {
                    serverId: 'default',
                    pid: 4321,
                    httpPort: null,
                    startedBy: 'automatic-startup',
                    startedWithReleaseChannel: 'preview',
                    startedWithCliVersion: '1.0.0',
                    matchesCurrentCli: false,
                    staleStateFile: false,
                    relayUrl: null,
                },
                automaticStartup: {
                    serverId: 'default',
                    name: 'happier-daemon.default',
                    releaseChannel: 'preview',
                    ringId: 'preview',
                    mode: 'user',
                    targetMode: 'default-following',
                    relayUrl: null,
                    running: true,
                    configuredCliVersion: '1.0.0',
                    runningCliVersion: '1.0.0',
                    path: legacyPath,
                    happierHomeDir,
                    isForeignHome: false,
                    installedDefinitionMatchesExpected: true,
                    isLegacyChannelScoped: true,
                    managedServerIds: ['default'],
                },
            },
        };

        const result = await runGuidedRepair({
            findings: [finding],
            removeInstalledService: async (entry: AutomaticStartupEntry) => {
                await uninstallSelectedDaemonService(runtime, {
                    platform: runtime.platform, mode: entry.mode, releaseChannel: entry.ringId,
                    targetMode: entry.targetMode, path: entry.path, serverId: entry.serverId, name: entry.name,
                    installed: true, verification: 'verified', label: 'happier-daemon.preview.default',
                });
                return true;
            },
            currentCli: {
                releaseChannel: 'dev',
                version: '0.0.0-test',
                invoker: 'hdev',
            },
        });

        expect(result).toBe(false);
        expect(promptMultipleChoiceMock).toHaveBeenCalledOnce();

        const childArgs = spawnSyncMock.mock.calls.filter(([file]) => basename(file) !== 'systemctl').map((call) => call[1] as string[]);
        const displayed = output.mock.calls.flat().join('\n');
        expect(childArgs, displayed).toHaveLength(uninstallStatus === 0 ? 2 : 1);
        expect(childArgs[0]).toEqual(expect.arrayContaining([
            'daemon',
            'stop',
            '--server-id',
            'default',
            '--pid',
            '4321',
        ]));
        expect(spawnSyncMock.mock.calls.filter(([file, args]) => basename(file) === 'systemctl' && args.includes('disable'))
            .map(([, args]) => args.at(-1)), displayed).toEqual(['happier-daemon.preview.default.service']);
        await expect(access(installed.path)).resolves.toBeUndefined();
        if (uninstallStatus === 0) {
            expect(childArgs[1]).toEqual(expect.arrayContaining(['daemon', 'start']));
            await expect(access(legacyPath)).rejects.toMatchObject({ code: 'ENOENT' });
        } else {
            expect(displayed).toContain('Service manager denied access');
            expect(displayed).toContain('failed');
        }
    }));
});
