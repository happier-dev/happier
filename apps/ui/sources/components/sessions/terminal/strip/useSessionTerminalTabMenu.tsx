import * as React from 'react';
import type { SessionTerminalWorkspaceV1 } from '@happier-dev/protocol/terminal/workspace';
import { useUnistyles } from 'react-native-unistyles';

import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import { t } from '@/text';
import { useKeyboardShortcutLabels } from '@/keyboard/shortcutLabels';

import { canRestartSessionTerminalTarget } from '../sessionTerminalActions';
import { getSplitMeasurementsForScope } from '../sessionTerminalWorkspaceRuntime';
import type { SessionTerminalTabDescriptor } from '../presentation/describeSessionTerminal';
import { createSessionTerminalLeafHandles } from './sessionTerminalLeafHandles';
import { buildSessionTerminalTabMenuItems, TERMINAL_MENU_GLYPH_PX } from './sessionTerminalMenus';

type Run = (actionId: 'session.terminals.focus' | 'session.terminals.split' | 'session.terminals.rename' | 'session.terminals.detach'
    | 'session.terminals.close' | 'session.terminals.close_others' | 'session.terminals.restart' | 'session.terminals.open_in_details', input?: Readonly<Record<string, unknown>>) => unknown;

/**
 * One terminal tab's menu (terminal lab M), shared by the desktop strip and list and the phone
 * Terminal page's chips: its items and what each does. Layout verbs go through the
 * `session.terminals.*` Actions (`run`), including restart; selection, paste and clear stay local
 * to the mounted terminal view through the scope-qualified leaf handles. A list row passes its own
 * terminal; a tab's menu acts on the tab's focused one.
 */
export function useSessionTerminalTabMenu(input: Readonly<{
    scopeId: string;
    workspace: SessionTerminalWorkspaceV1;
    tabs: readonly SessionTerminalTabDescriptor[];
    run: Run;
    canOpenNewShell?: boolean;
}>) {
    const { scopeId, workspace, tabs, run, canOpenNewShell } = input;
    const presentationId = React.useId();
    const { theme } = useUnistyles();
    const shortcutLabels = useKeyboardShortcutLabels();
    const leafHandles = React.useMemo(() => createSessionTerminalLeafHandles(scopeId, presentationId), [scopeId, presentationId]);
    const glyph = React.useCallback((name: IconName) => <Icon name={name} size={TERMINAL_MENU_GLYPH_PX} color={theme.colors.text.secondary} />, [theme.colors.text.secondary]);

    const items = React.useCallback((tabId: string, requestedTerminalId?: string) => {
        const tab = workspace.tabs.find((candidate) => candidate.id === tabId);
        const descriptor = tabs.find((candidate) => candidate.tabId === tabId);
        const terminal = tab?.terminals.find((candidate) => candidate.id === (requestedTerminalId ?? tab.focusedTerminalId));
        if (!tab || !descriptor || !terminal) return [];
        const handle = leafHandles.get(terminal.id);
        return buildSessionTerminalTabMenuItems({
            tab: descriptor,
            terminalId: terminal.id,
            mounted: { find: Boolean(handle?.find), copySelection: Boolean(handle?.copySelection), paste: Boolean(handle), clear: Boolean(handle), restart: Boolean(handle) },
            canRestart: canRestartSessionTerminalTarget(terminal.target.kind),
            canSplit: canOpenNewShell !== false && getSplitMeasurementsForScope(scopeId, tabId) !== null,
            splitShortcut: shortcutLabels['terminal.split'],
            canOpenInDetails: terminal.target.kind === 'workspace_shell',
            hasOtherTabs: workspace.tabs.length > 1,
        }, glyph);
    }, [canOpenNewShell, glyph, leafHandles, scopeId, shortcutLabels, tabs, workspace.tabs]);

    const select = React.useCallback((tabId: string, itemId: string, requestedTerminalId?: string) => {
        const tab = workspace.tabs.find((candidate) => candidate.id === tabId);
        const terminalId = requestedTerminalId ?? tab?.focusedTerminalId;
        if (!tab || !terminalId || !tab.terminals.some((terminal) => terminal.id === terminalId)) return;
        const handle = leafHandles.get(terminalId);
        switch (itemId) {
            case 'find': return handle?.find?.();
            case 'rename': {
                const current = tabs.find((candidate) => candidate.tabId === tabId)?.members.find((member) => member.terminalId === terminalId)?.title ?? '';
                void Modal.prompt(t('terminalWorkspace.rename.title'), undefined, { defaultValue: current, placeholder: t('terminalWorkspace.rename.placeholder') })
                    .then((title) => { if (title !== null) void run('session.terminals.rename', { terminalId, title: title.trim() || null }); });
                return;
            }
            case 'splitRight':
                if (workspace.activeTabId !== tabId || tab.focusedTerminalId !== terminalId) void run('session.terminals.focus', { terminalId });
                return void run('session.terminals.split', { tabId, target: { kind: 'workspace_shell' } });
            case 'moveToOwnTab': return void run('session.terminals.detach', { terminalId });
            case 'openInDetails':
                return void run('session.terminals.open_in_details', { terminalId });
            case 'copySelection': return handle?.copySelection?.();
            case 'paste': return handle?.paste();
            case 'clear': return handle?.clear();
            case 'restart': return void run('session.terminals.restart', { terminalId });
            case 'close': return void run('session.terminals.close', { terminalId });
            case 'closeOthers': return void run('session.terminals.close_others', { tabId });
        }
    }, [leafHandles, run, tabs, workspace.activeTabId, workspace.tabs]);

    return React.useMemo(() => ({ items, select, presentationId }), [items, select, presentationId]);
}
