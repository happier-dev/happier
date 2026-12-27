import { describe, it, expect } from 'vitest';
import { buildMachineTerminalHostSettingMutation, readMachineTerminalHostSetting } from '@happier-dev/protocol/actions/settings/machineTerminalHostSetting';
import { z } from 'zod/mini';

import { applySettings, settingsDefaults, settingsParse } from './settings';
import { buildMachineTerminalSettingsPatch, resolveTerminalHost, resolveTerminalSpawnOptions } from './terminalSettings';
import { mergePendingSettingsIntoRawBaseline } from '@/sync/engine/settings/writeback/accountSettingsRawDeltaMerge';

// Exact nested reader from ui-web-v0.2.12/a357c65536ba89669422977d6f7daf9aa0d17e73.
const ReleasedSessionTmuxMachineOverrideSchema = z.object({
    useTmux: z.boolean(), sessionName: z.string(), isolated: z.boolean(), tmpDir: z.nullable(z.string()),
});

describe('resolveTerminalSpawnOptions', () => {
    it('saves machine options independently and uses them when the Account later selects tmux', () => {
        const initial = settingsParse({ sessionTerminalHost: 'herdr',
            sessionTmuxByMachineId: {
                other: { useTmux: true, sessionName: 'other', isolated: false, tmpDir: null },
                disabled: { useTmux: false, sessionName: 'disabled', isolated: false, tmpDir: null },
            },
        });
        const patch = buildMachineTerminalHostSettingMutation(initial, 'inherit', { tmux: { sessionName: 'machine-work' } });
        expect(patch).not.toBeNull();
        const saved = settingsParse({ ...initial, ...patch });
        expect(resolveTerminalSpawnOptions({ settings: saved, machineId: 'inherit' })).toEqual({ mode: 'herdr', herdr: { sessionName: 'default' } });
        expect(readMachineTerminalHostSetting(saved, 'inherit')).toEqual({ host: null, tmux: { sessionName: 'machine-work' } });

        const changed = settingsParse({ ...saved, sessionTerminalHost: 'tmux', sessionTmuxIsolated: false, sessionTmuxTmpDir: '/tmp/work' });
        expect(resolveTerminalSpawnOptions({ settings: changed, machineId: 'inherit' })).toEqual({
            mode: 'tmux', tmux: { sessionName: 'machine-work', isolated: false, tmpDir: '/tmp/work' },
        });
        expect(resolveTerminalSpawnOptions({ settings: changed, machineId: 'disabled' })).toBeNull();
        expect(resolveTerminalSpawnOptions({ settings: changed, machineId: 'other' })).toMatchObject({
            mode: 'tmux', tmux: { sessionName: 'other' },
        });

        const explicitNone = buildMachineTerminalHostSettingMutation(changed, 'inherit', { host: 'none' });
        const disabled = settingsParse({ ...changed, ...explicitNone });
        expect(resolveTerminalSpawnOptions({ settings: disabled, machineId: 'inherit' })).toBeNull();
        const restoreInheritance = buildMachineTerminalHostSettingMutation(disabled, 'inherit', { host: null });
        const inherited = settingsParse({ ...disabled, ...restoreInheritance });
        expect(resolveTerminalSpawnOptions({ settings: inherited, machineId: 'inherit' })).toEqual({
            mode: 'tmux', tmux: { sessionName: 'machine-work', isolated: false, tmpDir: '/tmp/work' },
        });
    });
    it.each([
        ['Separate users on', { platform: 'linux', agentIsolation: { enabled: true, memberProvisioning: 'linuxUsersV1' } }, null],
        ['one shared Agent user', { platform: 'linux', agentIsolation: { enabled: true } }, { mode: 'zellij' }],
        ['Separate users off', { platform: 'linux', agentIsolation: { enabled: false } }, { mode: 'zellij' }],
        ['facts not known', null, { mode: 'zellij' }],
    ] as const)('starts in the chosen terminal host unless Separate users is on: %s', (_case, machineMetadata, expected) => {
        const settings = { ...settingsDefaults, sessionTerminalHost: 'zellij' as const };
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1', machineMetadata })).toEqual(expected);
    });

    it('returns null when tmux is disabled', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: false,
        };
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toBeNull();
    });

    it('returns tmux spawn options when enabled', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: true,
            sessionTmuxSessionName: 'happy',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: null,
            sessionTmuxByMachineId: {},
        };

        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({
            mode: 'tmux',
            tmux: {
                sessionName: 'happy',
                isolated: true,
                tmpDir: null,
            },
        });
    });

    it('allows blank session name to use current/most recent tmux session', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: true,
            sessionTmuxSessionName: '   ',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: null,
            sessionTmuxByMachineId: {},
        };

        const resolved = resolveTerminalSpawnOptions({ settings, machineId: 'm1' });
        expect(resolved?.mode).toBe('tmux');
        if (resolved?.mode !== 'tmux') throw new Error('Expected tmux terminal host');
        expect(resolved.tmux.sessionName).toBe('');
    });

    it('supports per-machine overrides when enabled', () => {
        const settings: any = {
            ...settingsDefaults,
            sessionUseTmux: true,
            sessionTmuxSessionName: 'happy',
            sessionTmuxIsolated: true,
            sessionTmuxTmpDir: null,
            sessionTmuxByMachineId: {
                m1: {
                    useTmux: true,
                    sessionName: 'dev',
                    isolated: false,
                    tmpDir: '/tmp/tmux',
                },
            },
        };

        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({
            mode: 'tmux',
            tmux: {
                sessionName: 'dev',
                isolated: false,
                tmpDir: '/tmp/tmux',
            },
        });
    });

    it('uses Herdr for eligible new sessions when selected globally', () => {
        const settings = { ...settingsDefaults, sessionTerminalHost: 'herdr' as const };
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({
            mode: 'herdr',
            herdr: { sessionName: 'default' },
        });
    });

    it('lets a machine choose Zellij independently of the global host', () => {
        const settings = {
            ...settingsDefaults,
            sessionTerminalHost: 'herdr' as const,
            sessionTerminalHostByMachineId: { m1: 'zellij' as const },
            sessionTmuxByMachineId: {
                m1: { useTmux: false, sessionName: 'happy', isolated: true, tmpDir: null },
            },
        };
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({ mode: 'zellij' });
    });

    it('preserves the additive machine host after a released UI echoes only its parsed tmux map', () => {
        // Released ui-web-v0.2.12/a357c65536ba89669422977d6f7daf9aa0d17e73
        // strips nested terminalHost, preserves unknown top-level settings,
        // and writes the complete parsed tmux map when editing another machine.
        const rawBaseline = {
            sessionTerminalHost: 'none',
            sessionTerminalHostByMachineId: { a: 'herdr' },
            sessionTmuxByMachineId: {
                a: { useTmux: false, terminalHost: 'herdr', sessionName: 'work', isolated: false, tmpDir: '/tmp/a' },
                b: { useTmux: true, sessionName: 'edited', isolated: true, tmpDir: null },
            },
        };
        const releasedParsedMap = z.record(z.string(), ReleasedSessionTmuxMachineOverrideSchema).parse(rawBaseline.sessionTmuxByMachineId);
        expect(releasedParsedMap.a).not.toHaveProperty('terminalHost');
        const echo = mergePendingSettingsIntoRawBaseline({
            rawBaseline, pendingSettings: { sessionTmuxByMachineId: releasedParsedMap },
            normalizeForPersistedStorage: (value) => ({ value, changed: false }),
        }).outgoingRaw;
        const settings = settingsParse(echo);
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'a' })).toEqual({ mode: 'herdr', herdr: { sessionName: 'default' } });
        const legacySameMachineEdit = applySettings(settings, {
            sessionTmuxByMachineId: { ...settings.sessionTmuxByMachineId, a: { ...settings.sessionTmuxByMachineId.a!, useTmux: true } },
        });
        expect(resolveTerminalSpawnOptions({ settings: legacySameMachineEdit, machineId: 'a' })).toEqual({ mode: 'tmux', tmux: { sessionName: 'work', isolated: false, tmpDir: '/tmp/a' } });
    });

    it('writes machine host and legacy flags together while preserving tmux options and siblings', () => {
        const original = settingsParse({ sessionTerminalHost: 'herdr', sessionTmuxByMachineId: {
            a: { useTmux: true, sessionName: '', isolated: false, tmpDir: '/tmp/a' },
            b: { useTmux: true, sessionName: 'b', isolated: true, tmpDir: null },
        } });
        const herdr = applySettings(original, buildMachineTerminalSettingsPatch({ settings: original, machineId: 'a', host: 'herdr' }));
        expect(herdr.sessionTmuxByMachineId.a).toEqual({ useTmux: false, sessionName: '', isolated: false, tmpDir: '/tmp/a' });
        expect(resolveTerminalHost({ settings: herdr, machineId: 'a' })).toBe('herdr');
        const none = applySettings(herdr, buildMachineTerminalSettingsPatch({ settings: herdr, machineId: 'a', host: 'none' }));
        expect(resolveTerminalSpawnOptions({ settings: none, machineId: 'a' })).toBeNull();
        const tmux = applySettings(none, buildMachineTerminalSettingsPatch({ settings: none, machineId: 'a', host: 'tmux' }));
        expect(resolveTerminalSpawnOptions({ settings: tmux, machineId: 'a' })).toEqual({ mode: 'tmux', tmux: { sessionName: '', isolated: false, tmpDir: '/tmp/a' } });
        const inherited = applySettings(herdr, buildMachineTerminalSettingsPatch({ settings: herdr, machineId: 'a', host: null }));
        expect(resolveTerminalHost({ settings: inherited, machineId: 'a' })).toBe('herdr');
        expect(inherited.sessionTmuxByMachineId.a).toBeUndefined();
        expect(inherited.sessionTerminalHostByMachineId.a).toBeUndefined();
        expect(tmux.sessionTmuxByMachineId.b).toEqual(original.sessionTmuxByMachineId.b);
    });

    it.each(['agent_manager', 'herdr_core'] as const)('launches the account %s choice after clearing a machine override', (host) => {
        const account = settingsParse({ sessionTerminalHost: host });
        expect(resolveTerminalSpawnOptions({ settings: account, machineId: 'target' })).toEqual({ mode: host });

        const disabled = applySettings(account, buildMachineTerminalSettingsPatch({ settings: account, machineId: 'target', host: 'none' }));
        expect(resolveTerminalSpawnOptions({ settings: disabled, machineId: 'target' })).toBeNull();

        const inherited = applySettings(disabled, buildMachineTerminalSettingsPatch({ settings: disabled, machineId: 'target', host: null }));
        expect(resolveTerminalSpawnOptions({ settings: inherited, machineId: 'target' })).toEqual({ mode: host });
    });

    it.each(['agent_manager', 'herdr_core'] as const)('writes %s to the canonical machine override and preserves peers', (host) => {
        const account = settingsParse({ sessionTerminalHost: 'zellij', sessionTerminalHostByMachineId: { peer: 'herdr' } });
        const selected = applySettings(account, buildMachineTerminalSettingsPatch({ settings: account, machineId: 'target', host }));
        expect(selected.sessionTerminalHostByMachineId).toEqual({ peer: 'herdr', target: host });
        expect(resolveTerminalSpawnOptions({ settings: selected, machineId: 'target' })).toEqual({ mode: host });
        expect(resolveTerminalSpawnOptions({ settings: selected, machineId: 'peer' })).toMatchObject({ mode: 'herdr' });
    });

    it('preserves explicit global precedence and the released legacy boolean fallback', () => {
        const settings = settingsParse({ sessionTerminalHost: 'herdr', sessionUseTmux: true });
        expect(resolveTerminalHost({ settings, machineId: null })).toBe('herdr');
        const disabled = applySettings(settings, { sessionTerminalHost: 'legacy', sessionUseTmux: false });
        expect(resolveTerminalHost({ settings: disabled, machineId: null })).toBe('none');
    });
});
