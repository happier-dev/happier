import {
    AGENT_BACKENDS_LIST_ACTION_ID_V1,
    AGENT_MODELS_LIST_ACTION_ID_V1,
    MACHINE_LIST_ACTION_ID_V1,
    PATHS_LIST_RECENT_ACTION_ID_V1,
    SERVERS_LIST_ACTION_ID_V1,
    SESSION_LIST_ACTION_ID_V1,
    SESSION_OPEN_ACTION_ID_V1,
    SESSION_SPAWN_NEW_ACTION_ID_V1,
    SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1,
    SESSION_TARGET_TRACKED_SET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { SessionRecapActionResultV1Schema } from '@happier-dev/protocol/sessions/awareness/action';
import { VOICE_WATCH_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/voiceConversationActionIdsV1';
import { INBOX_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/appShellActionIdsV1';
import { resolveOpenRequestOutcome, resolveSpokenActionOutcome, type SpokenActionOutcome } from './spokenActionOutcome';
import { redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';
import { readBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { resolveVoiceActionExecution, resolveVoiceExecutionSpec, VOICE_ACTION_EXECUTE_TOOL_NAME } from '@/voice/tools/voiceActionExecution';

function asObject(value: unknown): Record<string, unknown> | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as Record<string, unknown>;
}

function normalizeText(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function maybeRedact(text: string, shareFilePaths: boolean): string {
    return shareFilePaths ? text : redactVoicePathLikeString(text);
}

function humanizeIdentifier(value: string | null): string | null {
    const normalized = normalizeText(value);
    if (!normalized) return null;
    const collapsed = normalized.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!collapsed) return null;
    return collapsed.charAt(0).toUpperCase() + collapsed.slice(1);
}

function resolveAgentModelsSummaryLabel(input: Record<string, unknown> | null, result: Record<string, unknown> | null): string | null {
    const backendTargetKey = normalizeText(input?.backendTargetKey);
    if (backendTargetKey) {
        try {
            const target = readBackendTargetRefV2(backendTargetKey);
            if (target.sourceKind === 'configured') {
                return humanizeIdentifier(target.configuredBackendId ?? target.backendId);
            }
            return humanizeIdentifier(target.backendId);
        } catch {
            // Fall back to legacy agent-id labeling when the input is malformed.
        }
    }

    return humanizeIdentifier(normalizeText(input?.agentId) ?? normalizeText(result?.agentId));
}

function collectLabels(
    collection: unknown,
    shareFilePaths: boolean,
    fallbackKeys: readonly string[] = ['label', 'title', 'name', 'text'],
): string[] {
    if (!Array.isArray(collection)) return [];
    const labels: string[] = [];
    const seen = new Set<string>();

    for (const rawItem of collection) {
        const item = asObject(rawItem);
        if (!item) continue;
        let label: string | null = null;
        for (const key of fallbackKeys) {
            label = normalizeText(item[key]);
            if (label) break;
        }
        if (!label) continue;
        const safeLabel = maybeRedact(label, shareFilePaths);
        if (seen.has(safeLabel)) continue;
        seen.add(safeLabel);
        labels.push(safeLabel);
    }

    return labels;
}

function collectSessionLabels(collection: unknown, shareFilePaths: boolean): string[] {
    if (!Array.isArray(collection)) return [];

    const records = collection
        .map((rawItem) => asObject(rawItem))
        .filter(Boolean) as Array<Record<string, unknown>>;

    const titleCounts = new Map<string, number>();
    for (const record of records) {
        const title = normalizeText(record.title) ?? normalizeText(record.label) ?? normalizeText(record.name);
        if (!title) continue;
        titleCounts.set(title, (titleCounts.get(title) ?? 0) + 1);
    }

    const labels: string[] = [];
    const seen = new Set<string>();
    for (const record of records) {
        const title = normalizeText(record.title) ?? normalizeText(record.label) ?? normalizeText(record.name);
        if (!title) continue;

        const safeTitle = maybeRedact(title, shareFilePaths);
        const safeServerName = normalizeText(record.serverName)
            ? maybeRedact(normalizeText(record.serverName)!, shareFilePaths)
            : null;
        const safeLocationLabel = normalizeText(record.locationLabel)
            ? maybeRedact(normalizeText(record.locationLabel)!, shareFilePaths)
            : null;

        let label = safeTitle;
        if ((titleCounts.get(title) ?? 0) > 1) {
            if (safeServerName && safeLocationLabel) {
                label = `${safeTitle} on ${safeServerName} in ${safeLocationLabel}`;
            } else if (safeServerName) {
                label = `${safeTitle} on ${safeServerName}`;
            } else if (safeLocationLabel) {
                label = `${safeTitle} in ${safeLocationLabel}`;
            }
        }

        if (seen.has(label)) continue;
        seen.add(label);
        labels.push(label);
    }

    return labels;
}

function summarizeLabelList(
    prefix: string,
    labels: readonly string[],
    options?: Readonly<{ hasMore?: boolean }>,
): string | null {
    if (labels.length === 0) return null;
    const shown = labels.slice(0, 3);
    const remainder = labels.length - shown.length;
    if (remainder > 0) {
        return `${prefix}: ${shown.join(', ')}${shown.length > 0 ? ',' : ''} and ${remainder} more.`;
    }
    if (options?.hasMore === true) {
        return `${prefix}: ${shown.join(', ')}. There are more sessions available if you keep going.`;
    }
    return `${prefix}: ${shown.join(', ')}.`;
}

/** Every row counts: two computers can share a name. */
function summarizeComputers(items: unknown, shareFilePaths: boolean): string | null {
    if (!Array.isArray(items)) return null;
    const count = `${items.length} ${items.length === 1 ? 'computer' : 'computers'}`;
    if (items.length === 0) return `${count}.`;
    const connected = items.filter(item => asObject(item)?.presence === 'online').length;
    return summarizeLabelList(`${count}, ${connected} connected`, items.map(item => {
        const presence = asObject(item)?.presence;
        return `${collectLabels([item], shareFilePaths)[0] ?? 'unnamed'} (${presence === 'online' ? 'connected'
            : presence === 'offline' ? 'not connected' : 'connection unknown'})`;
    }));
}

function summarizeSessionReference(session: unknown, shareFilePaths: boolean): string | null {
    const record = asObject(session);
    if (!record) return null;
    const title = normalizeText(record.title) ?? normalizeText(record.label) ?? normalizeText(record.name);
    const serverName = normalizeText(record.serverName);
    const locationLabel = normalizeText(record.locationLabel);
    if (!title) return null;
    const safeTitle = maybeRedact(title, shareFilePaths);
    const safeServerName = serverName ? maybeRedact(serverName, shareFilePaths) : null;
    const safeLocationLabel = locationLabel ? maybeRedact(locationLabel, shareFilePaths) : null;
    if (safeServerName && safeLocationLabel) {
        return `${safeTitle} on ${safeServerName} in ${safeLocationLabel}`;
    }
    if (safeServerName) {
        return `${safeTitle} on ${safeServerName}`;
    }
    if (safeLocationLabel) {
        return `${safeTitle} in ${safeLocationLabel}`;
    }
    return safeTitle;
}

type VoiceToolResultSummaryParams = Readonly<{
    toolName: string;
    toolInput: unknown;
    toolResult: unknown;
    shareFilePaths: boolean;
    /** Session titles and explicit summaries may cross the provider boundary only with consent. */
    shareSessionSummary: boolean;
    /** Local speech presents settled effects; discovery remains provider context. */
    outcomeOnly?: boolean;
}>;

export function resolveVoiceToolResultHumanSummary(params: VoiceToolResultSummaryParams & { outcomeOnly: true }): SpokenActionOutcome | null;
export function resolveVoiceToolResultHumanSummary(params: VoiceToolResultSummaryParams & { outcomeOnly?: false }): string | null;
export function resolveVoiceToolResultHumanSummary(params: VoiceToolResultSummaryParams): SpokenActionOutcome | null {
    const envelope = asObject(params.toolResult);
    if (!envelope) return null;
    const execution = params.toolName === VOICE_ACTION_EXECUTE_TOOL_NAME
        ? resolveVoiceActionExecution(params.toolInput) : null;
    const actionId = execution?.spec.id ?? resolveVoiceExecutionSpec(params.toolName)?.id;
    if (!params.outcomeOnly && actionId === VOICE_WATCH_START_ACTION_ID_V1 && envelope.ok === false) {
        if (envelope.errorCode === 'execution_run_not_found') {
            return 'No Watch was started. The name may refer to a Session. Use listSessions and, if it matches, start a Session Watch with the listed Session id.';
        }
        if (envelope.errorCode === 'session_not_found') {
            return 'No Watch was started. Use listSessions to find the requested Session, then pass its listed Session id.';
        }
    }
    const result = execution ? asObject(envelope.result) ?? envelope : envelope;
    // Keep the runtime boundary fail-closed for untyped, legacy, or malformed callers too.
    const shareFilePaths = params.shareFilePaths === true;
    const shareSessionSummary = params.shareSessionSummary === true;
    const outcome = resolveSpokenActionOutcome({ t: params.toolName, args: params.toolInput, result: params.toolResult },
        { voiceShareSessionSummary: shareSessionSummary, voiceShareFilePaths: shareFilePaths });
    if (outcome) return typeof outcome === 'string' ? maybeRedact(outcome, shareFilePaths)
        : params.outcomeOnly ? outcome : null;
    // The Local carrier reads Browser reviews from the same presenter as the handback readout.
    const openRequest = resolveOpenRequestOutcome(params.toolResult, params.outcomeOnly === true);
    if (openRequest) return openRequest;

    if (params.outcomeOnly && actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 && actionId !== SESSION_OPEN_ACTION_ID_V1
        && actionId !== SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1 && actionId !== SESSION_TARGET_TRACKED_SET_ACTION_ID_V1) return null;

    // An explicit `result.summary` (or `error.message`) is summary text, so it must honor the
    // `shareSessionSummary` toggle, not only `shareFilePaths` (X-L1). When summary sharing is
    // disabled the explicit summary is suppressed entirely rather than spoken back to the provider.
    const explicitSummary = normalizeText(result.summary)
        ?? normalizeText(asObject(result.error)?.message);
    if (explicitSummary && !params.outcomeOnly) {
        if (!shareSessionSummary) return null;
        return maybeRedact(explicitSummary, shareFilePaths);
    }

    if (shareSessionSummary && result.view === 'recap') {
        const recap = SessionRecapActionResultV1Schema.safeParse(result);
        if (recap.success && (recap.data.status === 'empty' || recap.data.recap?.source === 'worker_update')) {
            return 'This recap covers recent transcript messages only. Older messages are outside its scope.';
        }
    }

    switch (actionId) {
        case SESSION_LIST_ACTION_ID_V1: {
            if (!shareSessionSummary) return null;
            return summarizeLabelList(
                'Available sessions',
                collectSessionLabels(result.sessions, shareFilePaths),
                { hasMore: normalizeText(result.nextCursor) !== null },
            );
        }
        case INBOX_GET_ACTION_ID_V1:
            // An empty list of these says nothing about failed Sessions, requests or notices.
            return result.status === 'automation_attention' ? 'These are Automation runs only, not the Inbox.' : null;
        case SESSION_OPEN_ACTION_ID_V1: {
            if (!shareSessionSummary) return null;
            const sessionSummary = summarizeSessionReference(result.session, shareFilePaths);
            return sessionSummary ? `Opened ${sessionSummary}.` : null;
        }
        case PATHS_LIST_RECENT_ACTION_ID_V1: {
            return summarizeLabelList('Recent paths', collectLabels(result.items, shareFilePaths));
        }
        case MACHINE_LIST_ACTION_ID_V1: {
            return summarizeComputers(result.items, shareFilePaths);
        }
        case SERVERS_LIST_ACTION_ID_V1: {
            return summarizeLabelList('Available servers', collectLabels(result.items, shareFilePaths));
        }
        case AGENT_BACKENDS_LIST_ACTION_ID_V1: {
            return summarizeLabelList('Available backends', collectLabels(result.items, shareFilePaths));
        }
        case AGENT_MODELS_LIST_ACTION_ID_V1: {
            const labels = collectLabels(result.items, shareFilePaths);
            const input = asObject(execution?.input ?? params.toolInput);
            const agentLabel = resolveAgentModelsSummaryLabel(input, result);
            const prefix = agentLabel ? `Available ${agentLabel} models` : 'Available models';
            return summarizeLabelList(prefix, labels);
        }
        case SESSION_TARGET_PRIMARY_SET_ACTION_ID_V1: {
            if (!shareSessionSummary) return null;
            const sessionSummary = summarizeSessionReference(result.session, shareFilePaths);
            return sessionSummary ? `Using ${sessionSummary}.` : null;
        }
        case SESSION_TARGET_TRACKED_SET_ACTION_ID_V1: {
            if (!shareSessionSummary) return null;
            return summarizeLabelList('Tracking sessions', collectSessionLabels(result.sessions, shareFilePaths));
        }
        case SESSION_SPAWN_NEW_ACTION_ID_V1: {
            if (shareSessionSummary) {
                const sessionSummary = summarizeSessionReference(result.session, shareFilePaths);
                if (sessionSummary) {
                    return `Created ${sessionSummary}.`;
                }
            }
            const targetLabels = collectLabels(result.target ? [result.target] : [], shareFilePaths);
            return summarizeLabelList('Created a session in', targetLabels);
        }
        default:
            return null;
    }
}
