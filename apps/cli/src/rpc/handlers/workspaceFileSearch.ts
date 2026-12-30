import { clearTimeout, setTimeout } from 'node:timers';
import type { RpcHandlerContext, RpcHandlerRegistrar } from '@/api/rpc/types';
import { z } from 'zod/mini';
import { run as runRipgrep } from '@/integrations/ripgrep/index';
import { resolveBackgroundSearchThreadCount } from '@/processes/backgroundProcessPriority';
import { filesystemPathComparisonKey, type FilesystemAccessPolicy } from './fileSystem/accessPolicy/filesystemAccessPolicy';
import type { FilesystemEffectAdmission } from './fileSystem/accessPolicy/filesystemEffectAdmission';
import { authorizeFilesystemPath } from './fileSystem/accessPolicy/filesystemPathAuthorization';
import { formatBroadContentSearchRootMessage, isBroadContentSearchRoot, isSafeRelativeWorkspacePath, selectSuggestedKnownProjectRoots, workspaceFileExclusionArguments } from './workspaceFilePaths';
import { DaemonWorkspaceFileSearchRequestSchema, WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';
import type { DaemonWorkspaceFileSearchResponse, WorkspaceFileSearchFileV1 } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

// Native rg owns this external JSON record contract. Its optional statistics are
// deliberately not part of the workspace search DTO.
const TextField = z.union([z.object({ text: z.string() }), z.object({ bytes: z.string() })]);
const PathRecord = z.object({ path: TextField });
const LineRecord = z.extend(PathRecord, { lines: TextField, line_number: z.number().check(z.int(), z.positive()),
    submatches: z.optional(z.array(z.object({ match: TextField, start: z.number().check(z.int(), z.nonnegative()), end: z.number().check(z.int(), z.nonnegative()) }))) });
const EndRecord = z.extend(PathRecord, { binary_offset: z.optional(z.nullable(z.number().check(z.int(), z.nonnegative()))) });
const RecordEnvelope = z.object({ type: z.enum(['begin', 'match', 'context', 'end', 'summary']), data: z.unknown() });

type Match = WorkspaceFileSearchFileV1['matches'][number];
type ActiveFile = { path: string; lines: Map<number, { text: string; bytes: number }>; matches: Match[]; minimumBytes: number; oversized: boolean };

function textValue(value: z.infer<typeof TextField>): string | null {
    return 'text' in value ? value.text : null;
}

function responseBytes(value: unknown): number { return Buffer.byteLength(JSON.stringify(value), 'utf8'); }

const MAX_NATIVE_TIMER_DELAY_MS = 2_147_483_647;
const activeSearchesByAskerAndRoot = new Map<string, AbortController>();

function createSearchAbortError(message: string, code: string): Error {
    return Object.assign(new Error(message), { name: 'AbortError', code });
}

function resolveWorkspaceSearchCallerKey(context: RpcHandlerContext | undefined): string {
    const actorAccountId = context?.machineAdmission?.actorAccountId
        ?? context?.callerInputAuthorization?.binding.accountId
        ?? context?.directWorkspaceRequester?.requester.accountId;
    if (typeof actorAccountId === 'string' && actorAccountId.trim().length > 0) {
        return `account:${actorAccountId.trim()}`;
    }
    return 'installed';
}

/**
 * Only the exact same asker may supersede its own in-flight search (for example
 * a repeated call from the same Agent turn). Two Sessions, two Agents, or the
 * App and an Agent of the same person searching the same project simultaneously
 * must both receive complete results. When no same-asker identity is present,
 * return null and do not replace anything.
 */
function resolveWorkspaceSearchReplacementKey(
    context: RpcHandlerContext | undefined,
    resolvedRootPath: string,
): string | null {
    const origin = context?.sessionActionOrigin;
    if (
        origin
        && origin.caller.kind === 'session'
        && typeof origin.sourceTurnId === 'string'
        && origin.sourceTurnId.trim().length > 0
    ) {
        return JSON.stringify([
            resolveWorkspaceSearchCallerKey(context),
            'agent_turn',
            origin.caller.sessionId,
            origin.sourceTurnId.trim(),
            filesystemPathComparisonKey(resolvedRootPath),
        ]);
    }
    return null;
}

function armSearchDeadline(controller: AbortController, deadlineAtMs: number | undefined): () => void {
    if (deadlineAtMs === undefined) return () => {};
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
        if (controller.signal.aborted) return;
        const remainingMs = deadlineAtMs - Date.now();
        if (remainingMs <= 0) {
            controller.abort(createSearchAbortError('Workspace file search RPC deadline expired', 'WORKSPACE_SEARCH_DEADLINE_EXPIRED'));
            return;
        }
        timer = setTimeout(schedule, Math.min(MAX_NATIVE_TIMER_DELAY_MS, remainingMs));
        timer.unref?.();
    };
    schedule();
    return () => { if (timer !== undefined) clearTimeout(timer); };
}

export function registerWorkspaceFileSearchHandler(
    registrar: RpcHandlerRegistrar,
    workingDirectory: string,
    opts?: Readonly<{ accessPolicy?: FilesystemAccessPolicy; effectAdmission?: FilesystemEffectAdmission; readKnownProjectRoots?: (context?: RpcHandlerContext) => readonly string[] }>,
): void {
    registrar.registerHandler<unknown, DaemonWorkspaceFileSearchResponse>(RPC_METHODS.DAEMON_WORKSPACE_FILES_SEARCH,
        async (raw, context) => {
            const custodyFailure = await opts?.effectAdmission?.rpc(context);
            if (custodyFailure) return { ok: false, code: custodyFailure.errorCode,
                message: custodyFailure.error, details: custodyFailure.details };
            const parsed = DaemonWorkspaceFileSearchRequestSchema.safeParse(raw);
            if (!parsed.success) return { ok: false, code: 'ripgrep_failed' };
            const request = parsed.data;
            const accessPolicy = opts?.accessPolicy ?? { kind: 'osUser' };
            const authorization = authorizeFilesystemPath({ targetPath: request.rootPath, defaultDirectory: workingDirectory,
                accessPolicy });
            if (!authorization.valid) return { ok: false, code: 'root_not_allowed' };
            if (await isBroadContentSearchRoot(authorization.resolvedPath)) {
                const suggested = opts?.readKnownProjectRoots
                    ? await selectSuggestedKnownProjectRoots({
                        candidates: opts.readKnownProjectRoots(context),
                        refusedRootPath: authorization.resolvedPath,
                        defaultDirectory: workingDirectory,
                        accessPolicy,
                    })
                    : [];
                return {
                    ok: false,
                    code: 'root_too_broad',
                    message: formatBroadContentSearchRootMessage(authorization.resolvedPath, suggested),
                };
            }

            const contextLines = request.contextLines ?? 2;
            const files: WorkspaceFileSearchFileV1[] = [];
            const responseOverheadBytes = {
                complete: responseBytes({ ok: true, files: [], hasMore: false, coverage: 'complete', binaryFilesSkipped: true }),
                partial: responseBytes({ ok: true, files: [], hasMore: false, coverage: 'partial', binaryFilesSkipped: true }),
            };
            let filesBytes = 0;
            let active: ActiveFile | null = null;
            let coverage: 'complete' | 'partial' = 'complete';
            let hasMore = false;
            let parseFailed = false;
            let sawSummary = false;
            const consume = (line: string): boolean => {
                const record = RecordEnvelope.parse(JSON.parse(line));
                if (record.type === 'summary') { sawSummary = true; return true; }
                const rawPath = textValue(PathRecord.parse(record.data).path);
                const path = rawPath?.replace(/\\/g, '/').replace(/^\.\//u, '');
                if (!path || !isSafeRelativeWorkspacePath(path)) { coverage = 'partial'; return true; }
                if (record.type === 'begin') {
                    if (active) throw new Error('Unexpected nested ripgrep file record');
                    active = { path, lines: new Map(), matches: [], minimumBytes: responseBytes({ path, matches: [] }), oversized: false };
                    return true;
                }
                if (!active || active.path !== path) throw new Error('Ripgrep record outside its file');
                if (record.type === 'end') {
                    if (EndRecord.parse(record.data).binary_offset != null) coverage = 'partial';
                    if (!active.oversized && active.matches.length > 0) {
                        let contextBytes = 0;
                        for (const match of active.matches) {
                            for (let offset = contextLines; offset > 0; offset--) {
                                const before = active.lines.get(match.line - offset);
                                if (before !== undefined) { match.before.push(before.text); contextBytes += before.bytes; }
                            }
                            for (let offset = 1; offset <= contextLines; offset++) {
                                const after = active.lines.get(match.line + offset);
                                if (after !== undefined) { match.after.push(after.text); contextBytes += after.bytes; }
                            }
                        }
                        const file = { path, matches: active.matches };
                        // Reserve the longer boolean representation so both an
                        // exhausted scan and an early-stopped page fit the ceiling.
                        // Repeated context alone can exceed what one string may hold, so it is summed first.
                        const fileBytes = contextBytes > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES ? contextBytes : responseBytes(file);
                        const overheadBytes = responseOverheadBytes[coverage];
                        const separatorBytes = files.length > 0 ? 1 : 0;
                        if (overheadBytes + fileBytes > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES) {
                            coverage = 'partial'; // An indivisible oversized file is skipped whole.
                        } else if (overheadBytes + filesBytes + separatorBytes + fileBytes > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES) {
                            hasMore = true;
                            coverage = 'partial';
                            active = null;
                            return false;
                        } else {
                            files.push(file);
                            filesBytes += separatorBytes + fileBytes;
                        }
                    }
                    active = null;
                    return true;
                }
                if (active.oversized) return true;
                const data = LineRecord.parse(record.data);
                const rawText = textValue(data.lines);
                if (rawText === null) { coverage = 'partial'; return true; }
                const text = rawText.replace(/\r?\n$/u, '');
                const textBytes = responseBytes(text);
                active.lines.set(data.line_number, { text, bytes: textBytes });
                if (record.type === 'context') active.minimumBytes += textBytes;
                if (record.type === 'match') {
                    if (!data.submatches) throw new Error('Ripgrep match without submatches');
                    const bytes = Buffer.from(text, 'utf8');
                    for (const range of data.submatches) {
                        if (range.end < range.start || range.end > bytes.byteLength) throw new Error('Invalid ripgrep byte range');
                        const prefixBytes = bytes.subarray(0, range.start);
                        const matchBytes = bytes.subarray(range.start, range.end);
                        const prefix = prefixBytes.toString('utf8');
                        const matchedText = matchBytes.toString('utf8');
                        // Byte-oriented regexes can bisect a Unicode character even
                        // when the containing line is text. Such hits have no editor range.
                        if (textValue(range.match) === null || !Buffer.from(prefix).equals(prefixBytes)
                            || !Buffer.from(matchedText).equals(matchBytes)) { coverage = 'partial'; continue; }
                        const match: Match = { line: data.line_number,
                            column16: prefix.length + 1,
                            length16: matchedText.length,
                            text, before: [], after: [] };
                        active.minimumBytes += responseBytes(match) + 1;
                        if (active.minimumBytes > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES) break;
                        active.matches.push(match);
                    }
                }
                if (active.minimumBytes > WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES) {
                    active.oversized = true;
                    active.matches = [];
                    active.lines.clear();
                    coverage = 'partial';
                }
                return true;
            };

            const searchController = new AbortController();
            const onCallerAbort = () => {
                searchController.abort(context?.signal?.reason ?? createSearchAbortError('Workspace file search aborted', 'WORKSPACE_SEARCH_ABORTED'));
            };
            if (context?.signal?.aborted) onCallerAbort();
            else context?.signal?.addEventListener('abort', onCallerAbort, { once: true });

            const clearDeadline = armSearchDeadline(searchController, context?.deadlineAtMs);
            const searchKey = resolveWorkspaceSearchReplacementKey(context, authorization.resolvedPath);
            if (searchKey !== null && !searchController.signal.aborted) {
                const previous = activeSearchesByAskerAndRoot.get(searchKey);
                if (previous && previous !== searchController && !previous.signal.aborted) {
                    previous.abort(createSearchAbortError('Superseded by a newer workspace file search', 'WORKSPACE_SEARCH_SUPERSEDED'));
                }
                activeSearchesByAskerAndRoot.set(searchKey, searchController);
            }

            try {
                searchController.signal.throwIfAborted();
                // Native default skips binary files at the first NUL byte without
                // scanning multi-megabyte opaque blobs; binaryFilesSkipped notifies callers.
                const result = await runRipgrep([
                    '--no-config', '--json', '--crlf',
                    '--threads', String(resolveBackgroundSearchThreadCount()),
                    `-C${contextLines}`,
                    ...(request.includeHidden ? ['--hidden'] : []), ...workspaceFileExclusionArguments(),
                    ...(!request.regex ? ['--fixed-strings'] : []), ...(!request.matchCase ? ['--ignore-case'] : []), '--', request.query, '.',
                ], {
                    cwd: authorization.resolvedPath,
                    signal: searchController.signal,
                    scheduling: 'background',
                    collectStdout: false,
                    maxStderrBytes: WORKSPACE_FILE_SEARCH_MAX_RESPONSE_UTF8_BYTES,
                    onStdoutLine: (line) => { try { return consume(line); } catch (error) { parseFailed = true; throw error; } },
                });
                searchController.signal.throwIfAborted();
                if (result.exitCode === 127) return { ok: false, code: 'ripgrep_unavailable' };
                if (result.exitCode !== 0 && result.exitCode !== 1 && !result.stoppedEarly) {
                    if (request.regex && /regex parse error|error parsing regex/iu.test(result.stderr)) {
                        return { ok: false, code: 'invalid_pattern' };
                    }
                    // Exit 2 with a summary: the search ran to its end and some files could not be read.
                    if (result.exitCode !== 2) return { ok: false, code: 'ripgrep_failed' };
                    coverage = 'partial';
                }
                // A launcher or native process that produced no JSON summary is
                // not proof that the workspace was searched without matches.
                if (!result.stoppedEarly && (!sawSummary || active)) return { ok: false, code: 'ripgrep_failed' };
                return { ok: true, files, hasMore, coverage, binaryFilesSkipped: true };
            } catch (error) {
                if (searchController.signal.aborted || context?.signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
                    if (error instanceof Error && error.name === 'AbortError') throw error;
                    const reason = searchController.signal.reason;
                    throw reason instanceof Error && reason.name === 'AbortError'
                        ? reason
                        : createSearchAbortError('Workspace file search aborted', 'WORKSPACE_SEARCH_ABORTED');
                }
                if (error instanceof Error && 'code' in error && error.code === 'WORKSPACE_ROOT_NOT_FOUND') {
                    return { ok: false, code: 'root_not_found' };
                }
                return { ok: false, code: parseFailed ? 'ripgrep_failed' : 'ripgrep_unavailable' };
            } finally {
                clearDeadline();
                context?.signal?.removeEventListener('abort', onCallerAbort);
                if (searchKey !== null && activeSearchesByAskerAndRoot.get(searchKey) === searchController) {
                    activeSearchesByAskerAndRoot.delete(searchKey);
                }
            }
        });
}
