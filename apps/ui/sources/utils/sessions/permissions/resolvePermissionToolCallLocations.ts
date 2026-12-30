import type { Message, ToolCallMessage } from "@happier-dev/session-core/messages";
import { normalizeToolCallForRendering } from '@happier-dev/session-core/tools';
import { isGenericSubAgentToolName } from '@happier-dev/protocol/tools/v2';
import { readSubagentToolDescription } from '@/components/tools/catalog/core/readSubagentToolDescription';
import type { PermissionToolCallMessageLocation } from './permissionToolCallLocationTypes';

function normalizeSeq(seq: unknown): number | null {
    return typeof seq === 'number' && Number.isFinite(seq) ? Math.trunc(seq) : null;
}

function isToolCallMessage(m: Message | undefined | null): m is ToolCallMessage {
    return Boolean(m && m.kind === 'tool-call');
}

export function resolvePermissionToolCallLocations(params: Readonly<{
    permissionIds: readonly string[];
    messageIdsOldestFirst: readonly string[];
    messagesById: Readonly<Record<string, Message>>;
    toolIdToMessageId?: ReadonlyMap<string, string> | null;
    sidechainToolIdToMessageId?: ReadonlyMap<string, string> | null;
    /** When true, `toolIdToMessageId` (plus optional `sidechainToolIdToMessageId`) is exhaustive for transcript tool rows. */
    indexComplete?: boolean;
    resolveRouteMessageId?: ((messageId: string, message: ToolCallMessage | undefined | null) => string | null) | null;
    acceptToolCall?: (message: ToolCallMessage) => boolean;
}>): ReadonlyMap<string, PermissionToolCallMessageLocation | null> {
    const ids = params.permissionIds
        .map((id) => (typeof id === 'string' ? id.trim() : ''))
        .filter((id) => id.length > 0);
    const pendingPermissionIds = new Set(ids);
    const out = new Map<string, PermissionToolCallMessageLocation | null>();
    if (pendingPermissionIds.size === 0) return out;
    const accepts = (row: ToolCallMessage) => params.acceptToolCall?.(row) ?? true;

    const resolveRouteMessageId = (messageId: string, message: ToolCallMessage | undefined | null): string => {
        return params.resolveRouteMessageId?.(messageId, message) ?? messageId;
    };

    const nestedLocation = (child: ToolCallMessage, parent: ToolCallMessage, parentMessageId: string): PermissionToolCallMessageLocation => {
        const tool = normalizeToolCallForRendering(parent.tool);
        const subagentLabel = isGenericSubAgentToolName(tool.name) ? readSubagentToolDescription(tool.input) : null;
        return {
            kind: 'nested',
            parentMessageId,
            messageId: resolveRouteMessageId(child.id, child),
            seq: normalizeSeq(child.seq),
            ...(subagentLabel ? { subagentLabel } : {}),
        };
    };

    const hasToolIndex = Boolean(params.toolIdToMessageId && typeof params.toolIdToMessageId.get === 'function');
    const hasSidechainIndex = Boolean(params.sidechainToolIdToMessageId && typeof params.sidechainToolIdToMessageId.get === 'function');
    if (hasToolIndex || hasSidechainIndex) {
        // Group requested permission IDs by their indexed tool message ID.
        const unresolvedByToolMessageId = new Map<string, string[]>();
        for (const permissionId of pendingPermissionIds) {
            const toolMessageId = (hasToolIndex ? params.toolIdToMessageId!.get(permissionId) : undefined)
                ?? (hasSidechainIndex ? params.sidechainToolIdToMessageId!.get(permissionId) : undefined)
                ?? null;
            if (!toolMessageId) continue;
            const list = unresolvedByToolMessageId.get(toolMessageId);
            if (list) list.push(permissionId);
            else unresolvedByToolMessageId.set(toolMessageId, [permissionId]);
        }

        if (unresolvedByToolMessageId.size > 0) {
            // Fast path: scan top-level message IDs newest-to-oldest (pending prompts live at the tail).
            // Comparing string IDs avoids touching `messagesById` or calling `resolveRouteMessageId` for unrelated rows.
            for (let i = params.messageIdsOldestFirst.length - 1; i >= 0 && unresolvedByToolMessageId.size > 0; i -= 1) {
                const messageId = params.messageIdsOldestFirst[i];
                const permissionIdsForMessage = unresolvedByToolMessageId.get(messageId);
                if (!permissionIdsForMessage) continue;
                const msg = params.messagesById[messageId];
                if (!isToolCallMessage(msg) || !accepts(msg)) continue;
                const location: PermissionToolCallMessageLocation = {
                    kind: 'top',
                    messageId: resolveRouteMessageId(messageId, msg),
                    seq: normalizeSeq((msg as any).seq),
                };
                for (const permissionId of permissionIdsForMessage) out.set(permissionId, location);
                unresolvedByToolMessageId.delete(messageId);
            }

            // Nested path: only if some indexed toolMessageIds were not top-level, search parents with children newest-to-oldest.
            if (unresolvedByToolMessageId.size > 0) {
                const searchChildren = (
                    parent: ToolCallMessage,
                    getRootRouteId: () => string,
                ): void => {
                    const children = parent.children;
                    if (!Array.isArray(children) || children.length === 0 || unresolvedByToolMessageId.size === 0) return;
                    for (let c = children.length - 1; c >= 0 && unresolvedByToolMessageId.size > 0; c -= 1) {
                        const child = children[c];
                        if (!isToolCallMessage(child)) continue;
                        const permissionIdsForChild = unresolvedByToolMessageId.get(child.id);
                        if (permissionIdsForChild && accepts(child)) {
                            const location = nestedLocation(child, parent, getRootRouteId());
                            for (const permissionId of permissionIdsForChild) out.set(permissionId, location);
                            unresolvedByToolMessageId.delete(child.id);
                        }
                        if (unresolvedByToolMessageId.size > 0 && Array.isArray(child.children) && child.children.length > 0) {
                            searchChildren(child, getRootRouteId);
                        }
                    }
                };

                for (let i = params.messageIdsOldestFirst.length - 1; i >= 0 && unresolvedByToolMessageId.size > 0; i -= 1) {
                    const messageId = params.messageIdsOldestFirst[i];
                    const m = params.messagesById[messageId];
                    if (!isToolCallMessage(m) || !Array.isArray(m.children) || m.children.length === 0) continue;
                    let cachedRootRouteId: string | null = null;
                    const getRootRouteId = () => {
                        if (cachedRootRouteId === null) cachedRootRouteId = resolveRouteMessageId(m.id, m);
                        return cachedRootRouteId;
                    };
                    searchChildren(m, getRootRouteId);
                }
            }

            // Any remaining toolMessageId present in toolIdToMessageId but absent from messageIdsOldestFirst / children defaults to 'top'.
            for (const [toolMessageId, permissionIdsForMessage] of unresolvedByToolMessageId) {
                const msg = params.messagesById[toolMessageId];
                if (params.acceptToolCall && (!isToolCallMessage(msg) || !accepts(msg))) continue;
                const location: PermissionToolCallMessageLocation = {
                    kind: 'top',
                    messageId: isToolCallMessage(msg) ? resolveRouteMessageId(toolMessageId, msg) : toolMessageId,
                    seq: msg ? normalizeSeq((msg as any).seq) : null,
                };
                for (const permissionId of permissionIdsForMessage) out.set(permissionId, location);
            }
        }
    }

    if (out.size < pendingPermissionIds.size && (params.acceptToolCall || !(params.indexComplete === true && hasToolIndex))) {
        const visitNested = (
            parent: ToolCallMessage,
            getRootRouteId: () => string,
        ): void => {
            const children = parent.children;
            if (!Array.isArray(children) || children.length === 0 || out.size >= pendingPermissionIds.size) return;
            for (let c = children.length - 1; c >= 0 && out.size < pendingPermissionIds.size; c -= 1) {
                const child = children[c];
                if (!isToolCallMessage(child)) continue;
                const permissionId =
                    typeof child.tool?.permission?.id === 'string'
                        ? child.tool.permission.id
                        : null;
                if (permissionId && pendingPermissionIds.has(permissionId) && !out.has(permissionId) && accepts(child)) {
                    out.set(permissionId, nestedLocation(child, parent, getRootRouteId()));
                    if (out.size >= pendingPermissionIds.size) return;
                }
                if (Array.isArray(child.children) && child.children.length > 0) {
                    visitNested(child, getRootRouteId);
                }
            }
        };

        // Fallback scan newest-to-oldest with lazy root route resolution and early exit.
        for (let i = params.messageIdsOldestFirst.length - 1; i >= 0 && out.size < pendingPermissionIds.size; i -= 1) {
            const messageId = params.messageIdsOldestFirst[i];
            const m = params.messagesById[messageId];
            if (!isToolCallMessage(m)) continue;

            const permissionId =
                typeof m.tool?.permission?.id === 'string'
                    ? m.tool.permission.id
                    : null;
            if (permissionId && pendingPermissionIds.has(permissionId) && !out.has(permissionId) && accepts(m)) {
                out.set(permissionId, {
                    kind: 'top',
                    messageId: resolveRouteMessageId(m.id, m),
                    seq: normalizeSeq((m as any).seq),
                });
                if (out.size >= pendingPermissionIds.size) break;
            }

            if (Array.isArray(m.children) && m.children.length > 0) {
                let cachedRootRouteId: string | null = null;
                const getRootRouteId = () => {
                    if (cachedRootRouteId === null) cachedRootRouteId = resolveRouteMessageId(m.id, m);
                    return cachedRootRouteId;
                };
                visitNested(m, getRootRouteId);
            }
        }
    }

    for (const permissionId of pendingPermissionIds) {
        if (!out.has(permissionId)) out.set(permissionId, null);
    }

    return out;
}
