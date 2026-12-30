import {
    isLegacyAdoptedHerdrCoreTerminal,
    isSessionTerminalPermanentlyAbsent,
    normalizeHerdrTerminalIdentity,
    readZellijTerminalIdentity,
    readAgentManagerTerminalIdentity,
} from '@happier-dev/protocol/sessions/metadata/terminalMetadata';

import type { Metadata } from '@happier-dev/session-core/state';

export function getAttachCommandForSession(params: {
    sessionId: string;
    terminal: Metadata['terminal'] | null | undefined;
}): string | null {
    const { sessionId, terminal } = params;
    if (!terminal || isLegacyAdoptedHerdrCoreTerminal(terminal)) return null;
    if (terminal.mode === 'tmux') {
        if (!terminal.tmux?.target) return null;
    } else if (terminal.mode === 'agent_manager') {
        if (!readAgentManagerTerminalIdentity(terminal.agentManager)) return null;
    } else if (terminal.mode === 'zellij') {
        if (!readZellijTerminalIdentity(terminal.zellij)) return null;
    } else if (terminal.mode === 'herdr' || terminal.mode === 'herdr_core') {
        if (!normalizeHerdrTerminalIdentity(terminal.mode === 'herdr' ? terminal.herdr : terminal.herdrCore)) return null;
    } else if (terminal.mode === 'windows_terminal') {
        if (!terminal.windows?.windowId) return null;
    } else if (terminal.mode === 'windows_console') {
        if (terminal.windows?.host !== 'console') return null;
    } else if (terminal.mode === 'pty') {
        if (terminal.pty?.host !== 'holder') return null;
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
