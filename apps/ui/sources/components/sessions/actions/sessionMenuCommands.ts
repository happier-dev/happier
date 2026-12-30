import type { CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SESSION_ACTION_TOOL_CALLS_MENU_ID, SESSION_INFO_MACHINE_ACTION_ID, SESSION_INFO_SESSION_LOG_ACTION_ID } from './sessionActionIds';
import { getSessionActionMetadata, type SessionActionMetadata } from './sessionActionMetadata';
import { readSessionToolCallsMenuChoice } from './sessionToolCallsMenuState';

/** List menus, Headers and Info expose the same palette identity through their own presenters. */
export function readSessionActionCommandIdentity(key: string): Readonly<{ id: string; routeSuffix: '' | '/info'; metadata: SessionActionMetadata }> | null {
    const id = key.startsWith('session.list.action:') ? `session.action:${key.slice('session.list.action:'.length)}`
        : key.startsWith('session.action:') ? key
        : key.startsWith('session.info.') ? `session.action:${key}` : null;
    if (!id) return null;
    const actionId = id.slice('session.action:'.length);
    const toolCallsChoice = readSessionToolCallsMenuChoice(actionId);
    const metadata = getSessionActionMetadata(toolCallsChoice ? SESSION_ACTION_TOOL_CALLS_MENU_ID : actionId);
    if (!metadata || (metadata.menuOnly && !toolCallsChoice)) return null;
    const fromInfo = key.startsWith('session.info.');
    const opensFromHeader = actionId === SESSION_INFO_SESSION_LOG_ACTION_ID || actionId === SESSION_INFO_MACHINE_ACTION_ID;
    return { id, metadata, routeSuffix: actionId.startsWith('session.info.') && (fromInfo || !opensFromHeader) ? '/info' : '' };
}

/** UI presenters retain their dialogs; automation must use caller-aware domain Actions. */
export function createUiSessionPresenterCommand(command: CurrentUiContextLocalCommand): CurrentUiContextLocalCommand {
    return { ...command, invoke: (input, context, invocation) => context.surface === 'ui'
        ? command.invoke(input, context, invocation)
        : { ok: false, code: 'unsupported_action' } };
}

export function buildSessionMenuCommands(params: Readonly<{
    items: readonly DropdownMenuItem[];
    select: (actionId: string) => ReturnType<CurrentUiContextLocalCommand['invoke']>;
    keyPrefix?: 'session.action:' | 'session.list.action:';
    setCommandPalettePresented?: CurrentUiContextLocalCommand['setCommandPalettePresented'];
}>): CurrentUiContextLocalCommand[] {
    const commands: CurrentUiContextLocalCommand[] = [];
    const append = (items: readonly DropdownMenuItem[], parentTitle?: string) => {
        for (const item of items) {
            if (item.disabled) continue;
            const title = parentTitle ? `${parentTitle} · ${item.title}` : item.title;
            const key = `${params.keyPrefix ?? 'session.action:'}${item.id}`;
            if (!readSessionActionCommandIdentity(key)) {
                if (item.submenu) append(item.submenu.items, title);
            } else {
                commands.push(createUiSessionPresenterCommand({ key, title,
                    ...(item.subtitle ? { description: item.subtitle } : {}),
                    ...(params.setCommandPalettePresented ? { setCommandPalettePresented: params.setCommandPalettePresented } : {}),
                    invoke: () => params.select(item.id) }));
            }
        }
    };
    append(params.items);
    return commands;
}
