import { maybeParseJson } from '../activity/parseJson.js';
import { resolveToolEnvelopeMeta } from '../tools/v2/meta.js';
import { isShellToolNameAlias } from '../tools/v2/aliases.js';
import { SubAgentRunResultV2Schema } from '../tools/v2/schemas.js';
import { formatMcpToolWireNameV1 } from '../mcp/servers/tools/mcpToolIdentityV1.js';
import { readActionFailureCauseV1 } from './actionExecutionResult.js';
import { readActionFailurePresentationV1, type ActionFailurePresentationV1 } from './actionFailurePresentation.js';
import { ACTION_INVOKE_ACTION_ID_V1 } from './invokeActionIdV1.js';
import { PluginContributionIdentityV1Schema, type PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { parseQualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';

const PREFIXES = ['mcp__happier__', 'happier__', 'happier_'] as const;
const ACTION_EXECUTE_WIRE_NAME = formatMcpToolWireNameV1('happier', 'action_execute');

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readShellBridgeCall(value: unknown, includeCustomMcp = false): Readonly<{
    source: string; tool: string; json: boolean; rawToolName: string;
}> | null {
    const parsed = maybeParseJson(value);
    if (!isRecord(parsed)) return null;
    // Only a shell bridge call is first-party: check its marker before decoding the envelope, which
    // every tool call on every transcript grouping pass would otherwise pay for.
    const bridge = parsed.happierToolsShellBridge;
    if (!isRecord(bridge) || bridge.kind !== 'call') return null;
    const meta = resolveToolEnvelopeMeta(parsed);
    if (!meta || !isShellToolNameAlias(meta.rawToolName)
        || typeof bridge.source !== 'string' || !bridge.source
        || (bridge.source !== 'happier' && !includeCustomMcp)
        || typeof bridge.rawCommand !== 'string' || !bridge.rawCommand.trim()
        || typeof bridge.tool !== 'string' || !bridge.tool
        || typeof bridge.json !== 'boolean'
        || !(bridge.sessionId === null || typeof bridge.sessionId === 'string')
        || !(bridge.directory === null || typeof bridge.directory === 'string')
        || !(bridge.argsJson === null || typeof bridge.argsJson === 'string')
        || !Object.hasOwn(bridge, 'args')
        || !(bridge.agentBridge === undefined || typeof bridge.agentBridge === 'boolean')) return null;
    const canonicalName = bridge.source === 'happier' ? bridge.tool
        : formatMcpToolWireNameV1(bridge.source, bridge.tool.replaceAll('/', '__'));
    if (canonicalName !== meta.canonicalToolName) return null;
    return { source: bridge.source, tool: bridge.tool, json: bridge.json, rawToolName: meta.rawToolName };
}

/** Read the recorded Action identity from the tool name or its normalized transport annotation. */
export function readHappierActionToolName(toolName: string, input: unknown): string {
    // ACP can store a generic call as "other" while preserving the MCP name in its title.
    const parsed = maybeParseJson(input);
    if (toolName === 'other' && isRecord(parsed)) {
        const acp = parsed._acp;
        if (isRecord(acp) && acp.kind === 'other' && acp.title === ACTION_EXECUTE_WIRE_NAME
            && resolveToolEnvelopeMeta(parsed)?.protocol === 'acp') return ACTION_EXECUTE_WIRE_NAME;
    }
    const bridge = readShellBridgeCall(parsed);
    return bridge && (toolName === bridge.rawToolName || toolName === bridge.tool) ? `happier__${bridge.tool}` : toolName;
}

/** Normalizers preserve operands at the top level; `_raw` is only a truncated preview. */
export function readHappierActionToolPayload(value: unknown): unknown {
    const parsed = maybeParseJson(value);
    if (!isRecord(parsed) || !resolveToolEnvelopeMeta(parsed)) return parsed;
    const bridge = readShellBridgeCall(parsed);
    return Object.fromEntries(Object.entries(parsed).filter(([key]) => ![
        '_happier', '_happy', '_raw', '_mcp', '_acp', 'locations',
        ...(bridge ? ['happierToolsShellBridge'] : []),
    ].includes(key)));
}

export function createHappierActionToolNameIndex<T extends string>(bindings: readonly Readonly<{ actionId: T; name?: string }>[]): ReadonlyMap<string, T> {
    return new Map(bindings.flatMap(binding => {
        const name = binding.name?.trim();
        return name ? [[name, binding.actionId] as const] : [];
    }));
}

function firstPartyName(name: string): string | null {
    for (const prefix of PREFIXES) if (name.startsWith(prefix)) return name.slice(prefix.length);
    return null;
}

export function readHappierActionId<T extends string>(toolName: string, index: ReadonlyMap<string, T>): T | null {
    const name = toolName.trim();
    const bare = firstPartyName(name);
    return index.get(name) ?? (bare ? index.get(bare) ?? null : null);
}

function readHappierActionExecutePayload(toolName: string, input: unknown) {
    if (firstPartyName(readHappierActionToolName(toolName, input).trim()) !== 'action_execute') return null;
    const payload = readHappierActionToolPayload(input);
    return isRecord(payload) ? payload : null;
}

export function readHappierActionExecuteActionId<T extends string>(
    toolName: string, input: unknown, isFamilyActionId: (id: string) => id is T,
): T | null {
    const payload = readHappierActionExecutePayload(toolName, input);
    if (typeof payload?.actionId !== 'string') return null;
    const id = payload.actionId.trim();
    return isFamilyActionId(id) ? id : null;
}

/** The contributed Action and its recorded operands, in either first-party action_execute form. */
export function readContributedActionCall(toolName: string, input: unknown): Readonly<{
    action: PluginContributionIdentityV1;
    input: unknown;
}> | null {
    const payload = readHappierActionExecutePayload(toolName, input);
    if (typeof payload?.actionId !== 'string') return null;
    const actionId = payload.actionId.trim();
    if (actionId === ACTION_INVOKE_ACTION_ID_V1) {
        const invoked = readHappierActionToolPayload(payload.input);
        if (!isRecord(invoked)) return null;
        const action = PluginContributionIdentityV1Schema.safeParse(invoked.action);
        return action.success ? { action: action.data, input: readHappierActionToolPayload(invoked.input) } : null;
    }
    const action = parseQualifiedPluginActionId(actionId);
    return action ? { action, input: readHappierActionToolPayload(payload.input) } : null;
}

/** Only documented executor and MCP text/structured envelopes are candidates. */
export function readHappierActionToolResultCandidates(result: unknown, input?: unknown, options?: Readonly<{
    includeCustomMcpShellResults?: true;
    mcpText?: 'primary' | 'combined';
}>): readonly unknown[] {
    const normalized = maybeParseJson(result);
    const parsed = readHappierActionToolPayload(normalized);
    const candidates: unknown[] = [parsed];
    let wrapped: unknown;
    if (isRecord(parsed) && Object.keys(parsed).length === 1 && Object.hasOwn(parsed, 'value')
        && isRecord(normalized) && resolveToolEnvelopeMeta(normalized)) {
        wrapped = maybeParseJson(parsed.value);
        candidates.push(wrapped);
    }
    if (isRecord(parsed) && parsed.structuredContent !== undefined) candidates.push(parsed.structuredContent);
    // Claude ACP stores a single-text MCP result as the text itself (`content: "<json>"`).
    if (isRecord(parsed) && typeof parsed.content === 'string') candidates.push(maybeParseJson(parsed.content));
    // OpenCode keeps a finished MCP result's text as its tool state's `output`, beside that state's `metadata`.
    if (isRecord(parsed) && typeof parsed.output === 'string' && Object.hasOwn(parsed, 'metadata')) candidates.push(maybeParseJson(parsed.output));
    // OpenCode keeps a failed MCP result's text as its own error's message.
    if (isRecord(parsed) && isRecord(parsed.error)) candidates.push(maybeParseJson(parsed.error.message));
    // Native Claude transcript rows can store the MCP blocks as the envelope's value.
    const blocks = Array.isArray(wrapped) ? wrapped
        : Array.isArray(parsed) ? parsed : isRecord(parsed) && Array.isArray(parsed.content) ? parsed.content : null;
    if (blocks?.length) {
        const texts: string[] = [];
        for (const block of blocks) {
            if (!options?.mcpText && isRecord(block) && block.type === 'image') continue;
            if (!isRecord(block) || block.type !== 'text' || typeof block.text !== 'string') return candidates;
            texts.push(block.text);
        }
        if (texts.length === 0) return candidates;
        candidates.push(maybeParseJson(options?.mcpText === 'primary' ? texts[0] : texts.join('')));
        // Candidate searches can also inspect each Action payload and notice individually.
        if (!options?.mcpText && texts.length > 1) for (const text of texts) candidates.push(maybeParseJson(text));
    }
    const bridge = readShellBridgeCall(input, options?.includeCustomMcpShellResults);
    if (bridge?.json) {
        if (isRecord(parsed) && typeof parsed.stdout === 'string') candidates.push(maybeParseJson(parsed.stdout));
        for (const candidate of [...candidates]) {
            if (!isRecord(candidate) || candidate.v !== 1 || candidate.kind !== 'tools_call') continue;
            if (bridge.source === 'happier' && candidate.ok === false && isRecord(candidate.error)
                && typeof candidate.error.code === 'string' && typeof candidate.error.message === 'string') {
                candidates.push({ ok: false, errorCode: candidate.error.code, error: candidate.error.message,
                    ...(candidate.error.details === undefined ? {} : { details: candidate.error.details }) });
                continue;
            }
            if (candidate.ok !== true || !isRecord(candidate.data)) continue;
            const data = candidate.data;
            if (data.source === bridge.source && data.tool === bridge.tool && data.isError === false && Object.hasOwn(data, 'output')) {
                candidates.push(bridge.source === 'happier' ? data.output : { ok: true, result: data.output });
            }
        }
    }
    return candidates;
}

export type HappierActionToolFailure = Readonly<{
    outcome?: ActionFailurePresentationV1['outcome'];
    messageTrust?: ActionFailurePresentationV1['messageTrust'];
    /** The typed failure code: the Action's `errorCode`, or a spawn error's launch code. */
    code: string;
    featureId?: string;
    /** The feature decision behind an `action_disabled` refusal, as the host sent it. */
    featureDecision?: unknown;
    /** The typed cause or reason the failure's `details` name, when it names one. */
    cause: string | null;
    /** The executor's own words for it (`error`, or the run's `error.message`), when it gave any. */
    message: string | null;
}>;

/** Why a Session didn't start: the launch error's own code, unless it only repeats the refusal's code. */
function readLaunchCause(refusal: Readonly<Record<string, unknown>>, code: string): string | null {
    const launch = isRecord(refusal.launchError) && typeof refusal.launchError.code === 'string' ? refusal.launchError.code.trim() : '';
    return launch && launch.toLowerCase() !== code.toLowerCase() ? launch : null;
}

function readFailureCause(details: unknown, code: string): string | null {
    if (!isRecord(details)) return null;
    for (const key of ['cause', 'reason'] as const) {
        const value = details[key];
        if (typeof value === 'string' && value.trim()) return value.trim();
    }
    return readLaunchCause(details, code);
}

/**
 * The typed Action failure a first-party Happier tool call returned: the executor's
 * `{ errorCode, error, details? }` outcome, a Session spawn's `{ type: 'error', code }`,
 * or the host SubAgentRun marker's schema-validated terminal error.
 * Other MCP servers' results are never read, whatever keys they carry.
 */
/** Words a person can read; an error that only repeats a code (`self_stop_forbidden`, `unsupported_action:x`) is not one. */
function readFailureMessage(value: unknown): string | null {
    const text = typeof value === 'string' ? value.trim() : '';
    return text && !/^[\w.:/-]+$/.test(text) ? text : null;
}

export function readHappierActionToolFailure(toolName: string, input: unknown, result: unknown): HappierActionToolFailure | null {
    // SubAgentRun is the host's own transcript marker, not an arbitrary MCP result.
    if (toolName === 'SubAgentRun') {
        const parsed = SubAgentRunResultV2Schema.safeParse(readHappierActionToolPayload(result));
        return parsed.success && (parsed.data.status === 'failed' || parsed.data.status === 'timeout') && parsed.data.error
            ? { code: parsed.data.error.code, cause: null, message: readFailureMessage(parsed.data.error.message) } : null;
    }
    // Persisted tool calls are read at a boundary: a record without a name is not a first-party call.
    if (typeof toolName !== 'string' || firstPartyName(readHappierActionToolName(toolName, input).trim()) === null) return null;
    for (const candidate of readHappierActionToolResultCandidates(result, input)) {
        if (!isRecord(candidate) || candidate.ok === true) continue;
        if (typeof candidate.errorCode === 'string' && candidate.errorCode.trim() && typeof candidate.error === 'string') {
            const presentation = readActionFailurePresentationV1(candidate.errorCode.trim(), candidate.details);
            if (presentation) return { code: candidate.errorCode.trim(), cause: null,
                outcome: presentation.outcome, message: presentation.message, messageTrust: presentation.messageTrust };
            const failureCause = readActionFailureCauseV1(candidate.failureCause);
            const details = candidate.details;
            const featureId = candidate.errorCode === 'feature_disabled' && isRecord(details) && typeof details.featureId === 'string'
                ? details.featureId : undefined;
            const featureDecision = candidate.errorCode === 'action_disabled' && isRecord(details) ? details.featureDecision : undefined;
            return { code: candidate.errorCode.trim(), ...(featureId === undefined ? {} : { featureId }),
                ...(featureDecision === undefined ? {} : { featureDecision }),
                cause: readFailureCause(candidate.details, candidate.errorCode.trim()) ?? ('kind' in failureCause ? null : failureCause.errorCode),
                message: readFailureMessage(candidate.error) };
        }
        if (candidate.type === 'error' && typeof candidate.code === 'string' && candidate.code.trim()) {
            const code = candidate.code.trim();
            return { code: readLaunchCause(candidate, code) ?? code, cause: null, message: null };
        }
    }
    return null;
}
