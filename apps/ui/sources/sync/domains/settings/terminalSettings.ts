import type { Settings } from './settings';

export type TerminalSpawnOptions = {
    mode: 'tmux';
    tmux: {
        sessionName: string;
        isolated: boolean;
        tmpDir: string | null;
    };
} | { mode: 'zellij' } | { mode: 'herdr'; herdr: { sessionName: string } } | { mode: 'herdr_core' } | { mode: 'agent_manager' };

export const TERMINAL_HOSTS = ['none', 'tmux', 'zellij', 'herdr', 'herdr_core', 'agent_manager'] as const;
export type TerminalHost = typeof TERMINAL_HOSTS[number];

export const TERMINAL_HOST_DISPLAY_NAMES = {
    tmux: 'tmux',
    zellij: 'Zellij',
    herdr: 'Herdr',
    // Herdr (the terminal app) and herdr-core (`hc`) are separate runtimes.
    herdr_core: 'Herdr Core (hc)',
    agent_manager: 'agent-manager',
} as const satisfies Record<Exclude<TerminalHost, 'none'>, string>;

/** Hosts newer than every released app's strict terminal-host enums; see `sessionExtendedTerminalHost`. */
const EXTENDED_TERMINAL_HOSTS = ['herdr_core', 'agent_manager'] as const satisfies readonly TerminalHost[];
type ExtendedTerminalHost = (typeof EXTENDED_TERMINAL_HOSTS)[number];

function isExtendedTerminalHost(value: unknown): value is ExtendedTerminalHost {
    return (EXTENDED_TERMINAL_HOSTS as readonly unknown[]).includes(value);
}

type AccountTerminalHostSettings = Pick<Settings, 'sessionTerminalHost' | 'sessionUseTmux' | 'sessionExtendedTerminalHost'>;
type MachineTerminalHostSettings = Pick<Settings, 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId' | 'sessionExtendedTerminalHostByMachineId'>;
type TerminalHostSettings = AccountTerminalHostSettings & MachineTerminalHostSettings;

export function buildAccountTerminalSettingsPatch(host: TerminalHost): AccountTerminalHostSettings {
    return {
        sessionTerminalHost: isExtendedTerminalHost(host) ? 'legacy' : host,
        sessionUseTmux: host === 'tmux',
        sessionExtendedTerminalHost: isExtendedTerminalHost(host) ? host : null,
    };
}

export function readMachineTerminalHostOverride(settings: MachineTerminalHostSettings, machineId: string): TerminalHost | null {
    const override = settings.sessionTmuxByMachineId?.[machineId];
    // Released UIs can still select tmux on this machine. A false projection
    // also accompanies a non-tmux host, so it must not erase that additive choice.
    if (override?.useTmux) return 'tmux';
    const host = settings.sessionTerminalHostByMachineId?.[machineId];
    if (host) return host;
    // Released UIs choosing Herdr or Zellij write the map above, which wins.
    const extendedHost = settings.sessionExtendedTerminalHostByMachineId?.[machineId];
    if (isExtendedTerminalHost(extendedHost)) return extendedHost;
    return override ? 'none' : null;
}

export function resolveTerminalHost(params: { settings: TerminalHostSettings; machineId: string | null }): TerminalHost {
    const { settings, machineId } = params;
    const override = machineId ? readMachineTerminalHostOverride(settings, machineId) : null;
    if (override !== null) return override;
    if (settings.sessionTerminalHost !== 'legacy') return settings.sessionTerminalHost ?? 'none';
    if (settings.sessionUseTmux) return 'tmux';
    // Older apps see the legacy plain default. Their explicit host selection still wins.
    return settings.sessionExtendedTerminalHost ?? 'none';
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
        if (isExtendedTerminalHost(host)) extendedHostByMachineId[machineId] = host;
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
    if (selectedHost === 'herdr_core' || selectedHost === 'agent_manager') return { mode: selectedHost };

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
