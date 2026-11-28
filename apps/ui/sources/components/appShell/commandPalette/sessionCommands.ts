import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { executeMountedCurrentUiContextCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { presentActionExecutionResult } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { getSessionActionMetadata, resolveSessionActionTitle } from '@/components/sessions/actions/sessionActionMetadata';
import type { InputTypePickerHostContext } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { openSessionCommandTarget } from '@/components/sessions/actions/openSessionCommandTarget';
import { readSessionActionCommandIdentity } from '@/components/sessions/actions/sessionMenuCommands';
import { getKeyboardCommand } from '@/keyboard/commands';
import type { useNavigateToSession } from '@/hooks/session/useNavigateToSession';
import { t } from '@/text';
import type { Command } from './types';
import { readFocusedSessionActionCommandSource, readFocusedSessionActionTargetSource } from '@/components/sessions/actions/focusedSessionActionTargets';

type SessionCommandParams = Readonly<{
    reader: CurrentUiContextReader | null;
    execute(actionId: 'ui.current_context.read' | 'ui.current_context.command.invoke', input: unknown): Promise<ActionExecuteResult>;
    shortcutLabels?: Readonly<Partial<Record<string, string>>>;
    contextCategory?: string;
    /** Bound catalog identities remain usable on Home before a Session menu is mounted. */
    targetCommandIds?: readonly string[];
    pickerContext?: InputTypePickerHostContext;
    navigateToSession?: ReturnType<typeof useNavigateToSession>;
}>;

export function buildSessionCommands(params: SessionCommandParams): Command[] {
    const reader = params.reader;
    if (!reader) return [];
    const focusedSource = readFocusedSessionActionCommandSource();
    const descriptors = reader.readCurrentUiContext()?.commands ?? [];
    const listCommands = descriptors.filter(descriptor => {
        const command = reader.resolveCurrentUiCommand(descriptor.id)?.command;
        return command?.kind === 'hostLocal' && command.key?.startsWith('session.list.action:');
    });
    const commands = (readFocusedSessionActionTargetSource() !== null ? listCommands : descriptors).flatMap(descriptor => {
        const resolved = reader.resolveCurrentUiCommand(descriptor.id);
        const command = resolved?.command;
        if (resolved?.retirementSignal.aborted || command?.kind !== 'hostLocal' || !command.key) return [];
        const id = readSessionActionCommandIdentity(command.key)?.id;
        if (!id) return [];
        const metadata = getSessionActionMetadata(id.slice('session.action:'.length));
        if (!metadata) return [];
        const invoke = async (execute: SessionCommandParams['execute']) => {
            // Search dismisses before activation. Follow the current-context owner's push until
            // this same mounted declaration returns to the page, or its presenter retires.
            await new Promise<void>(resolve => {
                let unsubscribe = () => {};
                const check = () => {
                    const snapshot = reader.readCurrentUiContext();
                    const available = snapshot?.commands.some(candidate => reader.resolveCurrentUiCommand(candidate.id)?.command === command);
                    if (available || command.isMounted?.() === false || snapshot?.navigation.area !== 'modal') { unsubscribe(); resolve(); }
                };
                unsubscribe = reader.subscribe(check);
                check();
            });
            return executeMountedCurrentUiContextCommand({ reader, command, execute });
        };
        return [{ id, actionSpecId: 'ui.current_context.command.invoke',
            title: descriptor.title, subtitle: descriptor.description, icon: metadata?.icon,
            shortcut: params.shortcutLabels?.[id], category: t('commandPalette.commands.actionsCategory'),
            ...(params.contextCategory ? { contextCategory: params.contextCategory } : {}),
            action: async () => { presentActionExecutionResult(await invoke(params.execute)); },
        }];
    });
    const grouped = new Map<string, Command[]>();
    for (const command of commands) {
        const group = grouped.get(command.id);
        if (group) group.push(command);
        else grouped.set(command.id, [command]);
    }
    const built = [...grouped.values()].map((group): Command => {
        const chooseTarget = () => openSessionCommandTarget({ commandId: group[0]!.id,
            title: group[0]!.title, reader, execute: params.execute, pickerContext: params.pickerContext,
            navigateToSession: params.navigateToSession });
        return { ...group[0]!, chooseTarget, shortcutCommandId: getKeyboardCommand(group[0]!.id)?.id,
            action: async invocation => {
                if (invocation?.targetMode === 'ask') { await chooseTarget(); return; }
                focusedSource?.setCommandPalettePresented(true);
                try { for (const command of group) await command.action(); }
                finally { focusedSource?.setCommandPalettePresented(false); }
            },
        };
    });
    for (const id of params.targetCommandIds ?? []) {
        if (grouped.has(id) || !id.startsWith('session.action:')) continue;
        const metadata = getSessionActionMetadata(id.slice('session.action:'.length));
        if (!metadata) continue;
        const title = resolveSessionActionTitle(metadata);
        const chooseTarget = () => openSessionCommandTarget({ commandId: id, title, reader,
            execute: params.execute, pickerContext: params.pickerContext, navigateToSession: params.navigateToSession });
        built.push({ id, title, icon: metadata.icon, shortcut: params.shortcutLabels?.[id],
            actionSpecId: 'ui.current_context.command.invoke', category: t('commandPalette.commands.actionsCategory'),
            chooseTarget, shortcutCommandId: getKeyboardCommand(id)?.id, action: chooseTarget });
    }
    return built;
}

export type SessionCommandDemand = (() => void) & Readonly<{ setModalId(modalId: string | null | undefined): void }>;

/** Returns the same mounted source's withdrawal, including after its descriptors leave the snapshot. */
export function setSessionCommandPalettePresented(params: SessionCommandParams & Readonly<{ presented: boolean; modalId?: string | null }>): SessionCommandDemand {
    const reader = params.reader;
    const focusedSource = reader ? readFocusedSessionActionCommandSource() : null;
    const sources = reader?.readCurrentUiContext()?.commands.flatMap(descriptor => {
        const resolved = reader.resolveCurrentUiCommand(descriptor.id);
        const command = resolved?.command;
        return command?.kind === 'hostLocal' && command.key?.startsWith('session.') && command.setCommandPalettePresented
            ? [{ setPresented: command.setCommandPalettePresented }] : [];
    }) ?? [];
    if (focusedSource) sources.push({ setPresented: focusedSource.setCommandPalettePresented });
    if (!reader || sources.length === 0) return Object.assign(() => {}, { setModalId: () => {} });
    const release = Object.assign(() => { for (const source of sources) source.setPresented(false); }, {
        setModalId: (modalId: string | null | undefined) => { for (const source of sources) source.setPresented(true, modalId); },
    });
    if (!params.presented) { release(); return release; }
    for (const source of sources) source.setPresented(true, params.modalId);
    return release;
}
