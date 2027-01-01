import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import type { Command } from './types';
import type { KeyboardCommandId } from '@/keyboard/types';
import { isActionKeyboardCommand } from '@/keyboard/runtime';
import { parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { fireAndForget } from '@/utils/system/fireAndForget';

type CommandPaletteAction = NonNullable<ActionExecutorDeps['uiCommandPaletteAction']>;
type CommandPaletteActionRequest = Parameters<CommandPaletteAction>[0];

export const SETTING_OPERATION_COMMAND_PREFIX = 'setting-operation:';

let mountedCatalog: Readonly<{
    read: (keyboardCommandId?: KeyboardCommandId) => readonly Command[];
    prepareSettingsCommands?: () => Promise<unknown> | undefined;
}> | null = null;

/** Binds the existing command builder for this shell's mounted lifetime. */
export function registerCommandPaletteActionCatalog(
    buildCommands: (keyboardCommandId?: KeyboardCommandId) => readonly Command[],
    prepareSettingsCommands?: () => Promise<unknown> | undefined,
): () => void {
    const catalog = { read: buildCommands, prepareSettingsCommands };
    mountedCatalog = catalog;
    return () => {
        if (mountedCatalog === catalog) mountedCatalog = null;
    };
}

function findPaletteKeyboardCommand(commandId: KeyboardCommandId): Command | undefined {
    const commands = mountedCatalog?.read(commandId);
    const actionId = commandId.startsWith('action:') ? commandId.slice('action:'.length) : null;
    const pluginIdentity = actionId ? parseQualifiedPluginActionId(actionId) : null;
    const actionSpecId = pluginIdentity ? buildQualifiedPluginContributionKey(pluginIdentity) : actionId;
    return commands?.find(entry => entry.id === commandId)
        ?? (actionSpecId ? commands?.find(entry => entry.actionSpecId === actionSpecId
            || entry.id === `plugin-action:${actionSpecId}`) : undefined);
}

/** Additional availability for shortcuts that use a palette presenter. */
export function isPaletteActionShortcutAvailable(commandId: KeyboardCommandId): boolean {
    return !isActionKeyboardCommand(commandId) || findPaletteKeyboardCommand(commandId) !== undefined;
}

/** A bound shortcut consumes the same current command and UI invocation as its palette row. */
export function executeCommandPaletteKeyboardCommand(commandId: KeyboardCommandId,
    invocation?: Parameters<Command['action']>[0]): 'handled' | 'pass' {
    const command = findPaletteKeyboardCommand(commandId);
    if (!command) return 'pass';
    fireAndForget(Promise.resolve().then(() => command.action(invocation)), { tag: 'CommandPalette.keyboard' });
    return 'handled';
}

/** Re-resolve every command at invocation time; never retain an obsolete callback. */
export async function executeCommandPaletteAction(request: CommandPaletteActionRequest): Promise<ActionExecuteResult> {
    if (request.context.signal?.aborted || !mountedCatalog) {
        return { ok: false, errorCode: 'unsupported_action', error: 'command_palette_not_mounted' };
    }
    const catalog = mountedCatalog;
    const commandId = request.actionId === 'ui.command_palette.invoke'
        ? (request.input as Readonly<{ commandId: string }>).commandId
        : null;
    if (commandId === null || commandId.startsWith(SETTING_OPERATION_COMMAND_PREFIX)) {
        try { await catalog.prepareSettingsCommands?.(); }
        catch (error) {
            if (request.context.signal?.aborted) {
                return { ok: false, errorCode: 'cancelled', error: 'cancelled' };
            }
            if (commandId !== null && catalog === mountedCatalog) {
                const rawCode = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' && error.code.trim()
                    ? error.code.trim()
                    : null;
                const code = rawCode ?? 'settings_presentation_unavailable';
                return { ok: false, errorCode: code, error: code };
            }
        }
    }
    if (catalog !== mountedCatalog || request.context.signal?.aborted) {
        return { ok: false, errorCode: 'unsupported_action', error: 'command_palette_not_mounted' };
    }
    const commands = catalog.read().filter((command) => command.actionSpecId === undefined
        || (request.context.executeOrdinaryChildAction !== undefined && command.invokeAction !== undefined));
    if (request.actionId === 'ui.command_palette.list') {
        return {
            ok: true,
            result: {
                commands: commands.map(({ id, title, subtitle, category }) => ({
                    id, title,
                    ...(subtitle === undefined ? {} : { subtitle }),
                    ...(category === undefined ? {} : { category }),
                })),
            },
        };
    }
    const command = commands.find((entry) => entry.id === commandId);
    if (!command || catalog !== mountedCatalog || request.context.signal?.aborted) {
        return { ok: false, errorCode: 'unsupported_action', error: 'command_palette_entry_unavailable' };
    }
    if (command.invokeAction) {
        const outcome = await command.invokeAction(request.context);
        if (!outcome.ok || ActionApprovalRequestCreatedResultAnswerSchema.safeParse(outcome.result).success) return outcome;
        return { ...outcome, result: { invoked: true } };
    }
    await command.action();
    return { ok: true, result: { invoked: true } };
}
