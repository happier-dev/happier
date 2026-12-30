import { resolveWebDeploymentBaseUrl } from '@/utils/web/resolveWebDeploymentBaseUrl';
import type { LanguageInput, LanguageRegistration, ThemeRegistration } from 'shiki';

import { log } from '@/log';
import { getHappierTextMateThemeRegistration } from './happierTextMateTheme';
import type {
    ShikiWorkerInlineToken,
    ShikiWorkerRequest,
    ShikiWorkerResponse,
} from './shikiWorkerProtocol';
import type { ShikiScopeToken } from './shikiTokenTypes';

export const SHIKI_WORKER_FAILURE_REASON = Object.freeze({
    workerUnavailable: 'worker_unavailable',
    workerConstructFailed: 'worker_construct_failed',
    workerError: 'worker_error',
    workerRequestFailed: 'worker_request_failed',
} as const);

export type ShikiWorkerFailureReason =
    (typeof SHIKI_WORKER_FAILURE_REASON)[keyof typeof SHIKI_WORKER_FAILURE_REASON];

export type ShikiWorkerDiagnostics = Readonly<{
    totalFailures: number;
    countsByReason: Readonly<Record<ShikiWorkerFailureReason, number>>;
    lastReason: ShikiWorkerFailureReason | null;
    lastDetail: string | null;
}>;

export class ShikiWorkerFailureError extends Error {
    constructor(
        readonly code: ShikiWorkerFailureReason,
        message: string,
        cause?: unknown,
    ) {
        super(message, { cause });
        this.name = 'ShikiWorkerFailureError';
    }
}

const FAILURE_REASONS: readonly ShikiWorkerFailureReason[] = Object.values(SHIKI_WORKER_FAILURE_REASON);

function createEmptyFailureCounts(): Record<ShikiWorkerFailureReason, number> {
    return FAILURE_REASONS.reduce((counts, reason) => {
        counts[reason] = 0;
        return counts;
    }, {} as Record<ShikiWorkerFailureReason, number>);
}

let totalFailures = 0;
let countsByReason = createEmptyFailureCounts();
let lastReason: ShikiWorkerFailureReason | null = null;
let lastDetail: string | null = null;
let loggedReasons = new Set<ShikiWorkerFailureReason>();

function describeError(error: unknown): string | null {
    if (error === undefined || error === null) return null;
    const message = error instanceof Error
        ? error.message
        : typeof error === 'string'
            ? error
            : typeof (error as { message?: unknown }).message === 'string'
                ? (error as { message: string }).message
                : String(error);
    const normalized = message.replace(/\s+/gu, ' ').trim();
    return normalized ? normalized.slice(0, 200) : null;
}

function reportShikiWorkerFailure(reason: ShikiWorkerFailureReason, error?: unknown): void {
    totalFailures += 1;
    countsByReason[reason] += 1;
    lastReason = reason;
    lastDetail = describeError(error);

    if (!loggedReasons.has(reason)) {
        loggedReasons.add(reason);
        const parts = [
            `⚠️ shiki web worker degraded to plain text: reason=${reason}`,
            `occurrences=${countsByReason[reason]}`,
        ];
        if (lastDetail) parts.push(`detail=${lastDetail}`);
        log.log(parts.join(' '));
    }
}

export function readShikiWorkerDiagnostics(): ShikiWorkerDiagnostics {
    return {
        totalFailures,
        countsByReason: { ...countsByReason },
        lastReason,
        lastDetail,
    };
}

export function resetShikiWorkerDiagnosticsForTests(): void {
    totalFailures = 0;
    countsByReason = createEmptyFailureCounts();
    lastReason = null;
    lastDetail = null;
    loggedReasons = new Set<ShikiWorkerFailureReason>();
}

type PendingRequest = {
    resolve: (response: Extract<ShikiWorkerResponse, { ok: true }>) => void;
    reject: (error: Error) => void;
};

// Consumer-refcounted single shared Shiki Oniguruma WASM worker with deterministic zero-TTL idle termination.
let worker: Worker | null = null;
let activeConsumers = 0;
let teardownScheduled = false;
let nextRequestId = 0;
const pending = new Map<number, PendingRequest>();
const workerLoadedThemes = new Set<string>();
const workerLoadedLanguages = new Set<string>(['text', 'plaintext', 'txt']);

function dropWorker(): void {
    const active = worker;
    worker = null;
    workerLoadedThemes.clear();
    workerLoadedLanguages.clear();
    workerLoadedLanguages.add('text');
    workerLoadedLanguages.add('plaintext');
    workerLoadedLanguages.add('txt');
    if (!active) return;
    active.onmessage = null;
    active.onerror = null;
    active.terminate();
}

function scheduleIdleWorkerTeardown(): void {
    if (teardownScheduled) return;
    teardownScheduled = true;
    queueMicrotask(() => {
        teardownScheduled = false;
        if (activeConsumers > 0 || pending.size > 0) return;
        dropWorker();
    });
}

/** Retain the shared Shiki web worker across mounted web code views; deterministic zero-TTL terminate at 0 consumers. */
export function retainShikiWorker(): () => void {
    activeConsumers += 1;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeConsumers = Math.max(0, activeConsumers - 1);
        if (activeConsumers === 0 && pending.size === 0) {
            scheduleIdleWorkerTeardown();
        }
    };
}

function failActiveWorker(error: Error): void {
    dropWorker();
    const entries = Array.from(pending.values());
    pending.clear();
    for (const job of entries) {
        job.reject(error);
    }
}

function ensureWorker(): Worker {
    if (worker) return worker;
    if (typeof Worker !== 'function') {
        const error = new ShikiWorkerFailureError(
            SHIKI_WORKER_FAILURE_REASON.workerUnavailable,
            'Shiki web worker unavailable: Worker global is not supported in this environment',
        );
        reportShikiWorkerFailure(SHIKI_WORKER_FAILURE_REASON.workerUnavailable, error);
        throw error;
    }

    let created: Worker;
    try {
        created = new Worker(`${resolveWebDeploymentBaseUrl()}/happier-shiki-worker.js`);
    } catch (cause) {
        const detail = describeError(cause) ?? 'Failed to construct Shiki web worker';
        const error = new ShikiWorkerFailureError(
            SHIKI_WORKER_FAILURE_REASON.workerConstructFailed,
            `Shiki web worker construction failed: ${detail}`,
            cause,
        );
        reportShikiWorkerFailure(SHIKI_WORKER_FAILURE_REASON.workerConstructFailed, error);
        throw error;
    }

    worker = created;
    created.onmessage = (event: MessageEvent<ShikiWorkerResponse>) => {
        if (worker !== created) return;
        const reply = event.data;
        if (!reply || typeof reply.id !== 'number') return;
        const job = pending.get(reply.id);
        if (!job) return;
        pending.delete(reply.id);
        if (reply.ok) {
            job.resolve(reply);
        } else {
            const error = new ShikiWorkerFailureError(
                SHIKI_WORKER_FAILURE_REASON.workerRequestFailed,
                reply.error || 'Shiki web worker request failed',
            );
            reportShikiWorkerFailure(SHIKI_WORKER_FAILURE_REASON.workerRequestFailed, error);
            job.reject(error);
        }
        if (activeConsumers === 0 && pending.size === 0) {
            scheduleIdleWorkerTeardown();
        }
    };

    created.onerror = (event: ErrorEvent) => {
        if (worker !== created) return;
        const detail = describeError(event.error ?? event.message) ?? 'Shiki web worker crashed';
        const error = new ShikiWorkerFailureError(
            SHIKI_WORKER_FAILURE_REASON.workerError,
            `Shiki web worker error: ${detail}`,
            event.error,
        );
        reportShikiWorkerFailure(SHIKI_WORKER_FAILURE_REASON.workerError, error);
        failActiveWorker(error);
    };

    return created;
}

async function resolveGrammarRegistrations(languageId: string): Promise<readonly LanguageRegistration[] | undefined> {
    if (languageId === 'text' || languageId === 'plaintext' || languageId === 'txt') {
        return undefined;
    }
    const { loadShikiLanguages } = await import('./loadShikiLanguages');
    const loaders = await loadShikiLanguages();
    const loader: LanguageInput | undefined = loaders[languageId];
    if (!loader) return undefined;
    if (typeof loader === 'function') {
        const loaded = await loader();
        const raw = 'default' in loaded ? loaded.default : loaded;
        return Array.isArray(raw) ? raw : [raw as LanguageRegistration];
    }
    return Array.isArray(loader) ? loader : [loader as LanguageRegistration];
}

function sendWorkerRequest<T extends Extract<ShikiWorkerResponse, { ok: true }>['type']>(
    buildRequest: (id: number) => ShikiWorkerRequest,
    expectedType: T,
    markLoaded?: Readonly<{ themeId?: string; languageId?: string }>,
): Promise<Extract<ShikiWorkerResponse, { ok: true; type: T }>> {
    const active = ensureWorker();
    const id = ++nextRequestId;
    const message = buildRequest(id);

    return new Promise((resolve, reject) => {
        pending.set(id, {
            resolve: (reply) => {
                if (reply.type === expectedType) {
                    resolve(reply as Extract<ShikiWorkerResponse, { ok: true; type: T }>);
                } else {
                    reject(new ShikiWorkerFailureError(
                        SHIKI_WORKER_FAILURE_REASON.workerRequestFailed,
                        `Unexpected Shiki worker reply type: ${reply.type}`,
                    ));
                }
            },
            reject,
        });

        try {
            if (markLoaded?.themeId) workerLoadedThemes.add(markLoaded.themeId);
            if (markLoaded?.languageId) workerLoadedLanguages.add(markLoaded.languageId);
            active.postMessage(message);
        } catch (cause) {
            pending.delete(id);
            const detail = describeError(cause) ?? 'Shiki worker postMessage failed';
            const error = new ShikiWorkerFailureError(
                SHIKI_WORKER_FAILURE_REASON.workerError,
                `Shiki web worker transport failed: ${detail}`,
                cause,
            );
            reportShikiWorkerFailure(SHIKI_WORKER_FAILURE_REASON.workerError, error);
            failActiveWorker(error);
            reject(error);
        }
    });
}

export function clearShikiWorkerTheme(themeId: string): void {
    if (!worker || !workerLoadedThemes.has(themeId)) return;
    workerLoadedThemes.clear();
    workerLoadedLanguages.clear();
    workerLoadedLanguages.add('text');
    workerLoadedLanguages.add('plaintext');
    workerLoadedLanguages.add('txt');
    if (activeConsumers === 0 && pending.size === 0) {
        dropWorker();
        return;
    }
    const id = ++nextRequestId;
    try {
        worker.postMessage({ id, type: 'clearTheme', themeId } satisfies ShikiWorkerRequest);
    } catch {
        dropWorker();
    }
}

export async function tokenizeLinesInShikiWorker(params: Readonly<{
    isDark: boolean;
    languageId: string;
    themeId: string;
    code: string;
    lineCount: number;
    colors?: Record<string, unknown> | null;
}>): Promise<Readonly<{ tokensByLine: readonly (readonly ShikiWorkerInlineToken[])[]; fg: string }>> {
    const release = retainShikiWorker();
    try {
        // Fail closed before fetching grammars if Worker is unavailable or cannot boot.
        ensureWorker();

        const needsTheme = !workerLoadedThemes.has(params.themeId);
        const needsGrammar = !workerLoadedLanguages.has(params.languageId);

        const theme: ThemeRegistration | undefined = needsTheme
            ? getHappierTextMateThemeRegistration({ isDark: params.isDark, colors: params.colors })
            : undefined;
        const grammars = needsGrammar
            ? await resolveGrammarRegistrations(params.languageId)
            : undefined;
        const effectiveLanguageId = needsGrammar && !grammars ? 'text' : params.languageId;

        const reply = await sendWorkerRequest(
            (id) => ({
                id,
                type: 'tokenizeLines',
                languageId: effectiveLanguageId,
                themeId: params.themeId,
                code: params.code,
                lineCount: params.lineCount,
                ...(theme ? { theme } : {}),
                ...(grammars ? { grammars } : {}),
            }),
            'tokenizeLines',
            {
                themeId: theme ? params.themeId : undefined,
                languageId: grammars ? effectiveLanguageId : undefined,
            },
        );

        return { tokensByLine: reply.tokensByLine, fg: reply.fg };
    } finally {
        release();
    }
}

export async function tokenizeScopeLinesInShikiWorker(params: Readonly<{
    isDark: boolean;
    languageId: string;
    themeId: string;
    lines: readonly string[];
    colors?: Record<string, unknown> | null;
}>): Promise<readonly (readonly ShikiScopeToken[])[]> {
    const release = retainShikiWorker();
    try {
        ensureWorker();

        const needsTheme = !workerLoadedThemes.has(params.themeId);
        const needsGrammar = !workerLoadedLanguages.has(params.languageId);

        const theme: ThemeRegistration | undefined = needsTheme
            ? getHappierTextMateThemeRegistration({ isDark: params.isDark, colors: params.colors })
            : undefined;
        const grammars = needsGrammar
            ? await resolveGrammarRegistrations(params.languageId)
            : undefined;
        if (needsGrammar && !grammars) {
            return params.lines.map((text) => [{ text, column: 0, scopes: [] }]);
        }

        const reply = await sendWorkerRequest(
            (id) => ({
                id,
                type: 'tokenizeScopeLines',
                languageId: params.languageId,
                themeId: params.themeId,
                lines: params.lines,
                ...(theme ? { theme } : {}),
                ...(grammars ? { grammars } : {}),
            }),
            'tokenizeScopeLines',
            {
                themeId: theme ? params.themeId : undefined,
                languageId: grammars ? params.languageId : undefined,
            },
        );

        return reply.scopeLines;
    } finally {
        release();
    }
}
