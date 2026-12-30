import { normalizeHerdrCoreTerminalIdentity, parseAdoptedSessionName } from '@happier-dev/protocol';

import type { Metadata } from '@/sync/domains/state/storageTypes';

/** A terminal the person started in Herdr. Happier cannot attach to it, only Herdr can show it. */
export function isAdoptedHerdrCoreTerminal(terminal: Metadata['terminal'] | null | undefined): boolean {
    return terminal?.mode === 'herdr_core' && parseAdoptedSessionName(terminal.herdrCore?.sessionName ?? '') !== null;
}

export function getAttachCommandForSession(params: {
    sessionId: string;
    terminal: Metadata['terminal'] | null | undefined;
}): string | null {
    const { sessionId, terminal } = params;
    if (!terminal) return null;
    if (terminal.mode === 'tmux') {
        if (!terminal.tmux?.target) return null;
    } else if (terminal.mode === 'zellij') {
        if (!terminal.zellij?.sessionName) return null;
    } else if (terminal.mode === 'herdr') {
        if (!terminal.herdr?.sessionName || !terminal.herdr.socketPath || !terminal.herdr.terminalId) return null;
    } else if (terminal.mode === 'herdr_core') {
        if (!normalizeHerdrCoreTerminalIdentity(terminal.herdrCore) || isAdoptedHerdrCoreTerminal(terminal)) return null;
    } else if (terminal.mode === 'agent_manager') {
        const identity = terminal.agentManager;
        if (!identity?.sessionName || !identity.socketPath || !identity.terminalId) return null;
    } else if (terminal.mode === 'windows_terminal') {
        if (!terminal.windows?.windowId) return null;
    } else if (terminal.mode === 'windows_console') {
        if (terminal.windows?.host !== 'console') return null;
    } else {
        return null;
    }
    return `happier attach ${sessionId}`;
}

export function getTmuxTargetForSession(terminal: Metadata['terminal'] | null | undefined): string | null {
    if (!terminal) return null;
    if (terminal.mode !== 'tmux') return null;
    return terminal.tmux?.target ?? null;
}

export function getTmuxFallbackReason(terminal: Metadata['terminal'] | null | undefined): string | null {
    if (!terminal) return null;
    if (terminal.mode !== 'plain') return null;
    if (terminal.requested !== 'tmux') return null;
    return terminal.fallbackReason ?? null;
}
