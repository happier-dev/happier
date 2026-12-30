import { randomUUID } from 'node:crypto';

import type { ActionExecuteResult, ActionExecutorContext, ActionId } from '@happier-dev/protocol';
import type { RpcHandlerContext } from '@/api/rpc/types';
import { classifyServerEndpointError } from '@/api/client/classifyServerEndpointError';
import { SessionMessageContentSchema } from '@/api/types';
import {
    followSessionTranscript,
    type SessionTranscriptFollowLeaseRegistry,
} from '@/api/session/followSessionTranscript';
import { importSessionTranscript } from '@/api/session/importSessionTranscript';
import { pageSessionTranscript } from '@/api/session/pageSessionTranscript';
import { readSessionTranscriptAfter } from '@/api/session/readSessionTranscriptAfter';
import { searchSessionTranscript } from '@/api/session/searchSessionTranscript';
import type {
    FileBackedTranscriptSessionStore,
} from '@/api/session/fileBackedTranscripts/store';
import {
    readOptionalString,
    readRecord,
    type SessionTranscriptActionItem,
} from '@/api/session/sessionTranscriptActionInput';
import { tailSessionLog } from '@/api/session/tailSessionLog';
import type { FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { validatePath } from '@/rpc/handlers/pathSecurity';

const TRANSCRIPT_ACTION_IDS = new Set<ActionId>([
    'session.log.tail',
    'transcript.page',
    'transcript.readAfter',
    'transcript.follow',
    'transcript.unfollow',
    'transcript.import',
    'transcript.search',
]);

export type CliTranscriptActionExecutorOptions = Readonly<{
    transcriptSessionId?: string;
    transcriptStore?: FileBackedTranscriptSessionStore<SessionTranscriptActionItem>;
    resolveTranscriptStore?: (sessionId: string, context?: ActionExecutorContext) => Promise<FileBackedTranscriptSessionStore<SessionTranscriptActionItem>>;
    transcriptFollowLeaseRegistry?: SessionTranscriptFollowLeaseRegistry;
    writeTranscriptItems?: (
        sessionId: string,
        items: readonly SessionTranscriptActionItem[],
    ) => Promise<Readonly<{ imported: number; cursor: string | null }>>;
    sessionLogAccess?: Readonly<{
        workingDirectory: string;
        accessPolicy: FilesystemAccessPolicy;
        getAdditionalAllowedReadDirs?: () => ReadonlyArray<string>;
    }>;
}>;

function readSessionId(input: Record<string, unknown>, context: ActionExecutorContext | undefined, fallback: string): string {
    return readOptionalString(input, 'sessionId')
        ?? (typeof context?.defaultSessionId === 'string' && context.defaultSessionId.trim().length > 0
            ? context.defaultSessionId.trim()
            : fallback);
}

function unsupported(actionId: ActionId, detail: string): ActionExecuteResult {
    return { ok: false, errorCode: detail, error: `${detail}:${actionId}` };
}

function stringifyTranscriptItem(item: SessionTranscriptActionItem): string {
    if (typeof item.text === 'string') {
        return item.text;
    }
    return JSON.stringify(item.raw ?? item.content ?? item);
}

function readImportOperationId(input: Record<string, unknown>): string {
    return readOptionalString(input, 'importId')
        ?? readOptionalString(input, 'operationId')
        ?? randomUUID();
}

async function resolveStore(
    params: Readonly<{
        options: CliTranscriptActionExecutorOptions;
        sessionId: string;
        context?: ActionExecutorContext;
    }>,
): Promise<FileBackedTranscriptSessionStore<SessionTranscriptActionItem> | null> {
    if (params.options.resolveTranscriptStore) {
        return await params.options.resolveTranscriptStore(params.sessionId, params.context);
    }
    if (params.options.transcriptStore) {
        const boundSessionId = params.options.transcriptSessionId;
        if (boundSessionId && boundSessionId !== params.sessionId) {
            return null;
        }
        return params.options.transcriptStore;
    }
    return null;
}

function coerceImportItems(input: Record<string, unknown>): readonly SessionTranscriptActionItem[] {
    const rawItems = Array.isArray(input.items) ? input.items : [];
    const fallbackNamespace = readImportOperationId(input);
    return rawItems
        .map((item, index): SessionTranscriptActionItem | null => {
            const record = readRecord(item);
            const content = record.content;
            const parsedContent = SessionMessageContentSchema.safeParse(content);
            return {
                id: readOptionalString(record, 'id')
                    ?? readOptionalString(record, 'localId')
                    ?? `import:${fallbackNamespace}:${index}`,
                ...(typeof record.seq === 'number' ? { seq: record.seq } : {}),
                ...(typeof record.createdAt === 'number' ? { createdAt: record.createdAt } : {}),
                ...(typeof record.text === 'string' ? { text: record.text } : {}),
                ...(parsedContent.success ? { content: parsedContent.data } : {}),
                raw: item,
            };
        })
        .filter((item): item is SessionTranscriptActionItem => item !== null);
}

export async function executeCliTranscriptAction(
    params: Readonly<{
        actionId: ActionId;
        input: unknown;
        context?: ActionExecutorContext & Pick<RpcHandlerContext, 'deadlineAtMs'>;
        defaultSessionId: string;
        options: CliTranscriptActionExecutorOptions;
    }>,
): Promise<ActionExecuteResult | null> {
    if (!TRANSCRIPT_ACTION_IDS.has(params.actionId)) {
        return null;
    }

    const input = readRecord(params.input);
    const sessionId = readSessionId(input, params.context, params.defaultSessionId);

    if (params.actionId === 'session.log.tail') {
        const path = readOptionalString(input, 'path');
        if (!path) {
            return { ok: true, result: await tailSessionLog({ input }) };
        }
        const access = params.options.sessionLogAccess;
        if (!access) {
            return unsupported(params.actionId, 'session_log_access_unavailable');
        }
        const validation = validatePath(
            path,
            access.workingDirectory,
            access.getAdditionalAllowedReadDirs?.() ?? [],
            access.accessPolicy,
        );
        if (!validation.valid || !validation.resolvedPath) {
            return {
                ok: true,
                result: {
                    ok: false,
                    errorCode: 'access_denied',
                    message: validation.error ?? 'Access denied',
                },
            };
        }
        return { ok: true, result: await tailSessionLog({ input, resolvedPath: validation.resolvedPath }) };
    }

    const registry = params.options.transcriptFollowLeaseRegistry;
    if (params.actionId === 'transcript.unfollow') {
        if (!registry) {
            return unsupported(params.actionId, 'transcript_follow_lease_registry_unavailable');
        }
        const leaseId = readOptionalString(input, 'leaseId');
        if (!leaseId) {
            return unsupported(params.actionId, 'invalid_transcript_follow_lease');
        }
        return {
            ok: true,
            result: {
                ok: true,
                released: await registry.release({ sessionId, leaseId }),
            },
        };
    }

    const store = await resolveStore({ options: params.options, sessionId, context: params.context });
    if (!store) {
        return unsupported(params.actionId, 'transcript_store_unavailable');
    }

    const signal = params.context?.signal;
    const deadlineAtMs = params.context?.deadlineAtMs;
    const lifetime = deadlineAtMs === undefined ? undefined : { deadlineAtMs };
    if (params.actionId === 'transcript.page') {
        return { ok: true, result: await pageSessionTranscript({ store, input, signal, lifetime }) };
    }
    if (params.actionId === 'transcript.readAfter') {
        return { ok: true, result: await readSessionTranscriptAfter({ store, input, signal, lifetime }) };
    }
    if (params.actionId === 'transcript.follow') {
        if (!registry) {
            return unsupported(params.actionId, 'transcript_follow_lease_registry_unavailable');
        }
        const result = await followSessionTranscript({ store, registry, sessionId, input, signal, lifetime }).catch((error: unknown) => {
            const failure = classifyServerEndpointError(error);
            if (failure.kind !== 'rate_limited') throw error;
            return {
                ok: false as const,
                errorCode: failure.kind,
                message: 'Home asked the follower to slow down.',
                details: { retryAfterMs: failure.retryAfterMs },
            };
        });
        if (!result.ok) {
            return {
                ok: false,
                errorCode: result.errorCode,
                error: result.message,
                ...('details' in result ? { details: result.details } : {}),
            };
        }
        return { ok: true, result };
    }
    if (params.actionId === 'transcript.search') {
        return {
            ok: true,
            result: await searchSessionTranscript({
                store,
                input,
                stringifyItem: stringifyTranscriptItem,
            }),
        };
    }
    if (params.actionId === 'transcript.import') {
        const writeTranscriptItems = params.options.writeTranscriptItems;
        if (!writeTranscriptItems) {
            return unsupported(params.actionId, 'transcript_import_unavailable');
        }
        return {
            ok: true,
            result: await importSessionTranscript<SessionTranscriptActionItem>({
                input: {
                    ...input,
                    items: coerceImportItems(input),
                },
                writeItems: (items) => writeTranscriptItems(sessionId, items),
            }),
        };
    }

    return unsupported(params.actionId, 'unsupported_action');
}
