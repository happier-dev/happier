import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { extractHappierToolsShellBridgeCommand } from '@happier-dev/protocol/tools/happierToolsShellBridge';
import type { HappierToolsShellBridgeCommand } from '@happier-dev/protocol';
import { isChangeTitleToolNameAlias } from '@happier-dev/protocol/tools/v2/aliases';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function extractHappierToolsShellBridgeCall(rawInput: unknown): Extract<HappierToolsShellBridgeCommand, { kind: 'call' }> | null {
    // Recorded Action projection requires an explicit command. Display may infer one from a title.
    const command = extractHappierToolsShellBridgeCommand(rawInput, (input) => {
        const record = asRecord(input);
        if (typeof record?.command === 'string') return record.command;
        return typeof record?.cmd === 'string' ? record.cmd : null;
    });
    return command?.kind === 'call' ? command : null;
}

export function resolveCanonicalToolNameFromHappierToolsShellBridge(rawInput: unknown): string | null {
    const command = extractHappierToolsShellBridgeCall(rawInput);
    if (!command) return null;

    if (command.source === 'happier') {
        if (command.tool.includes('/')) return null;
        if (isChangeTitleToolNameAlias(command.tool)) return 'change_title';
        return command.tool;
    }

    if (command.source === 'custom' && command.tool.includes('/')) {
        const [serverId, ...toolParts] = command.tool.split('/').filter(Boolean);
        if (!serverId || toolParts.length === 0) return null;
        return formatMcpToolWireNameV1(serverId, toolParts.join('__'));
    }

    return formatMcpToolWireNameV1(command.source, command.tool.replaceAll('/', '__'));
}

export function extractCanonicalInputFromHappierToolsShellBridge(rawInput: unknown): unknown | null {
    const command = extractHappierToolsShellBridgeCall(rawInput);
    if (!command) return null;
    const args =
        command.args && typeof command.args === 'object' && !Array.isArray(command.args)
            ? { ...(command.args as Record<string, unknown>) }
            : command.args != null
                ? { value: command.args }
                : {};
    return {
        ...args,
        happierToolsShellBridge: command,
    };
}
