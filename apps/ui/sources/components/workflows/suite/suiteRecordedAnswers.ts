import { compileBrowserRequestOriginDecisionV1, type BrowserRequestServiceV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { isRecord } from '@happier-dev/protocol/common/records';

import type { SuiteAnswer } from './suiteStartingStateSources';

const count = (value: unknown): number | null => typeof value === 'number' && value >= 0 ? value : null;

/** One service's masked HAR entries, in capture order, with the time of its first dated request. */
export function readRecordedAnswerDetails(text: string, service: BrowserRequestServiceV1): Readonly<{
    firstRequestAt: string | null;
    answers: readonly SuiteAnswer[];
}> | null {
    let file: unknown;
    try { file = JSON.parse(text); } catch { return null; }
    if (!isRecord(file) || !isRecord(file.log) || !Array.isArray(file.log.entries)) return null;
    const serves = compileBrowserRequestOriginDecisionV1({ v: 1, services: [service] });
    let firstRequestAt: string | null = null;
    const answers: readonly SuiteAnswer[] = file.log.entries.flatMap((entry: unknown): SuiteAnswer[] => {
        if (!isRecord(entry) || !isRecord(entry.request) || !isRecord(entry.response)) return [];
        const { method, url } = entry.request;
        const status = count(entry.response.status);
        if (typeof method !== 'string' || typeof url !== 'string' || status === null || !serves(url)) return [];
        const address = new URL(url);
        if (firstRequestAt === null && typeof entry.startedDateTime === 'string') {
            const time = Date.parse(entry.startedDateTime);
            if (Number.isFinite(time)) firstRequestAt = new Date(time).toISOString();
        }
        return [{ method, path: address.pathname, hasQuery: address.search !== '', status,
            bytes: isRecord(entry.response.content) ? count(entry.response.content.size) : null }];
    });
    return { firstRequestAt, answers };
}

export const readInlineAnswers = (service: BrowserRequestServiceV1): readonly SuiteAnswer[] => (service.answers ?? []).map(answer => ({
    method: answer.method, path: answer.path, hasQuery: Boolean(answer.query), status: answer.status,
    bytes: answer.body === undefined ? null : answer.body.encoding === 'utf8' ? new TextEncoder().encode(answer.body.data).length : Math.floor(answer.body.data.length * 3 / 4),
}));
