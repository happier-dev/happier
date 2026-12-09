import { withUnrepresentedRaw } from './rawRetention';
import { projectHappierToolInputForObservation } from '../happierTools/resultObservation';
import type { ToolHappierMetaV3, ToolNormalizationSourceV3 } from '@happier-dev/protocol';
import { isChangeTitleToolNameAlias, isShellToolNameAlias, resolveCanonicalToolNameAliasV2 } from '@happier-dev/protocol/tools/v2/aliases';
import { normalizeBashInput, normalizeBashResult } from './families/execute';
import { normalizeReadInput, normalizeReadResult } from './families/read';
import { normalizeEditInput, normalizeEditResult } from './families/edit';
import { normalizeMultiEditInput } from './families/multiEdit';
import { normalizeDeleteInput, normalizeDeleteResult } from './families/delete';
import { normalizeDiffInput } from './families/diff';
import { normalizePatchInput, normalizePatchResult } from './families/patch';
import { normalizeReasoningInput, normalizeReasoningResult } from './families/reasoning';
import {
    normalizeCodeSearchInput,
    normalizeCodeSearchResult,
    normalizeGlobInput,
    normalizeGlobResult,
    normalizeGrepInput,
    normalizeGrepResult,
    normalizeLsInput,
    normalizeLsResult,
} from './families/search';
import { normalizeWriteInput, normalizeWriteResult } from './families/write';
import { normalizeTodoReadInput, normalizeTodoResult, normalizeTodoWriteInput } from './families/todo';
import { normalizeWebFetchInput, normalizeWebFetchResult, normalizeWebSearchInput, normalizeWebSearchResult } from './families/web';
import { normalizeTaskInput, normalizeTaskResult } from './families/task';
import { normalizeChangeTitleResult } from './families/changeTitle';
import { normalizeMcpInput, normalizeMcpResult } from './families/mcp';
import {
    extractCanonicalInputFromHappierToolsShellBridge,
    resolveCanonicalToolNameFromHappierToolsShellBridge,
} from './happierToolsShellBridgeCanonicalization';

type UnknownRecord = Record<string, unknown>;

const EMPTY_RECORD: Readonly<UnknownRecord> = Object.freeze({});
const TITLE_WEB_FETCH_RE = /^web(?:[\s_-]*fetch)\b/;
const TITLE_WEB_SEARCH_RE = /^web(?:[\s_-]*search)\b/;
const TITLE_READ_RE = /^read(?:[\s_-]*file)?\b/;
const TITLE_WRITE_RE = /^write(?:[\s_-]*file)?\b/;
const TITLE_EDIT_RE = /^edit(?:[\s_-]*file)?\b/;
const TITLE_DELETE_RE = /^delete(?:[\s_-]*file)?\b/;
const GLOB_META_RE = /[*?[\]{}]/;

function asRecord(value: unknown): UnknownRecord | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as UnknownRecord;
}

function inferToolNameFromTitle(record: UnknownRecord): string | null {
    const titleCandidate =
        typeof (record as any).title === 'string'
            ? String((record as any).title)
            : typeof (record as any)?.toolCall?.title === 'string'
                ? String((record as any).toolCall.title)
                : null;
    const descriptionCandidate =
        typeof (record as any).description === 'string'
            ? String((record as any).description)
            : typeof (record as any)?._acp?.title === 'string'
                ? String((record as any)._acp.title)
                : null;

    for (let i = 0; i < 2; i += 1) {
        const candidate = i === 0 ? titleCandidate : descriptionCandidate;
        if (typeof candidate !== 'string') continue;
        const t = candidate.trim().toLowerCase();
        if (!t) continue;
        if (TITLE_WEB_FETCH_RE.test(t) || t === 'webfetch') return 'WebFetch';
        if (TITLE_WEB_SEARCH_RE.test(t) || t === 'websearch') return 'WebSearch';
        if (TITLE_READ_RE.test(t) || t === 'readfile') return 'Read';
        if (TITLE_WRITE_RE.test(t) || t === 'writefile') return 'Write';
        if (TITLE_EDIT_RE.test(t) || t === 'editfile') return 'Edit';
        if (TITLE_DELETE_RE.test(t) || t === 'deletefile') return 'Delete';
    }
    return null;
}

function mergeHappierMeta(input: unknown, meta: ToolHappierMetaV3): UnknownRecord {
    const record = asRecord(input) ?? EMPTY_RECORD;
    const currentHappier = asRecord(record._happier);
    const legacyHappy = asRecord((record as any)._happy);
    return {
        ...record,
        _happier: currentHappier || legacyHappy
            ? { ...(legacyHappy ?? EMPTY_RECORD), ...(currentHappier ?? EMPTY_RECORD), ...meta }
            : { ...meta },
    };
}

function withCommonErrorMessage(normalized: UnknownRecord): UnknownRecord {
    const existing = typeof (normalized as any).errorMessage === 'string' ? String((normalized as any).errorMessage) : null;
    if (existing && existing.trim().length > 0) return normalized;

    let chosen: string | null = null;
    const errVal = (normalized as any).error;
    const stderrVal = (normalized as any).stderr;
    const msgVal = (normalized as any).message;
    const textVal = (normalized as any).text;
    if (typeof errVal === 'string' && errVal.trim().length > 0) chosen = errVal.trim();
    else if (typeof stderrVal === 'string' && stderrVal.trim().length > 0) chosen = stderrVal.trim();
    else if (typeof msgVal === 'string' && msgVal.trim().length > 0) chosen = msgVal.trim();
    else if (typeof textVal === 'string' && textVal.trim().length > 0) chosen = textVal.trim();

    if (!chosen) return normalized;

    const isError =
        (normalized as any).isError === true ||
        (normalized as any).ok === false ||
        (normalized as any).success === false ||
        (normalized as any).applied === false ||
        (typeof (normalized as any).exit_code === 'number' && Number.isFinite((normalized as any).exit_code) && (normalized as any).exit_code !== 0) ||
        (typeof (normalized as any).exitCode === 'number' && Number.isFinite((normalized as any).exitCode) && (normalized as any).exitCode !== 0);

    // Only promote message/text as an errorMessage when the result indicates failure.
    if (!isError && (chosen === msgVal || chosen === textVal)) return normalized;

    return { ...normalized, errorMessage: chosen };
}

export function canonicalizeToolNameV2(opts: {
    protocol: ToolNormalizationSourceV3['protocol'];
    toolName: string;
    toolInput?: unknown;
    callId?: string;
}): string {
    const name = opts.toolName;
    const lower = name.toLowerCase();
    const shellBridgeCanonical = isShellToolNameAlias(name)
        ? resolveCanonicalToolNameFromHappierToolsShellBridge(opts.toolInput) : null;
    if (shellBridgeCanonical) return shellBridgeCanonical;
    const record = asRecord(opts.toolInput) ?? EMPTY_RECORD;

    // Some providers (notably Codex ACP) may emit tool events with toolName="unknown" but with enough
    // shape to infer the canonical tool. Prefer conservative inference to avoid silently dropping
    // important tool types from fixtures and UI rendering.
    if (lower === 'unknown') {
        const inferredFromTitle = inferToolNameFromTitle(record);
        if (inferredFromTitle) return inferredFromTitle;
        const hasLocationHint =
            typeof (record as any).path === 'string' ||
            typeof (record as any).file === 'string' ||
            (Array.isArray((record as any).locations) && (record as any).locations.length > 0);
        const hasQueryLike =
            (typeof (record as any).query === 'string' && String((record as any).query).trim().length > 0) ||
            (typeof (record as any).pattern === 'string' && String((record as any).pattern).trim().length > 0) ||
            (hasLocationHint &&
                typeof (record as any).text === 'string' &&
                String((record as any).text).trim().length > 0);
        if (hasQueryLike) return 'CodeSearch';
    }

    const alias = resolveCanonicalToolNameAliasV2(name, record);
    if (alias) return alias;
    if (lower === 'write_file') return 'Write';

    // Shell / terminal.
    if (isShellToolNameAlias(name)) return 'Bash';

    // Files.
    if (lower === 'read') {
        const inferredFromTitle = inferToolNameFromTitle(record);
        if (inferredFromTitle && inferredFromTitle !== 'Read') return inferredFromTitle;
        return 'Read';
    }
    if (lower === 'delete' || lower === 'remove') {
        const inferredFromTitle = inferToolNameFromTitle(record);
        if (inferredFromTitle === 'Read' || inferredFromTitle === 'Write' || inferredFromTitle === 'Edit') return inferredFromTitle;
        const changes = asRecord((record as any).changes);
        if (changes && Object.keys(changes).length > 0) return 'Patch';
        return 'Delete';
    }
    if (lower === 'write') {
        const inferredFromTitle = inferToolNameFromTitle(record);
        if (inferredFromTitle === 'Read' || inferredFromTitle === 'Edit' || inferredFromTitle === 'Delete') return inferredFromTitle;
        const callId = opts.callId ?? '';
        const hasTodos = Array.isArray((record as any).todos) && (record as any).todos.length > 0;
        if (callId.startsWith('write_todos') || hasTodos) return 'TodoWrite';
        return 'Write';
    }
    if (lower === 'edit') {
        const inferredFromTitle = inferToolNameFromTitle(record);
        if (inferredFromTitle === 'Read' || inferredFromTitle === 'Delete') return inferredFromTitle;
        if (inferredFromTitle === 'Write') {
            const callId = opts.callId ?? '';
            const hasTodos = Array.isArray((record as any).todos) && (record as any).todos.length > 0;
            if (callId.startsWith('write_todos') || hasTodos) return 'TodoWrite';
            return 'Write';
        }
        const hasEdits = Array.isArray((record as any).edits) && (record as any).edits.length > 0;
        const hasOldNew =
            typeof (record as any).old_string === 'string' ||
            typeof (record as any).new_string === 'string' ||
            typeof (record as any).oldText === 'string' ||
            typeof (record as any).newText === 'string';
        const hasFullFileContent =
            typeof (record as any).file_content === 'string'
                ? (record as any).file_content.trim().length > 0
                : typeof (record as any).content === 'string'
                    ? (record as any).content.trim().length > 0
                    : typeof (record as any).text === 'string'
                        ? (record as any).text.trim().length > 0
                        // agy write_to_file sends the file text as Content.
                        : typeof (record as any).Content === 'string'
                            ? (record as any).Content.trim().length > 0
                            : false;
        const changes = asRecord((record as any).changes);
        if (changes && Object.keys(changes).length > 0) return 'Patch';
        if (hasEdits) return 'MultiEdit';
        // Some ACP providers use "Edit" to write a full file's content.
        if (hasFullFileContent && !hasOldNew) return 'Write';
        return 'Edit';
    }

    // Search / listing.
    if (lower === 'find') {
        const hasFilesystemHints =
            typeof (record as any).pattern === 'string' ||
            typeof (record as any).glob === 'string' ||
            typeof (record as any).path === 'string' ||
            typeof (record as any).directory === 'string' ||
            typeof (record as any).root === 'string' ||
            typeof (record as any).cwd === 'string';

        const queryCandidate =
            typeof (record as any).query === 'string'
                ? (record as any).query
                : typeof (record as any).q === 'string'
                    ? (record as any).q
                    : typeof (record as any).text === 'string'
                        ? (record as any).text
                        : null;
        const hasQuery = typeof queryCandidate === 'string' && queryCandidate.trim().length > 0;

        if (hasQuery && !hasFilesystemHints) {
            const queryText = String(queryCandidate).trim();
            const looksGlobLike = GLOB_META_RE.test(queryText) || queryText.includes('**');
            if (looksGlobLike) return 'Glob';
            return 'CodeSearch';
        }
        return 'Glob';
    }
    if (lower === 'search') {
        if (inferToolNameFromTitle(record) === 'WebSearch') return 'WebSearch';
        return 'CodeSearch';
    }

    // Web.
    if (lower === 'fetch') {
        const urlCandidate =
            typeof (record as any).url === 'string'
                ? (record as any).url
                : typeof (record as any).href === 'string'
                    ? (record as any).href
                    : typeof (record as any).uri === 'string'
                        ? (record as any).uri
                        : typeof (record as any).link === 'string'
                            ? (record as any).link
                            : null;
        if (typeof urlCandidate === 'string' && urlCandidate.trim().length > 0) return 'WebFetch';

        const queryCandidate =
            typeof (record as any).query === 'string'
                ? (record as any).query
                : typeof (record as any).q === 'string'
                    ? (record as any).q
                    : typeof (record as any).text === 'string'
                        ? (record as any).text
                        : typeof (record as any).pattern === 'string'
                            ? (record as any).pattern
                            : typeof (record as any).information_request === 'string'
                                ? (record as any).information_request
                                : typeof (record as any).informationRequest === 'string'
                                    ? (record as any).informationRequest
                                    : null;
        if (typeof queryCandidate === 'string' && queryCandidate.trim().length > 0) return 'WebSearch';
    }

    // Background-task control tools. These act on a detached process (a `Bash` run_in_background
    // command or a backgrounded agent), never on a subagent roster entry, so they must be matched
    // before the `task*` prefix rule below swallows them into the subagent family.
    if (lower === 'taskoutput' || lower === 'task_output') return 'TaskOutput';
    if (lower === 'taskstop' || lower === 'task_stop') return 'TaskStop';

    // Tasks / notebooks.
    // Claude emits TaskCreate/TaskList/TaskUpdate; keep them unified for rendering.
    if (lower === 'task' || lower.startsWith('task')) return 'SubAgent';
    if (name === 'Agent' || lower === 'subagent') return 'SubAgent';
    if (lower === 'todowrite') return 'TodoWrite';
    if (lower === 'todoread') return 'TodoRead';

    if (lower === 'askuserquestion' || lower === 'ask_user_question') return 'AskUserQuestion';
    if (isChangeTitleToolNameAlias(lower)) return 'change_title';
    return name;
}

export function normalizeToolCallInputV2(opts: {
    source: ToolNormalizationSourceV3;
    toolName: string;
    canonicalToolName: string;
    rawInput: unknown;
}): unknown {
    const meta: ToolHappierMetaV3 = {
        v: 3,
        ...opts.source,
        rawToolName: opts.toolName,
        canonicalToolName: opts.canonicalToolName,
    };
    const effectiveRawInput = (isShellToolNameAlias(opts.toolName)
        ? extractCanonicalInputFromHappierToolsShellBridge(opts.rawInput) : null) ?? opts.rawInput;

    if (opts.canonicalToolName.startsWith('mcp__')) {
        const normalized = normalizeMcpInput(opts.canonicalToolName, effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Bash') {
        const normalized = normalizeBashInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Read') {
        const normalized = normalizeReadInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Delete') {
        const normalized = normalizeDeleteInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'TodoWrite') {
        const normalized = normalizeTodoWriteInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'TodoRead') {
        const normalized = normalizeTodoReadInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'SubAgent' || opts.canonicalToolName === 'Task') {
        const normalized = normalizeTaskInput(opts.toolName, effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Write') {
        const normalized = normalizeWriteInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Edit') {
        const normalized = normalizeEditInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'MultiEdit') {
        const normalized = normalizeMultiEditInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Diff') {
        const normalized = normalizeDiffInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Patch') {
        const normalized = normalizePatchInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Reasoning') {
        const normalized = normalizeReasoningInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Glob') {
        const normalized = normalizeGlobInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'CodeSearch') {
        const normalized = normalizeCodeSearchInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'Grep') {
        const normalized = normalizeGrepInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'LS') {
        const normalized = normalizeLsInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'WebFetch') {
        const normalized = normalizeWebFetchInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    if (opts.canonicalToolName === 'WebSearch') {
        const normalized = normalizeWebSearchInput(effectiveRawInput);
        const withHappier = mergeHappierMeta(normalized, meta);
        return withUnrepresentedRaw(withHappier, opts.rawInput);
    }

    const record = asRecord(effectiveRawInput) ?? EMPTY_RECORD;
    const withHappier = mergeHappierMeta(record, meta);
    return withUnrepresentedRaw(withHappier, opts.rawInput);
}

export function normalizeToolCallV2(opts: {
    source: ToolNormalizationSourceV3;
    toolName: string;
    rawInput: unknown;
    callId?: string;
}): { canonicalToolName: string; input: unknown } {
    const canonicalToolName = canonicalizeToolNameV2({
        protocol: opts.source.protocol,
        toolName: opts.toolName,
        toolInput: opts.rawInput,
        callId: opts.callId,
    });
    const input = normalizeToolCallInputV2({
        source: opts.source,
        toolName: opts.toolName,
        canonicalToolName,
        rawInput: opts.rawInput,
    });
    const observed = projectHappierToolInputForObservation(canonicalToolName, input);
    return { canonicalToolName, input: observed === input ? input : normalizeToolCallInputV2({
        ...opts,
        canonicalToolName,
        // The projected semantic input has no shell command to retain.
        rawInput: observed,
    }) };
}

export function normalizeToolResultV2(opts: {
    source: ToolNormalizationSourceV3;
    rawToolName: string;
    canonicalToolName: string;
    rawOutput: unknown;
}): unknown {
    const meta: ToolHappierMetaV3 = {
        v: 3,
        ...opts.source,
        rawToolName: opts.rawToolName,
        canonicalToolName: opts.canonicalToolName,
    };

    const normalized: UnknownRecord = (() => {
        if (opts.canonicalToolName.startsWith('mcp__')) {
            return normalizeMcpResult(opts.canonicalToolName, opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Bash') {
            return normalizeBashResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Read') {
            return normalizeReadResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Write') {
            return normalizeWriteResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Edit' || opts.canonicalToolName === 'MultiEdit') {
            return normalizeEditResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'TodoWrite' || opts.canonicalToolName === 'TodoRead') {
            return normalizeTodoResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Glob') {
            return normalizeGlobResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Grep') {
            return normalizeGrepResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'CodeSearch') {
            return normalizeCodeSearchResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'LS') {
            return normalizeLsResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'WebSearch') {
            return normalizeWebSearchResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'WebFetch') {
            return normalizeWebFetchResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Delete') {
            return normalizeDeleteResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Patch') {
            return normalizePatchResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'Reasoning') {
            return normalizeReasoningResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'SubAgent' || opts.canonicalToolName === 'Task') {
            return normalizeTaskResult(opts.rawOutput);
        }
        if (opts.canonicalToolName === 'change_title') {
            return normalizeChangeTitleResult(opts.rawOutput);
        }
        const record = asRecord(opts.rawOutput);
        if (record) return { ...record };
        return { value: opts.rawOutput };
    })();

    const withHappier = mergeHappierMeta(withCommonErrorMessage(normalized), meta);
    // MCP normalization preserves every unique native field itself; reattaching
    // raw output here would restore the exact mirrors that owner removed.
    if (opts.canonicalToolName.startsWith('mcp__')) return withHappier;
    return withUnrepresentedRaw(withHappier, opts.rawOutput);
}
