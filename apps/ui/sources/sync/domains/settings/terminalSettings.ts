import type { Settings } from './settings';

export type TerminalSpawnOptions = {
    mode: 'tmux';
    tmux: {
        sessionName: string;
        isolated: boolean;
        tmpDir: string | null;
    };
} | { mode: 'zellij' } | { mode: 'herdr'; herdr: { sessionName: string } } | { mode: 'agent_manager' };

export type TerminalHost = 'none' | 'tmux' | 'zellij' | 'herdr' | 'agent_manager';

export const TERMINAL_HOST_DISPLAY_NAMES = {
    tmux: 'tmux',
    zellij: 'Zellij',
    herdr: 'Herdr',
    agent_manager: 'agent-manager',
} as const satisfies Record<Exclude<TerminalHost, 'none'>, string>;

type TerminalHostSettings = Pick<
    Settings,
    'sessionTerminalHost' | 'sessionUseTmux' | 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId' | 'sessionExtendedTerminalHostByMachineId'
>;

export function resolveTerminalHost(params: { settings: TerminalHostSettings; machineId: string | null }): TerminalHost {
    const { settings, machineId } = params;
    const override = machineId ? settings.sessionTmuxByMachineId?.[machineId] : undefined;
    // Released UIs can still select tmux on this machine. A false projection
    // also accompanies a non-tmux host, so it must not erase that additive choice.
    if (override?.useTmux) return 'tmux';
    const host = machineId ? settings.sessionTerminalHostByMachineId?.[machineId] : undefined;
    if (host) return host;
    // Released UIs choosing Herdr or Zellij write the map above, which wins.
    const extendedHost = machineId ? settings.sessionExtendedTerminalHostByMachineId?.[machineId] : undefined;
    if (extendedHost === 'agent_manager') return extendedHost;
    if (override) return 'none';
    return settings.sessionTerminalHost === 'legacy'
        ? (settings.sessionUseTmux ? 'tmux' : 'none')
        : settings.sessionTerminalHost ?? 'none';
}

export function buildMachineTerminalSettingsPatch(params: {
    settings: Settings;
    machineId: string;
    host: TerminalHost | null;
}): Pick<Settings, 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId' | 'sessionExtendedTerminalHostByMachineId'> {
    const { settings, machineId, host } = params;
    const tmuxByMachineId = { ...settings.sessionTmuxByMachineId };
    const hostByMachineId = { ...settings.sessionTerminalHostByMachineId };
    const extendedHostByMachineId = { ...settings.sessionExtendedTerminalHostByMachineId };
    delete hostByMachineId[machineId];
    delete extendedHostByMachineId[machineId];
    if (host === null) {
        delete tmuxByMachineId[machineId];
    } else {
        tmuxByMachineId[machineId] = {
            ...(tmuxByMachineId[machineId] ?? {
                sessionName: settings.sessionTmuxSessionName,
                isolated: settings.sessionTmuxIsolated,
                tmpDir: settings.sessionTmuxTmpDir,
            }),
            useTmux: host === 'tmux',
        };
        if (host === 'herdr' || host === 'zellij') hostByMachineId[machineId] = host;
        if (host === 'agent_manager') extendedHostByMachineId[machineId] = host;
    }
    return {
        sessionTmuxByMachineId: tmuxByMachineId,
        sessionTerminalHostByMachineId: hostByMachineId,
        sessionExtendedTerminalHostByMachineId: extendedHostByMachineId,
    };
}

function normalizeTmuxSessionName(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    return value.trim();
}

function normalizeOptionalString(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

export function resolveTerminalSpawnOptions(params: {
    settings: Settings;
    machineId: string | null;
}): TerminalSpawnOptions | null {
    const { settings, machineId } = params;

    const override = machineId ? settings.sessionTmuxByMachineId?.[machineId] : undefined;

    const selectedHost = resolveTerminalHost(params);
    if (selectedHost === 'none') return null;
    if (selectedHost === 'zellij') return { mode: 'zellij' };
    if (selectedHost === 'herdr') return { mode: 'herdr', herdr: { sessionName: 'default' } };
    if (selectedHost === 'agent_manager') return { mode: 'agent_manager' };

    // NOTE: empty string means "use current/most recent tmux session".
    const sessionName = (override ? normalizeTmuxSessionName(override.sessionName) : null)
        ?? normalizeTmuxSessionName(settings.sessionTmuxSessionName)
        ?? 'happy';

    const isolated = override ? override.isolated : settings.sessionTmuxIsolated;

    const tmpDir = (override ? normalizeOptionalString(override.tmpDir) : null)
        ?? normalizeOptionalString(settings.sessionTmuxTmpDir)
        ?? null;

    return {
        mode: 'tmux',
        tmux: {
            sessionName,
            isolated,
            tmpDir,
        },
    };
}
