import {
    BROWSER_CORS_PREFLIGHT_METHOD_HEADER, compileBrowserRequestOriginDecisionV1, isBrowserCorsPreflight,
    type BrowserPreparedAnswerV1, type BrowserRequestServiceV1,
} from '@happier-dev/protocol/browser/requestRules/v1';
import { isRecord } from '@happier-dev/protocol/common/records';

import type { SuiteAnswer } from './suiteStartingStateSources';

const count = (value: unknown): number | null => typeof value === 'number' && value >= 0 ? value : null;

const requestKey = (method: string, address: URL): string =>
    JSON.stringify([method, address.origin, address.pathname, address.search]);

type SelectableAnswer = SuiteAnswer & Readonly<{ key: string }>;

/** The service's masked HAR answers and a way to remove unchecked entries from the same read. */
export function readRecordedAnswerDetails(text: string, service: BrowserRequestServiceV1, editable = false): Readonly<{
    firstRequestAt: string | null;
    answers: readonly SelectableAnswer[];
    removeUnchecked?: (unchecked: ReadonlySet<string>) => string | null;
}> | null {
    let file: unknown;
    try { file = JSON.parse(text); } catch { return null; }
    if (!isRecord(file) || !isRecord(file.log) || !Array.isArray(file.log.entries)) return null;
    const har = file;
    const log = file.log;
    const entries: readonly unknown[] = file.log.entries;
    const serves = compileBrowserRequestOriginDecisionV1({ v: 1, services: [service] });
    let firstRequestAt: string | null = null;
    const answers: SelectableAnswer[] = [];
    const answerEntries = editable ? new Map<unknown, { answerKey: string; requestKey: string }>() : null;
    const preflights = editable ? new Map<unknown, string | null>() : null;
    for (const [index, entry] of entries.entries()) {
        if (!isRecord(entry) || !isRecord(entry.request) || !isRecord(entry.response)) continue;
        const { method, url, headers } = entry.request;
        const status = count(entry.response.status);
        if (typeof method !== 'string' || typeof url !== 'string' || status === null || !serves(url)) continue;
        const address = new URL(url);
        const requestHeaders = Array.isArray(headers) ? (headers as unknown[]).filter(isRecord) : [];
        const names = requestHeaders.flatMap(({ name }) => typeof name === 'string' ? [name] : []);
        if (isBrowserCorsPreflight(method, names)) {
            if (preflights) {
                const requested = requestHeaders.find(({ name }) => typeof name === 'string' && name.toLowerCase() === BROWSER_CORS_PREFLIGHT_METHOD_HEADER)?.value;
                preflights.set(entry, typeof requested === 'string' ? requestKey(requested, address) : null);
            }
            continue;
        }
        if (firstRequestAt === null && typeof entry.startedDateTime === 'string') {
            const time = Date.parse(entry.startedDateTime);
            if (Number.isFinite(time)) firstRequestAt = new Date(time).toISOString();
        }
        const answer: SelectableAnswer = { key: `file:${index}`, method, path: address.pathname, hasQuery: address.search !== '', status,
            bytes: isRecord(entry.response.content) ? count(entry.response.content.size) : null };
        answers.push(answer);
        answerEntries?.set(entry, { answerKey: answer.key, requestKey: requestKey(method, address) });
    }
    if (!answerEntries || !preflights) return { firstRequestAt, answers };
    return {
        firstRequestAt, answers,
        removeUnchecked(unchecked) {
            if (!answers.some(answer => unchecked.has(answer.key))) return null;
            const keptRequests = new Set([...answerEntries.values()].filter(({ answerKey }) => !unchecked.has(answerKey)).map(entry => entry.requestKey));
            const kept = entries.filter(entry => {
                const actual = answerEntries.get(entry);
                if (actual) return !unchecked.has(actual.answerKey);
                const preflight = preflights.get(entry);
                return preflight === undefined || (preflight !== null && keptRequests.has(preflight));
            });
            return JSON.stringify({ ...har, log: { ...log, entries: kept } });
        },
    };
}

export const readInlineAnswers = (service: BrowserRequestServiceV1): readonly (SelectableAnswer & { source: BrowserPreparedAnswerV1 })[] => (service.answers ?? []).map((answer, index) => ({
    key: `inline:${index}`, source: answer, method: answer.method, path: answer.path, hasQuery: Boolean(answer.query), status: answer.status,
    bytes: answer.body === undefined ? null : answer.body.encoding === 'utf8' ? new TextEncoder().encode(answer.body.data).length : Math.floor(answer.body.data.length * 3 / 4),
}));
