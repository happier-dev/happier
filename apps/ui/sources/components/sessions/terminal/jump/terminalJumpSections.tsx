import * as React from 'react';
import type { SessionTerminalActionId} from '@happier-dev/protocol/actions/sessionTerminalActionFamily';
import type { SessionTerminalTabV1 } from '@happier-dev/protocol/terminal/workspace';

import { AgentIcon } from '@/agents/registry/AgentIcon';
import { Icon } from '@/components/ui/icons/Icon';
import type { SelectionListSectionDescriptor, SelectionListStep } from '@/components/ui/selectionList';
import type { LocalServiceLaunchTarget } from '@/sync/domains/local/services/launch';
import { t } from '@/text';
import { formatKeybindingLabel } from '@/keyboard/bindings';
import { resolveKeyboardPlatform } from '@/keyboard/runtime';

import {
    describeSessionTerminalStatus,
    describeTerminalAddress,
    type SessionTerminalMark,
    type SessionTerminalStatus,
    type SessionTerminalTabDescriptor,
} from '../presentation/describeSessionTerminal';
import {
    buildListedTerminalTarget,
    nameOwnUnshownTerminal,
    selectOtherSessionTerminals,
    selectOwnUnshownTerminals,
    type ListedMachineTerminals,
} from '../listedMachineTerminals';
import { describeScriptCommand, describeScriptFolder, terminalFolderName } from '../scriptPlace';
import type { TerminalSurfaceSummary } from '../terminalSurfaceSummary';
import { TerminalJumpStatus } from './TerminalJumpStatus';

/** The one Action a Jump row runs; every row goes through the canonical session terminal Actions. */
export type TerminalJumpActivation = Readonly<{ actionId: SessionTerminalActionId; input: Readonly<Record<string, unknown>> }>;

export type TerminalJumpModel = Readonly<{
    step: SelectionListStep;
    activations: ReadonlyMap<string, TerminalJumpActivation>;
}>;

export type TerminalJumpModelInput = Readonly<{
    /** This session's tabs, described, in strip order. */
    tabs: readonly SessionTerminalTabDescriptor[];
    workspaceTabs: readonly SessionTerminalTabV1[];
    activeTabId: string | null;
    canOpenNewShell?: boolean;
    sessionId: string;
    /** What this session's tabs already show, so a listed PTY that is a tab is not offered twice. */
    shownTerminals: ReadonlySet<string>;
    machineId: string | null;
    machineName: string | null;
    /** The session's folder on that machine. */
    basePath: string | null;
    /** What runs on this machine, read once per Jump. */
    listed: ListedMachineTerminals;
    /** Last-known summaries of the listed PTYs, by terminal key. */
    readSummary: (terminalKey: string) => TerminalSurfaceSummary | null;
    readSessionName: (sessionId: string) => string;
    scripts: readonly LocalServiceLaunchTarget[];
}>;

function TerminalMarkIcon(props: Readonly<{ mark: SessionTerminalMark }>) {
    if (props.mark.kind === 'agent') return <AgentIcon agentId={props.mark.agentId} size={16} />;
    return <Icon name={props.mark.kind === 'machine' ? 'hard-drives' : 'terminal'} size={16} />;
}

const STATUS_WORDS: readonly SessionTerminalStatus[] = ['running', 'attention', 'exited', 'failed'];

/** A This-session row's second line: where it runs, or what it serves; never its status again. */
function describeTabSubtitle(tab: SessionTerminalTabDescriptor): string | undefined {
    if (tab.members.length > 1) {
        return t('terminalWorkspace.jump.split', {
            members: tab.members.map((member) => (member.url ? describeTerminalAddress(member.url) : member.title)).join(', '),
        });
    }
    const member = tab.members[0];
    if (!member) return undefined;
    if (member.url) return describeTerminalAddress(member.url);
    if (member.place) return member.place;
    const statusWords = new Set(STATUS_WORDS.map(status => describeSessionTerminalStatus(status)));
    if (member.status && member.detail === describeSessionTerminalStatus(member.status, member.title)) return undefined;
    return member.detail && !statusWords.has(member.detail) ? member.detail : undefined;
}

/**
 * The Terminals scope of the palette (terminal lab B4): This session in strip order with live status,
 * then its running terminals that are no tab yet,
 * Other sessions on this machine (read-only views), New, and — once something is typed — package
 * scripts that run in a new terminal tab.
 */
export function buildTerminalJumpModel(input: TerminalJumpModelInput, query: string): TerminalJumpModel {
    const activations = new Map<string, TerminalJumpActivation>();
    const sections: SelectionListSectionDescriptor[] = [];

    const running = input.machineId ? selectOwnUnshownTerminals(input) : [];
    if (input.tabs.length > 0 || running.length > 0) {
        sections.push({
            kind: 'static',
            id: 'terminal-jump:this-session',
            title: t('terminalWorkspace.jump.thisSession'),
            options: [...input.tabs.map((tab) => {
                const id = `this:${tab.tabId}`;
                const focused = input.workspaceTabs.find((candidate) => candidate.id === tab.tabId)?.focusedTerminalId;
                if (focused) activations.set(id, { actionId: 'session.terminals.focus', input: { terminalId: focused } });
                const subtitle = describeTabSubtitle(tab);
                const showing = tab.tabId === input.activeTabId;
                return {
                    id,
                    testID: `terminal-jump:${id}`,
                    label: tab.title,
                    ...(subtitle ? { subtitle } : {}),
                    searchText: tab.members.map((member) => [member.title, member.detail, member.place].filter(Boolean).join(' ')).join(' '),
                    icon: <TerminalMarkIcon mark={tab.mark} />,
                    rightAccessory: tab.status || showing ? <TerminalJumpStatus status={tab.status} showing={showing}
                        {...(tab.status === 'connection-lost' ? { title: tab.title } : {})} /> : undefined,
                };
            }), ...running.map((entry) => {
                const id = `running:${entry.terminalId}`;
                const summary = input.readSummary(entry.terminalKey);
                const title = nameOwnUnshownTerminal(entry, summary?.title ?? terminalFolderName(entry.cwd) ?? entry.cwd);
                activations.set(id, {
                    actionId: 'session.terminals.open',
                    input: { target: buildListedTerminalTarget(entry, input.machineId!, input.sessionId), title },
                });
                return {
                    id,
                    testID: `terminal-jump:${id}`,
                    label: title,
                    subtitle: summary?.url ? describeTerminalAddress(summary.url) : entry.cwd,
                    icon: <Icon name="terminal" size={16} />,
                    rightAccessory: summary?.url ? <TerminalJumpStatus status="running" showing={false} /> : undefined,
                };
            })],
        });
    }

    const foreign = selectOtherSessionTerminals(input);
    if ((foreign.length > 0 && input.machineId) || input.listed.status === 'error') {
        sections.push({
            kind: 'static',
            id: 'terminal-jump:other-sessions',
            title: t('terminalWorkspace.jump.otherSessions', { machine: input.machineName ?? '' }),
            ...(input.listed.status === 'error' ? { resultHint: t('terminalWorkspace.jump.otherSessionsUnavailable') } : {}),
            options: input.machineId ? foreign.map((entry) => {
                const id = `other:${entry.terminalId}`;
                const summary = input.readSummary(entry.terminalKey);
                const title = summary?.title ?? terminalFolderName(entry.cwd) ?? entry.cwd;
                const session = input.readSessionName(entry.sessionId!);
                activations.set(id, {
                    actionId: 'session.terminals.open',
                    input: { target: buildListedTerminalTarget(entry, input.machineId!, input.sessionId), title },
                });
                const status: SessionTerminalStatus | null = entry.ended ? 'exited' : summary?.url ? 'running' : null;
                const subtitle = entry.ended
                    ? entry.exit?.exitCode != null
                        ? t('terminalWorkspace.jump.foreignExitedWithCode', { session, code: entry.exit.exitCode })
                        : t('terminalWorkspace.jump.foreignExited', { session })
                    : t('terminalWorkspace.jump.foreignDetail', { session, detail: summary?.url ? describeTerminalAddress(summary.url) : entry.cwd });
                return {
                    id,
                    testID: `terminal-jump:${id}`,
                    label: title,
                    subtitle,
                    searchText: session,
                    icon: <Icon name="terminal" size={16} />,
                    rightAccessory: status ? <TerminalJumpStatus status={status} showing={false} /> : undefined,
                };
            }) : [],
        });
    }

    if (input.canOpenNewShell !== false) {
        activations.set('new:shell', { actionId: 'session.terminals.open', input: { target: { kind: 'workspace_shell' } } });
        sections.push({
            kind: 'static',
            id: 'terminal-jump:new',
            title: t('terminalWorkspace.jump.newGroup'),
            options: [{
                id: 'new:shell',
                testID: 'terminal-jump:new:shell',
                label: t('terminalWorkspace.newMenu.shellIn', { folder: terminalFolderName(input.basePath) ?? t('terminalWorkspace.shell') }),
                icon: <Icon name="plus" size={16} />,
            }],
        });
    }

    const scripts = query.trim().length > 0
        ? input.scripts.filter((script) => script.source === 'package_script' && script.sourceClass?.kind === 'package_script')
        : [];
    if (scripts.length > 0) {
        const placed = scripts.map((script) => ({
            title: script.sourceClass?.kind === 'package_script' ? script.sourceClass.scriptName : script.title,
            command: script.commandPreview ?? null,
            folder: script.sourceClass?.kind === 'package_script' ? describeScriptFolder(script.sourceClass.cwd, input.basePath) : null,
        }));
        sections.push({
            kind: 'static',
            id: 'terminal-jump:scripts',
            title: t('terminalWorkspace.jump.runScript'),
            options: scripts.map((script, index) => {
                const source = script.sourceClass!;
                const id = `script:${script.id}`;
                if (source.kind === 'package_script') {
                    activations.set(id, {
                        actionId: 'session.terminals.run_script',
                        input: { machineId: script.machineId, cwd: source.cwd, runTargetId: source.runTargetId, title: script.title },
                    });
                }
                return {
                    id,
                    testID: `terminal-jump:${id}`,
                    label: placed[index]!.title,
                    subtitle: t('terminalWorkspace.jump.scriptCommand', { command: describeScriptCommand(placed[index]!, placed, terminalFolderName(input.basePath)) }),
                    icon: <Icon name="play" size={16} />,
                };
            }),
        });
    }

    return {
        activations,
        step: {
            id: 'universal-search:terminals',
            title: t('terminalWorkspace.jump.title'),
            inputPlaceholder: t('terminalWorkspace.jump.title'),
            emptyStateLabel: t('selectionList.emptyMatch'),
            sections,
            footerHints: [
                { id: 'move', label: '↑↓', description: t('terminalWorkspace.jump.hintMove') },
                { id: 'show', label: '↵', description: t('terminalWorkspace.jump.hintShow') },
                { id: 'details', label: formatKeybindingLabel({ binding: 'Mod+Enter' }, resolveKeyboardPlatform()), description: t('terminalWorkspace.jump.hintOpenInDetails') },
                { id: 'everything', label: '⌫', description: t('terminalWorkspace.jump.hintSearchEverything') },
                { id: 'close', label: 'esc', description: t('terminalWorkspace.jump.hintClose') },
            ],
        },
    };
}
