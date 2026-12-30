import type { Message, ToolCall, TranscriptAccountActor } from "@happier-dev/session-core/messages";
import type { Metadata } from '@happier-dev/session-core/state';
import { SessionQuestionHandlerV1Schema, type SessionQuestionHandlerV1 } from '@happier-dev/protocol/sessions/permissions/v1';

import { knownTools } from '@/components/tools/catalog';
import { inferToolNameForRendering } from '@/components/tools/normalization/policy/toolNameInference';
import { formatMCPTitle, formatMCPToolSubtitle } from '@/components/tools/renderers/system/mcpToolTitle';
import { t } from '@/text';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAskUserQuestionAnsweredByLabel } from '@/components/tools/renderers/workflow/askUserQuestionCardState';
import { resolveToolDisplayTitle } from '@happier-dev/session-core/tools';
import { readHappierActionToolName } from '@happier-dev/protocol/actions/happierActionToolResult';
import type { KnownToolDefinition } from '@/components/tools/catalog/_types';
import { resolveToolWorkKind } from './toolWorkKind';
import { resolveToolAutoReviewStatusText } from './resolveToolAutoReviewStatusText';
import { normalizeAskUserQuestionInput, resolveRecordedAskUserQuestionSubtitle } from '@/components/tools/renderers/workflow/askUserQuestionContent';
import type { ToolViewDetailLevel } from '@/components/tools/normalization/policy/resolveToolViewDetailLevel';

export function resolveAskUserQuestionHeaderSubtitle(
    tool: ToolCall,
    subtitle: string | null,
    detail: ToolViewDetailLevel,
    bodyVisible: boolean,
): string | null {
    if (bodyVisible) return null;
    if (tool.state === 'running') {
        return normalizeAskUserQuestionInput(tool.input)?.questions.map(question => question.question).join(' · ') || null;
    }
    return detail === 'title' ? resolveRecordedAskUserQuestionSubtitle(tool) : subtitle;
}

let cachedKnownToolKeys: string[] | null = null;
function readKnownToolKeys(): string[] {
    cachedKnownToolKeys ??= Object.keys(knownTools);
    return cachedKnownToolKeys;
}

export function inferToolHeaderName(tool: ToolCall): ReturnType<typeof inferToolNameForRendering> {
    if (tool.name.startsWith('mcp__')) return { normalizedToolName: tool.name, source: 'original' };
    return inferToolNameForRendering({
        toolName: tool.name,
        toolInput: tool.input,
        toolDescription: tool.description,
        knownToolKeys: readKnownToolKeys(),
    });
}

export type ToolHeaderTextPresentation = Readonly<{
    normalizedToolName: string;
    usedInferenceFallback: boolean;
    title: string;
    subtitle: string | null;
    statusText: string | null;
    /** Separate answer actor; never a replacement for the worker/request cause. */
    answeredBy: SessionQuestionHandlerV1 | null;
    answeredByLabel: string | null;
}>;

function asObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function parseJsonLikeSubtitle(subtitle: string): Record<string, unknown> | null {
    const trimmed = subtitle.trim();
    if (!trimmed) return null;

    const parseAsObject = (value: unknown): Record<string, unknown> | null => {
        if (typeof value !== 'string') return asObject(value);
        const inner = value.trim();
        if (!inner) return null;
        if (inner[0] !== '{' && inner[0] !== '[' && inner[0] !== '"') return null;
        try {
            return parseAsObject(JSON.parse(inner));
        } catch {
            return null;
        }
    };

    return parseAsObject(trimmed);
}

function compactSubAgentRunSubtitle(subtitle: string | null, normalizedToolName: string): string | null {
    if (!subtitle || normalizedToolName !== 'SubAgentRun') return subtitle;
    const parsed = parseJsonLikeSubtitle(subtitle);
    if (!parsed) return subtitle;

    const summary = typeof parsed.summary === 'string' ? parsed.summary.trim() : '';
    if (summary) return summary;

    const errorObj = asObject(parsed.error);
    const errorMessage = typeof errorObj?.message === 'string' ? errorObj.message.trim() : '';
    if (errorMessage) return errorMessage;

    const message = typeof parsed.message === 'string' ? parsed.message.trim() : '';
    if (message) return message;

    return null;
}

function readToolCallPurpose(description: string | null | undefined, title: string): string | null {
    const purpose = typeof description === 'string' ? description.trim() : '';
    if (!/\s/.test(purpose) || purpose === title.trim()) return null;
    return purpose.startsWith('{') || purpose.startsWith('[') ? null : purpose;
}

export function resolveToolHeaderTextPresentation(params: {
    tool: ToolCall;
    metadata: Metadata | null;
    /** Already-authorized display projection, qualified to the exact answering Session. */
    answeringSession?: Readonly<{ sessionId: string; name: string | null }>;
    serverId?: string | null;
    viewerScope?: ServerAccountScope | null;
    /** Existing sanitized, authorized Account actor projection for this exact Home. */
    answeringAccountActor?: TranscriptAccountActor | null;
    /** The call's child transcript messages, for a subtitle that counts them. */
    messages?: readonly Message[];
    /**
     * Lead a work call with the agent's own purpose (`description`, #996). Default on. An approval passes
     * `false`: the person decides on the call itself, never on the agent's account of it.
     */
    purposeLead?: boolean;
}): ToolHeaderTextPresentation {
    const { tool, metadata } = params;
    const actor = tool.permission?.status === 'approved'
        ? SessionQuestionHandlerV1Schema.safeParse(tool.permission.answeredBy) : null;
    const answeredBy = actor?.success ? actor.data : null;
    const answeredByLabel = resolveAskUserQuestionAnsweredByLabel({ ...params, answeredBy });

    const toolName = tool.name === 'other' ? readHappierActionToolName(tool.name, tool.input) : tool.name;
    if (toolName.startsWith('mcp__')) {
        return {
            normalizedToolName: toolName,
            usedInferenceFallback: false,
            title: formatMCPTitle(toolName, tool.permission?.mcpTool, tool.input),
            subtitle: formatMCPToolSubtitle(toolName, tool.input),
            statusText: resolveToolAutoReviewStatusText(tool.input),
            answeredBy,
            answeredByLabel,
        };
    }

    const inferred = inferToolHeaderName(tool);
    const normalizedToolName = inferred.normalizedToolName;
    const usedInferenceFallback = inferred.source !== 'original' && inferred.normalizedToolName !== tool.name;

    const knownTool: KnownToolDefinition | undefined = knownTools[normalizedToolName as keyof typeof knownTools];

    let statusText: string | null = null;
    if (knownTool && typeof knownTool.extractStatus === 'function') {
        const extracted = knownTool.extractStatus({ tool, metadata });
        if (typeof extracted === 'string' && extracted) {
            statusText = extracted;
        }
    }
    if (normalizedToolName === 'AskUserQuestion') statusText = null;
    else statusText ??= resolveToolAutoReviewStatusText(tool.input);

    const knownTitle = knownTool?.title
        ? typeof knownTool.title === 'function' ? knownTool.title({ tool, metadata }) : knownTool.title
        : null;
    const title = resolveToolDisplayTitle({ tool, normalizedToolName, usedInferenceFallback,
        knownTitle, unknownTitle: t('tools.common.unknownToolTitle') });

    let subtitle: string | null = null;
    if (knownTool && typeof knownTool.extractSubtitle === 'function') {
        const extractedSubtitle = knownTool.extractSubtitle({ tool, metadata, messages: params.messages });
        if (typeof extractedSubtitle === 'string' && extractedSubtitle) {
            subtitle = extractedSubtitle;
        }
    }

    if (!subtitle) {
        const raw = typeof tool.description === 'string' ? tool.description.trim() : '';
        if (raw) {
            const rawLower = raw.toLowerCase();
            if (rawLower !== 'execute') {
                const titleTrimmed = typeof title === 'string' ? title.trim() : '';
                if (!titleTrimmed || raw !== titleTrimmed) {
                    subtitle = raw;
                }
            }
        }
    }

    const isExplicitUnknown = normalizedToolName.trim().toLowerCase() === 'unknown';
    if (isExplicitUnknown) {
        if (subtitle) {
            const match = subtitle.trim().match(/^tool:\s*(.+)$/i);
            if (match?.[1]) {
                subtitle = match[1].trim();
            }
        }
    }

    subtitle = compactSubAgentRunSubtitle(subtitle, normalizedToolName);

    // A work call (read, edit, search, run, look up) leads with what the agent said it is for, when it said so in
    // a phrase; what it touched (a path, the command) stays beside it. A bare word is a kind marker, not a purpose.
    const purpose = params.purposeLead === false ? null : readToolCallPurpose(tool.description, title);
    if (purpose && resolveToolWorkKind(normalizedToolName) !== 'other') {
        return {
            normalizedToolName,
            usedInferenceFallback,
            title: purpose,
            subtitle: subtitle === purpose ? null : subtitle,
            statusText,
            answeredBy,
            answeredByLabel,
        };
    }

    return {
        normalizedToolName,
        usedInferenceFallback,
        title,
        subtitle,
        statusText,
        answeredBy,
        answeredByLabel,
    };
}
