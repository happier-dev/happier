import { describe, it, expect } from 'vitest';
import { z } from 'zod';

import { applySettings, settingsDefaults, settingsParse } from './settings';
import { buildAccountTerminalSettingsPatch, buildMachineTerminalSettingsPatch, resolveTerminalHost, resolveTerminalSpawnOptions } from './terminalSettings';
import { mergePendingSettingsIntoRawBaseline } from '@/sync/engine/settings/writeback/accountSettingsRawDeltaMerge';

// Exact released nested parser from ui-web-v0.2.12 commit
// a357c65536ba89669422977d6f7daf9aa0d17e73, accountRuntimeSettingDefinitions.ts.
// Do not replace this historical reader with the current schema.
const ReleasedSessionTmuxMachineOverrideSchema = z.object({
    useTmux: z.boolean(),
    sessionName: z.string(),
    isolated: z.boolean(),
    tmpDir: z.string().nullable(),
});

// Exact released field schema from stable ui-web-v0.2.27 commit
// 59cc5917bcf338f9df7dacf8341f1859eb0fca6e, accountRuntimeSettingDefinitions.ts.
// A value outside the enum resets the whole field, and that UI's machine editor
// then writes the reset map back. Do not replace it with the current schema.
const ReleasedSessionTerminalHostByMachineIdSchema = z.record(z.string(), z.enum(['zellij', 'herdr']));
const ReleasedSessionTerminalHostSchema = z.enum(['legacy', 'none', 'tmux', 'zellij', 'herdr']);

const identityNormalization = (value: Record<string, unknown>) => ({ value, changed: false });

describe('resolveTerminalSpawnOptions', () => {
    it('inherits an Agent Manager account default and respects machine overrides and released account edits', () => {
        const persisted = settingsParse({ sessionTerminalHost: 'legacy', sessionUseTmux: false, sessionExtendedTerminalHost: 'agent_manager' });
        expect(resolveTerminalHost({ settings: persisted, machineId: null })).toBe('agent_manager');
        const initial = settingsParse({ sessionTerminalHost: 'herdr' });
        const chosen = applySettings(initial, buildAccountTerminalSettingsPatch('agent_manager'));
        expect(ReleasedSessionTerminalHostSchema.parse(chosen.sessionTerminalHost)).toBe('legacy');
        expect(chosen.sessionUseTmux).toBe(false);
        expect(resolveTerminalHost({ settings: chosen, machineId: null })).toBe('agent_manager');
        expect(resolveTerminalSpawnOptions({ settings: chosen, machineId: 'target' })).toEqual({ mode: 'agent_manager' });

        const overridden = applySettings(chosen, buildMachineTerminalSettingsPatch({ settings: chosen, machineId: 'target', host: 'none' }));
        expect(resolveTerminalSpawnOptions({ settings: overridden, machineId: 'target' })).toBeNull();
        const inherited = applySettings(overridden, buildMachineTerminalSettingsPatch({ settings: overridden, machineId: 'target', host: null }));
        expect(resolveTerminalSpawnOptions({ settings: inherited, machineId: 'target' })).toEqual({ mode: 'agent_manager' });

        const releasedEdit = (pendingSettings: Record<string, unknown>) => settingsParse(mergePendingSettingsIntoRawBaseline({
            rawBaseline: { ...chosen }, pendingSettings, normalizeForPersistedStorage: identityNormalization,
        }).outgoingRaw);
        expect(resolveTerminalHost({ settings: releasedEdit({ sessionTmuxIsolated: false }), machineId: null })).toBe('agent_manager');
        expect(resolveTerminalHost({ settings: releasedEdit({ sessionTerminalHost: 'none', sessionUseTmux: false }), machineId: null })).toBe('none');
        expect(resolveTerminalHost({ settings: releasedEdit({ sessionUseTmux: true }), machineId: null })).toBe('tmux');
        const changed = applySettings(chosen, buildAccountTerminalSettingsPatch('herdr'));
        expect(resolveTerminalHost({ settings: changed, machineId: null })).toBe('herdr');
        expect(changed.sessionExtendedTerminalHost).toBeNull();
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

    it('uses Herdr for new sessions when selected globally', () => {
        const settings = { ...settingsDefaults, sessionTerminalHost: 'herdr' as const };
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'm1' })).toEqual({
            mode: 'herdr',
            herdr: { sessionName: 'default' },
        });
    });

    it('stores herdr-core as the account default or a machine override outside the closed-enum fields', () => {
        const chosen = applySettings(settingsDefaults, buildAccountTerminalSettingsPatch('herdr_core'));
        expect(chosen).toMatchObject({ sessionTerminalHost: 'legacy', sessionUseTmux: false, sessionExtendedTerminalHost: 'herdr_core' });
        expect(resolveTerminalSpawnOptions({ settings: chosen, machineId: 'm1' })).toEqual({ mode: 'herdr_core' });

        const machine = applySettings(settingsDefaults, buildMachineTerminalSettingsPatch({ settings: settingsDefaults, machineId: 'a', host: 'herdr_core' }));
        expect(machine.sessionTerminalHostByMachineId).toEqual({});
        expect(machine.sessionExtendedTerminalHostByMachineId).toEqual({ a: 'herdr_core' });
        expect(resolveTerminalSpawnOptions({ settings: machine, machineId: 'a' })).toEqual({ mode: 'herdr_core' });
        expect(resolveTerminalHost({ settings: machine, machineId: 'b' })).toBe('none');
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

    it('normalizes retained development nested hosts without reviving them after an explicit top-level clear', () => {
        const legacy = {
            sessionTmuxByMachineId: { a: { useTmux: false, terminalHost: 'herdr', sessionName: '', isolated: true, tmpDir: null } },
            futureSetting: { keep: true },
        };
        expect(resolveTerminalHost({ settings: settingsParse(legacy), machineId: 'a' })).toBe('herdr');
        const cleared = mergePendingSettingsIntoRawBaseline({
            rawBaseline: legacy,
            pendingSettings: { sessionTerminalHostByMachineId: {} },
            normalizeForPersistedStorage: (value) => ({ value, changed: false }),
        }).outgoingRaw;
        expect(cleared.sessionTerminalHostByMachineId).toEqual({});
        expect(cleared.sessionTmuxByMachineId).toEqual(legacy.sessionTmuxByMachineId);
        expect(cleared.futureSetting).toEqual({ keep: true });
        expect(resolveTerminalHost({ settings: settingsParse(cleared), machineId: 'a' })).toBe('none');
    });

    it('writes modern host choices and legacy flags in one patch, retaining tmux details and unrelated machines', () => {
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
        expect(tmux.sessionTmuxByMachineId.b).toBe(original.sessionTmuxByMachineId.b);
    });

    it('preserves machine A Herdr through the released UI editing machine B', () => {
        // ui-web-v0.2.12, a357c65536ba89669422977d6f7daf9aa0d17e73:
        // SessionTmuxMachineOverrideSchema strips terminalHost; machine/[id]/index
        // writes the complete parsed map. This is its parsed/write-echo vector.
        const originalMap = {
            a: { useTmux: false, sessionName: 'work', isolated: false, tmpDir: '/tmp/work' },
            b: { useTmux: true, sessionName: 'edited', isolated: true, tmpDir: null },
        };
        const rawBaseline = {
            sessionTerminalHost: 'none',
            sessionTerminalHostByMachineId: { a: 'herdr' },
            sessionTmuxByMachineId: {
                ...originalMap,
                a: { ...originalMap.a, terminalHost: 'herdr' },
            },
        };
        const releasedParsedMap = z.record(z.string(), ReleasedSessionTmuxMachineOverrideSchema).parse(rawBaseline.sessionTmuxByMachineId);
        expect(releasedParsedMap).toEqual(originalMap);
        const echo = mergePendingSettingsIntoRawBaseline({
            rawBaseline,
            pendingSettings: { sessionTmuxByMachineId: releasedParsedMap },
            normalizeForPersistedStorage: (value) => ({ value, changed: false }),
        }).outgoingRaw;
        const settings = settingsParse(echo);
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'a' })).toEqual({
            mode: 'herdr', herdr: { sessionName: 'default' },
        });
        expect(resolveTerminalSpawnOptions({ settings, machineId: 'b' })).toEqual({
            mode: 'tmux', tmux: { sessionName: 'edited', isolated: true, tmpDir: null },
        });

        const legacySameMachineEdit = applySettings(settings, {
            sessionTmuxByMachineId: { ...settings.sessionTmuxByMachineId, a: { ...releasedParsedMap.a, useTmux: true } },
        });
        expect(resolveTerminalSpawnOptions({ settings: legacySameMachineEdit, machineId: 'a' })).toEqual({
            mode: 'tmux', tmux: { sessionName: 'work', isolated: false, tmpDir: '/tmp/work' },
        });
    });

    it('stores a per-machine agent-manager choice outside the fields released readers parse with closed enums', () => {
        const original = settingsParse({
            sessionTerminalHost: 'zellij',
            sessionTerminalHostByMachineId: { b: 'herdr' },
            sessionTmuxByMachineId: {
                a: { useTmux: true, sessionName: 'work', isolated: false, tmpDir: '/tmp/a' },
                b: { useTmux: false, sessionName: '', isolated: true, tmpDir: null },
            },
        });
        const patch = buildMachineTerminalSettingsPatch({ settings: original, machineId: 'a', host: 'agent_manager' });
        const chosen = applySettings(original, patch);

        expect(resolveTerminalHost({ settings: chosen, machineId: 'a' })).toBe('agent_manager');
        expect(resolveTerminalSpawnOptions({ settings: chosen, machineId: 'a' })).toEqual({ mode: 'agent_manager' });
        expect(resolveTerminalHost({ settings: chosen, machineId: 'b' })).toBe('herdr');
        expect(resolveTerminalHost({ settings: chosen, machineId: null })).toBe('zellij');
        expect(chosen.sessionTerminalHost).toBe('zellij');
        expect(ReleasedSessionTerminalHostByMachineIdSchema.parse(chosen.sessionTerminalHostByMachineId)).toEqual({ b: 'herdr' });
        expect(z.record(z.string(), ReleasedSessionTmuxMachineOverrideSchema).parse(chosen.sessionTmuxByMachineId).a)
            .toEqual({ useTmux: false, sessionName: 'work', isolated: false, tmpDir: '/tmp/a' });

        const tmux = applySettings(chosen, buildMachineTerminalSettingsPatch({ settings: chosen, machineId: 'a', host: 'tmux' }));
        expect(resolveTerminalSpawnOptions({ settings: tmux, machineId: 'a' })).toEqual({
            mode: 'tmux', tmux: { sessionName: 'work', isolated: false, tmpDir: '/tmp/a' },
        });
        const inherited = applySettings(chosen, buildMachineTerminalSettingsPatch({ settings: chosen, machineId: 'a', host: null }));
        expect(resolveTerminalHost({ settings: inherited, machineId: 'a' })).toBe('zellij');
    });

    it('lets a released UI override agent-manager by choosing tmux or Herdr for the same machine', () => {
        const chosen = applySettings(settingsDefaults, buildMachineTerminalSettingsPatch({
            settings: settingsDefaults, machineId: 'a', host: 'agent_manager',
        }));
        const rawBaseline: Record<string, unknown> = { ...chosen };
        // ui-web-v0.2.27 drops the unknown top-level key from its parsed view and
        // writes its complete parsed maps for the edited machine.
        const releasedTmuxMap = z.record(z.string(), ReleasedSessionTmuxMachineOverrideSchema).parse(rawBaseline.sessionTmuxByMachineId);
        const releasedHostMap = ReleasedSessionTerminalHostByMachineIdSchema.parse(rawBaseline.sessionTerminalHostByMachineId);
        const releasedEcho = (pendingSettings: Record<string, unknown>) => settingsParse(mergePendingSettingsIntoRawBaseline({
            rawBaseline, pendingSettings, normalizeForPersistedStorage: identityNormalization,
        }).outgoingRaw);

        const otherMachine = releasedEcho({
            sessionTmuxByMachineId: { ...releasedTmuxMap, b: { useTmux: true, sessionName: 'b', isolated: true, tmpDir: null } },
            sessionTerminalHostByMachineId: releasedHostMap,
        });
        expect(resolveTerminalHost({ settings: otherMachine, machineId: 'a' })).toBe('agent_manager');

        const herdr = releasedEcho({
            sessionTmuxByMachineId: { ...releasedTmuxMap, a: { ...releasedTmuxMap.a, useTmux: false } },
            sessionTerminalHostByMachineId: { ...releasedHostMap, a: 'herdr' },
        });
        expect(resolveTerminalHost({ settings: herdr, machineId: 'a' })).toBe('herdr');

        const tmux = releasedEcho({
            sessionTmuxByMachineId: { ...releasedTmuxMap, a: { ...releasedTmuxMap.a, useTmux: true } },
            sessionTerminalHostByMachineId: releasedHostMap,
        });
        expect(resolveTerminalHost({ settings: tmux, machineId: 'a' })).toBe('tmux');
    });

    it('keeps unknown hosts in the additive machine map without acting on them', () => {
        const settings = settingsParse({
            sessionExtendedTerminalHostByMachineId: { a: 'future_host', b: 'agent_manager' },
            sessionTmuxByMachineId: { a: { useTmux: false, sessionName: '', isolated: true, tmpDir: null } },
        });
        expect(resolveTerminalHost({ settings, machineId: 'a' })).toBe('none');
        expect(resolveTerminalHost({ settings, machineId: 'b' })).toBe('agent_manager');

        const herdr = applySettings(settings, buildMachineTerminalSettingsPatch({ settings, machineId: 'b', host: 'herdr' }));
        expect(resolveTerminalHost({ settings: herdr, machineId: 'b' })).toBe('herdr');
        expect(herdr.sessionExtendedTerminalHostByMachineId).toEqual({ a: 'future_host' });
    });

    it('preserves explicit global precedence and the released legacy boolean fallback', () => {
        const settings = settingsParse({ sessionTerminalHost: 'herdr', sessionUseTmux: true });
        expect(resolveTerminalHost({ settings, machineId: null })).toBe('herdr');
        const disabled = applySettings(settings, { sessionTerminalHost: 'legacy', sessionUseTmux: false });
        expect(resolveTerminalHost({ settings: disabled, machineId: null })).toBe('none');
    });
});
