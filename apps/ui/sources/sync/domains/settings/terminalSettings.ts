import {
    buildMachineTerminalSettingsPatch as buildCanonicalMachineTerminalSettingsPatch,
    readMachineTerminalHostOverride,
    resolveTerminalHost,
    type MachineTerminalHost,
} from '@happier-dev/protocol/actions/settings/accountSettingBindings';
import { presentMachineAuthorityV1 } from '@happier-dev/protocol/machines/machineAuthorityV1';
import type { Settings } from './settings';

export type TerminalSpawnOptions = {
    mode: 'tmux';
    tmux: {
        sessionName: string;
        isolated: boolean;
        tmpDir: string | null;
    };
} | { mode: Exclude<TerminalHost, 'none' | 'tmux' | 'herdr'> } | { mode: 'herdr'; herdr: { sessionName: string } };

export type TerminalHost = MachineTerminalHost;

export const TERMINAL_HOST_DISPLAY_NAMES = {
    tmux: 'tmux',
    zellij: 'Zellij',
    herdr: 'Herdr',
    agent_manager: 'Agent Manager',
    herdr_core: 'Herdr Core (hc)',
} as const satisfies Record<Exclude<TerminalHost, 'none'>, string>;

export type TerminalSpawnSettings = Pick<Settings,
    | 'sessionTerminalHost' | 'sessionUseTmux' | 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId'
    | 'sessionTmuxSessionName' | 'sessionTmuxIsolated' | 'sessionTmuxTmpDir' | 'sessionTmuxOptionsByMachineId'>;

export { resolveTerminalHost };

/**
 * With Separate users on, Agents run as their own Linux user while tmux, Zellij and Herdr belong to the
 * computer's owner, so a Session there never opens in one. False while the computer's setting isn't known.
 */
export function machineRunsSessionsWithoutTerminalHost(
    machineMetadata: Readonly<{ platform?: string | null; agentIsolation?: unknown }> | null | undefined,
): boolean {
    return presentMachineAuthorityV1({ platform: machineMetadata?.platform, isolationPolicy: machineMetadata?.agentIsolation })
        .separateUsers.placement === 'member';
}

export function buildMachineTerminalSettingsPatch(params: {
    settings: Settings;
    machineId: string;
    host: TerminalHost | null;
}): Pick<Settings, 'sessionTmuxByMachineId' | 'sessionTerminalHostByMachineId'> {
    return buildCanonicalMachineTerminalSettingsPatch({ settings: params.settings, machineId: params.machineId,
        host: params.host });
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
    settings: TerminalSpawnSettings;
    machineId: string | null;
    machineMetadata?: Parameters<typeof machineRunsSessionsWithoutTerminalHost>[0];
}): TerminalSpawnOptions | null {
    const { settings, machineId } = params;
    if (machineRunsSessionsWithoutTerminalHost(params.machineMetadata)) return null;

    const selectedHost = resolveTerminalHost(params);
    if (selectedHost === 'none') return null;
    if (selectedHost === 'herdr') return { mode: 'herdr', herdr: { sessionName: 'default' } };
    if (selectedHost !== 'tmux') return { mode: selectedHost };

    const override = machineId ? readMachineTerminalHostOverride(settings, machineId).tmux : undefined;
    // NOTE: empty string means "use current/most recent tmux session".
    const sessionName = (override ? normalizeTmuxSessionName(override.sessionName) : null)
        ?? normalizeTmuxSessionName(settings.sessionTmuxSessionName)
        ?? 'happy';

    const isolated = override?.isolated ?? settings.sessionTmuxIsolated;

    const tmpDir = override?.tmpDir === null
        ? null
        : normalizeOptionalString(override?.tmpDir) ?? normalizeOptionalString(settings.sessionTmuxTmpDir);

    return {
        mode: 'tmux',
        tmux: {
            sessionName,
            isolated,
            tmpDir,
        },
    };
}
