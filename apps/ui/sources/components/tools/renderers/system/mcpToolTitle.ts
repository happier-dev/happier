import { maybeParseJson } from '@happier-dev/protocol/activity/parseJson';
import { type ResolvedMcpToolIdentityV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { getActionSpec } from '@happier-dev/protocol/actions';
import { resolveMcpToolTitle } from '@happier-dev/session-core/tools';

import { readHappierActionCallId, readHappierActionCallInput } from '@/components/sessions/transcript/references/happierActionToolResult';
import { presentActionApproval } from '@/components/approvals/actionApprovalPresentation';
import { resolveActionTitle } from '@/text/actionTitles';
import { readContributedActionCallTitle } from './contributedActionCallTitle';

export function formatMCPTitle(toolName: string, mcpTool?: ResolvedMcpToolIdentityV1, input?: unknown): string {
    const contributedTitle = readContributedActionCallTitle(toolName, input);
    if (contributedTitle) return contributedTitle;
    const actionId = readHappierActionCallId(toolName, input);
    return resolveMcpToolTitle(toolName, mcpTool, actionId ? resolveActionTitle(actionId, getActionSpec(actionId)) : null);
}

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function truncate(text: string, maxChars: number): string {
    if (text.length <= maxChars) return text;
    return text.slice(0, Math.max(0, maxChars - 1)) + '…';
}

function stringifyShort(value: unknown): string {
    if (value == null) return '';
    if (typeof value === 'string') return value;
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    try {
        return JSON.stringify(value);
    } catch {
        return String(value);
    }
}

function readDisplaySubtitle(inputObj: UnknownRecord): string | null {
    const display = asRecord(asRecord(inputObj._mcp)?.display);
    return typeof display?.subtitle === 'string' && display.subtitle.trim() ? display.subtitle.trim() : null;
}

/**
 * The row's one line under its title. A Happier Action says what it does through the Action's own
 * presentation (the one confirmation and Inbox read), never as its raw `actionId=… input={…}`; when that
 * only repeats the title, the row has no second line. The recorded `_mcp.display.subtitle` is the CLI
 * normalizer's generic key=value line for every MCP call, so it never speaks for an Action.
 */
export function formatMCPToolSubtitle(toolName: string, input: unknown): string {
    if (readContributedActionCallTitle(toolName, input)) return '';
    const actionId = readHappierActionCallId(toolName, input);
    if (!actionId) return formatMCPSubtitle(input);
    return presentActionApproval({ actionId, actionArgs: readHappierActionCallInput(toolName, input) }).summary ?? '';
}

export function formatMCPSubtitle(input: unknown): string {
    const inputObj = asRecord(maybeParseJson(input)) ?? {};
    const displaySubtitle = readDisplaySubtitle(inputObj);
    if (displaySubtitle) return displaySubtitle;

    const titleCandidate = typeof inputObj.title === 'string' ? inputObj.title : null;
    if (typeof titleCandidate === 'string' && titleCandidate.trim()) return truncate(titleCandidate.trim(), 140);

    const pathCandidate =
        typeof inputObj.path === 'string'
            ? inputObj.path
            : typeof inputObj.file_path === 'string'
                ? inputObj.file_path
                : typeof inputObj.filePath === 'string'
                    ? inputObj.filePath
                    : null;
    if (typeof pathCandidate === 'string' && pathCandidate.trim()) return truncate(pathCandidate.trim(), 140);

    const urlCandidate = typeof inputObj.url === 'string' ? inputObj.url : null;
    if (typeof urlCandidate === 'string' && urlCandidate.trim()) return truncate(urlCandidate.trim(), 140);

    const queryCandidate = typeof inputObj.query === 'string' ? inputObj.query : null;
    if (typeof queryCandidate === 'string' && queryCandidate.trim()) return truncate(queryCandidate.trim(), 140);

    const keys = Object.keys(inputObj).filter((k) => !k.startsWith('_')).slice(0, 3);
    if (keys.length === 0) return '';
    const parts = keys.map((k) => `${k}=${truncate(stringifyShort(inputObj[k]), 60)}`);
    return truncate(parts.join(' '), 140);
}
