import { utf8ByteLength } from '@happier-dev/protocol/bugs/reports/utf8';
import type { ToolCall } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';
import type { PendingPermissionRequest } from '@/utils/sessions/sessionUtils';

import { resolveToolHeaderTextPresentation } from '@/components/tools/shell/presentation/resolveToolHeaderTextPresentation';
import { ResolvedMcpToolIdentityV1Schema } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import type { McpToolDecisionV1 } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';
import type { McpServerToolPolicyV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { supportsSessionPermissionPersistence } from '@/sync/ops/sessionPermissionAnswers';
import { pendingRequestOccurrenceFacts } from '@happier-dev/session-core/pending';

import { readHappierTextHead } from '@happier-dev/plugin-ui/presentation';
import { MAX_INTERACTION_TRANSIENT_JSON_BYTES_V1 } from '@happier-dev/protocol/plugins/interactions/transientV1Limits';

type PermissionInputPreview = Readonly<{
    head: string;
    tail: string;
    originalBytes: number;
    omittedBytes: number;
    fullInput: string;
}>;

// Keep both edges readable in the inline permission card.
const PREVIEW_EDGE_CHARACTERS = 160;

function buildPermissionInputPreview(input: unknown): PermissionInputPreview | undefined {
    let fullInput: string | undefined;
    try {
        fullInput = JSON.stringify(input);
    } catch {
        return undefined;
    }
    // UTF-8 needs at most three bytes per UTF-16 code unit.
    if (fullInput === undefined || fullInput.length * 3 <= MAX_INTERACTION_TRANSIENT_JSON_BYTES_V1) return undefined;
    const originalBytes = utf8ByteLength(fullInput);
    if (originalBytes <= MAX_INTERACTION_TRANSIENT_JSON_BYTES_V1) return undefined;

    const head = readHappierTextHead(fullInput, PREVIEW_EDGE_CHARACTERS);
    const tailStart = readHappierTextHead(fullInput, fullInput.length - PREVIEW_EDGE_CHARACTERS).length;
    const tail = fullInput.slice(tailStart);
    const omittedBytes = originalBytes - utf8ByteLength(head + tail);
    return { head, tail, originalBytes, omittedBytes, fullInput };
}

export type McpPermissionPromptFacts = Readonly<{
    serverId: string; toolName: string; title: string; serverTitle: string;
    badges: readonly ('destructive' | 'read_only' | 'idempotent' | 'open_world')[];
    serverDefault: NonNullable<McpServerToolPolicyV1['default']> | null;
    decision: McpToolDecisionV1;
    argumentFacts: readonly Readonly<{ key: string; label: string; value: string }>[];
    canAlwaysAllow: boolean;
}>;

export type PermissionPromptModel = Readonly<{
    request: PendingPermissionRequest;
    tool: ToolCall & { permission: NonNullable<ToolCall['permission']> };
    headerText: ReturnType<typeof resolveToolHeaderTextPresentation>;
    inputPreview?: PermissionInputPreview;
    mcp?: McpPermissionPromptFacts;
}>;

export function buildPermissionPromptModel(input: {
    request: PendingPermissionRequest;
    metadata: Metadata | null;
    nowMs: number;
    serverDefault?: McpPermissionPromptFacts['serverDefault'];
}): PermissionPromptModel {
    const createdAt =
        typeof input.request.createdAt === 'number' && Number.isFinite(input.request.createdAt)
            ? input.request.createdAt
            : input.nowMs;

    const parsed = ResolvedMcpToolIdentityV1Schema.safeParse('mcpTool' in input.request ? input.request.mcpTool : undefined);
    const identity = parsed.success && parsed.data.server !== 'happier' ? parsed.data : null;
    const tool: PermissionPromptModel['tool'] = {
        id: `perm:${input.request.id}`,
        name: input.request.tool,
        state: 'running',
        input: input.request.arguments,
        createdAt,
        startedAt: createdAt,
        completedAt: null,
        description: null,
        result: null,
        permission: { id: input.request.id, status: 'pending',
            ...(input.request.kind === 'permission' ? { kind: input.request.kind } : {}),
            ...(input.request.turnId ? { turnId: input.request.turnId } : {}),
            ...pendingRequestOccurrenceFacts(input.request),
            ...(input.request.source ? { source: input.request.source } : {}),
            ...(input.request.permissionSuggestions !== undefined ? { suggestions: input.request.permissionSuggestions } : {}),
            ...(input.request.nativeChoices !== undefined ? { nativeChoices: input.request.nativeChoices } : {}),
            ...(identity ? { mcpTool: identity } : {}) },
    };

    const headerText = resolveToolHeaderTextPresentation({ tool, metadata: input.metadata });

    const inputPreview = buildPermissionInputPreview(input.request.arguments);
    const base = { request: input.request, tool, headerText, ...(inputPreview ? { inputPreview } : {}) };
    if (!identity) return base;
    const annotations = identity.annotations;
    const badges: McpPermissionPromptFacts['badges'][number][] = [];
    if (annotations?.destructiveHint === true) badges.push('destructive');
    if (annotations?.readOnlyHint === true) badges.push('read_only');
    if (annotations?.idempotentHint === true) badges.push('idempotent');
    if (annotations?.openWorldHint === true) badges.push('open_world');
    const args = input.request.arguments;
    const argumentFacts = !inputPreview && args && typeof args === 'object' && !Array.isArray(args) ? Object.entries(args).map(([key, value]) => {
        const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
        let text: string;
        try { text = typeof value === 'string' ? value : JSON.stringify(value) ?? ''; } catch { text = ''; }
        return { key, label: words.charAt(0).toUpperCase() + words.slice(1), value: text };
    }) : [];
    return { ...base, mcp: {
        serverId: identity.item.serverId, toolName: identity.tool, title: identity.toolTitle ?? identity.tool,
        serverTitle: identity.serverTitle, badges, serverDefault: input.serverDefault ?? null,
        decision: identity.decision, argumentFacts, canAlwaysAllow: supportsSessionPermissionPersistence(input.request.source),
    } };
}
