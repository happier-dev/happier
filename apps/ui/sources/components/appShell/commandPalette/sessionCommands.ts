import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { executeMountedCurrentUiContextCommand } from '@/components/appShell/currentUiContext/currentUiContextActionRuntime';
import { presentActionExecutionResult } from '@/sync/ops/actions/alertActionExecutionFailure';
import { resolveSessionActionTitle } from '@/components/sessions/actions/sessionActionMetadata';
import type { InputTypePickerHostContext } from '@/components/sessions/actions/InputTypePickerHostProvider';
import { openSessionCommandTarget } from '@/components/sessions/actions/openSessionCommandTarget';
import { readSessionActionCommandIdentity } from '@/components/sessions/actions/sessionMenuCommands';
import { isBoardPaletteCommandId } from '@/components/boards/boardPaletteCommandIds';
import type { CurrentUiContextHostCommand } from '@/components/appShell/currentUiContext/currentUiContextModel';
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

async function invokeAfterPaletteCloses(
    reader: CurrentUiContextReader,
    command: CurrentUiContextHostCommand,
    execute: SessionCommandParams['execute'],
    waitForPage = false,
) {
    // Search dismisses before activation. Follow the current-context owner's push until
    // this same mounted declaration returns to the page, or its presenter retires.
    await new Promise<void>(resolve => {
        let unsubscribe = () => {};
        const check = () => {
            const snapshot = reader.readCurrentUiContext();
            const available = snapshot?.commands.some(candidate => reader.resolveCurrentUiCommand(candidate.id)?.command === command);
            if ((!waitForPage && available) || command.isMounted?.() === false || snapshot?.navigation.area !== 'modal') { unsubscribe(); resolve(); }
        };
        unsubscribe = reader.subscribe(check);
        check();
    });
    return executeMountedCurrentUiContextCommand({ reader, command, execute });
}

export function buildBoardCommands({ reader, execute }: Pick<SessionCommandParams, 'reader' | 'execute'>): Command[] {
    if (!reader) return [];
    return reader.readCurrentUiContext()?.commands.flatMap(descriptor => {
        const resolved = reader.resolveCurrentUiCommand(descriptor.id);
        const command = resolved?.command;
        if (resolved?.retirementSignal.aborted || command?.kind !== 'hostLocal' || !isBoardPaletteCommandId(command.key)) return [];
        return [{
            id: command.key,
            title: descriptor.title,
            actionSpecId: 'ui.current_context.command.invoke',
            category: t('commandPalette.commands.actionsCategory'),
            action: async () => { presentActionExecutionResult(await invokeAfterPaletteCloses(reader, command, execute, true)); },
        }];
    }) ?? [];
}

export function buildSessionCommands(params: SessionCommandParams): Command[] {
    const reader = params.reader;
    if (!reader) return [];
    const openTarget = (commandKey: string, title: string) => openSessionCommandTarget({
        commandKey, title, reader, execute: params.execute, pickerContext: params.pickerContext,
        navigateToSession: params.navigateToSession,
    });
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
        const identity = readSessionActionCommandIdentity(command.key);
        if (!identity) return [];
        const { id, metadata } = identity;
        const commandKey = command.key;
        return [{ id, chooseTarget: () => openTarget(commandKey, descriptor.title), actionSpecId: 'ui.current_context.command.invoke',
            title: descriptor.title, subtitle: descriptor.description, icon: metadata.icon,
            shortcut: params.shortcutLabels?.[id], category: t('commandPalette.commands.actionsCategory'),
            ...(params.contextCategory ? { contextCategory: params.contextCategory } : {}),
            action: async () => { presentActionExecutionResult(await invokeAfterPaletteCloses(reader, command, params.execute)); },
        }];
    });
    const grouped = new Map<string, typeof commands>();
    for (const command of commands) {
        const group = grouped.get(command.id);
        if (group) group.push(command);
        else grouped.set(command.id, [command]);
    }
    const built = [...grouped.values()].map((group): Command => {
        const { chooseTarget } = group[0]!;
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
        const metadata = readSessionActionCommandIdentity(id)?.metadata;
        if (!metadata) continue;
        const title = resolveSessionActionTitle(metadata);
        const chooseTarget = () => openTarget(id, title);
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
