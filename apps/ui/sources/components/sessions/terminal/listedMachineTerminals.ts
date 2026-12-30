import * as React from 'react';
import type { DaemonTerminalEnsureRequest, DaemonTerminalListEntryV1 } from '@happier-dev/protocol/daemon/terminal';
import { isAbsoluteWorkspaceRootPathV1, normalizeWorkspaceRootPathV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { SessionTerminalTabV1, SessionTerminalViewTargetV1 } from '@happier-dev/protocol/terminal/workspace';

import { parseSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useSessionShellAvailability } from '@/hooks/machine/useMachineShellAvailability';
import { machineTerminalList } from '@/sync/ops/machineTerminal';

import { readTerminalKeySessionId, resolveSessionTerminalIdentity } from './sessionTerminalMode';

/**
 * What is running on this machine, read from the daemon's PTY registry. `unsupported` is an older
 * daemon without the method: its rows are simply absent (the approved fallback). An error is not an
 * empty result.
 */
export type ListedMachineTerminals =
    | Readonly<{ status: 'idle' | 'loading' | 'unsupported' | 'error' }>
    | Readonly<{ status: 'ready'; terminals: readonly DaemonTerminalListEntryV1[] }>;

/** A script belongs to its Project, so the computer names no Session for it; the key of the tab that started it does. */
function nameScriptSession(entry: DaemonTerminalListEntryV1): DaemonTerminalListEntryV1 {
    const sessionId = entry.sessionId ?? readTerminalKeySessionId(entry.terminalKey);
    return sessionId ? { ...entry, sessionId } : entry;
}

export async function readListedMachineTerminals(
    machineId: string,
    serverId: string | null,
    signal?: AbortSignal,
): Promise<ListedMachineTerminals> {
    try {
        const response = await machineTerminalList(machineId, { serverId, ...(signal ? { signal } : {}) });
        if (response === null) return { status: 'unsupported' };
        return response.ok ? { status: 'ready', terminals: response.terminals.map(nameScriptSession) } : { status: 'error' };
    } catch {
        return { status: 'error' };
    }
}

/** The listed process of one tab. A script belongs to its Project, so its entry names no Session: the tab's own key decides. */
export function findTabTerminal(terminals: readonly DaemonTerminalListEntryV1[],
    request: Pick<DaemonTerminalEnsureRequest, 'terminalKey' | 'cwd' | 'sessionId' | 'launch'>): DaemonTerminalListEntryV1 | undefined {
    const cwd = request.cwd;
    const comparableCwd = cwd && isAbsoluteWorkspaceRootPathV1(cwd) ? normalizeWorkspaceRootPathV1(cwd) : null;
    const script = request.launch?.kind === 'package_script';
    const matches = terminals.filter(terminal => terminal.terminalKey === request.terminalKey
        && terminal.sessionId === (script ? undefined : request.sessionId)
        && (script || cwd === undefined || terminal.cwd === cwd
            || (comparableCwd !== null && isAbsoluteWorkspaceRootPathV1(terminal.cwd)
                && normalizeWorkspaceRootPathV1(terminal.cwd) === comparableCwd)));
    return matches.length === 1 ? matches[0] : undefined;
}

/** Reads the list once each time `active` begins (Jump opens, the + menu opens); inactive, it asks nothing. */
export function useListedMachineTerminals(input: Readonly<{
    active: boolean; sessionPresented?: boolean; sessionId: string; machineId: string | null; serverId: string | null;
}>) {
    const { active, machineId, serverId, sessionId } = input;
    const { canOpenNewShell, useSessionCensus, availability } = useSessionShellAvailability({
        active: active || input.sessionPresented === true, machineId, serverId, sessionId,
    });
    const [listed, setListed] = React.useState<ListedMachineTerminals>({ status: 'idle' });
    React.useEffect(() => {
        if (!active || !machineId || useSessionCensus) {
            setListed((current) => current.status === 'idle' ? current : { status: 'idle' });
            return;
        }
        const controller = new AbortController();
        setListed({ status: 'loading' });
        void readListedMachineTerminals(machineId, serverId, controller.signal).then((next) => {
            if (!controller.signal.aborted) setListed(next);
        });
        return () => controller.abort();
    }, [active, machineId, serverId, useSessionCensus]);
    const sessionListed = React.useMemo<ListedMachineTerminals>(() => availability.sessionTerminals
        ? { status: 'ready', terminals: availability.sessionTerminals }
        : { status: availability.state.kind === 'loading' ? 'loading' : 'error' },
    [availability.sessionTerminals, availability.state.kind]);
    return { listed: useSessionCensus ? sessionListed : listed, canOpenNewShell };
}

/** What this session's tabs already show, so a listed terminal that is a tab is not offered twice: a shell by its key, a view by its process. */
export function readShownTerminals(sessionId: string, scopeId: string, tabs: readonly SessionTerminalTabV1[]): ReadonlySet<string> {
    return new Set(tabs.flatMap((tab) => tab.terminals.map((terminal) => terminal.target.kind === 'terminal_view'
        ? terminal.target.terminalId
        : resolveSessionTerminalIdentity({ sessionId, scopeId, terminal }).terminalKey)));
}

const isShown = (entry: DaemonTerminalListEntryV1, shown: ReadonlySet<string>): boolean => shown.has(entry.terminalKey) || shown.has(entry.terminalId);

type ListedSelection = Readonly<{ listed: ListedMachineTerminals; sessionId: string; shownTerminals: ReadonlySet<string> }>;

/** The listed PTYs another session of this machine owns: not this session's, newest-running first. */
export function selectOtherSessionTerminals(input: ListedSelection): readonly DaemonTerminalListEntryV1[] {
    if (input.listed.status !== 'ready') return [];
    return input.listed.terminals
        .filter((entry) => entry.sessionId !== undefined && entry.sessionId !== input.sessionId && !isShown(entry, input.shownTerminals))
        .slice()
        .sort((a, b) => Number(a.ended) - Number(b.ended));
}

/** This session's running terminals that are no tab yet: its Agent opened one under its own key, or another device did. */
export function selectOwnUnshownTerminals(input: ListedSelection): readonly DaemonTerminalListEntryV1[] {
    if (input.listed.status !== 'ready') return [];
    return input.listed.terminals
        .filter((entry) => entry.sessionId === input.sessionId && !entry.ended && !isShown(entry, input.shownTerminals));
}

/** The name its opener gave it. A key a session pane made says nothing to a person, so that one is named by its folder. */
export function nameOwnUnshownTerminal(entry: DaemonTerminalListEntryV1, folder: string): string {
    return parseSessionPaneScopeId(entry.terminalKey) ? folder : entry.terminalKey;
}

/** Showing a listed terminal attaches to the running process. Only this session's own takes typing. */
export function buildListedTerminalTarget(entry: DaemonTerminalListEntryV1, machineId: string, sessionId: string): SessionTerminalViewTargetV1 {
    return {
        kind: 'terminal_view', machineId, terminalId: entry.terminalId, terminalKey: entry.terminalKey, cwd: entry.cwd,
        ...(entry.sessionId ? { sessionId: entry.sessionId } : {}),
        ...(entry.sessionId === sessionId ? { interactive: true as const } : {}),
    };
}
