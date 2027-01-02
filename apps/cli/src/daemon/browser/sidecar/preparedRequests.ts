import {
    BROWSER_CORS_PREFLIGHT_METHOD_HEADER,
    BrowserPreparedAnswerV1Schema,
    compileBrowserRequestOriginDecisionV1,
    hasBrowserRequestRulesV1,
    isBrowserCorsPreflight,
    type BrowserPreparedAnswerV1,
    type BrowserRequestRulesV1,
    type BrowserUnansweredRequestV1,
} from '@happier-dev/protocol/browser/requestRules/v1';
import { BROWSER_HAR_CREDENTIAL_MASK } from '@happier-dev/protocol/browser/diagnostics/egress/har';
import { z } from 'zod';

const HarHeaderSchema = z.object({ name: z.string(), value: z.string() });
const HarEntrySchema = z.object({
    _omitted: z.object({ responseBody: z.string().optional() }).optional(),
    request: z.object({ method: z.string(), url: z.string(), headers: z.array(HarHeaderSchema).optional() }),
    response: z.object({
        status: z.number(),
        headers: z.array(HarHeaderSchema),
        content: z.object({ text: z.string().optional(), encoding: z.literal('base64').optional() }),
    }),
});
const HarSchema = z.object({ log: z.object({ version: z.literal('1.2'), entries: z.array(HarEntrySchema) }) });

export const BROWSER_REQUEST_RULES_UNSUPPORTED = 'browser_request_rules_unsupported';
export const BROWSER_REQUEST_UNANSWERED = 'browser_request_unanswered';

type RecordedQuery = readonly (readonly [string, string | null])[];
type Service = BrowserRequestRulesV1['services'][number];

export function readBrowserHar(bytes: string) {
    return HarSchema.parse(JSON.parse(bytes));
}

/** Project a reviewed HAR in request order, retaining the existing query and body encodings. */
export function projectBrowserHarAnswers(har: ReturnType<typeof readBrowserHar>, matches: (address: string) => boolean, options?: { excludeWithheld: true }): { answers: BrowserPreparedAnswerV1[]; omittedCount: number } {
    const answers: BrowserPreparedAnswerV1[] = [];
    let omittedCount = 0;
    for (const { request, response, _omitted } of har.log.entries) {
        if (!matches(request.url)) continue;
        // The replay policy answers preflights from the answers to the page's actual requests.
        if (isBrowserCorsPreflight(request.method, request.headers?.map(({ name }) => name) ?? [])) continue;
        if (options?.excludeWithheld && _omitted?.responseBody) {
            omittedCount += 1;
            continue;
        }
        const url = new URL(request.url);
        answers.push(BrowserPreparedAnswerV1Schema.parse({
            method: request.method, path: url.pathname, query: url.search.slice(1), status: response.status,
            headers: Object.fromEntries(response.headers.map(({ name, value }) => [name, value])),
            ...(response.content.text === undefined ? {} : {
                body: { encoding: response.content.encoding ?? 'utf8', data: response.content.text },
            }),
        }));
    }
    return { answers, omittedCount };
}

function sortedQueryPairs(params: URLSearchParams) {
    const sorted = new URLSearchParams(params);
    sorted.sort();
    return [...sorted];
}

export async function materializeBrowserRequestRules(
    rules: BrowserRequestRulesV1,
    readRecording: (path: string) => Promise<Uint8Array>,
): Promise<BrowserRequestRulesV1> {
    const decide = compileBrowserRequestOriginDecisionV1(rules);
    const recordings = new Map<string, Promise<z.infer<typeof HarSchema>>>();
    const services = await Promise.all(rules.services.map(async (service) => {
        if (service.mode !== 'answers' || service.recordingFile === undefined) return service;
        const path = service.recordingFile;
        const recording = recordings.get(path) ?? readRecording(path)
            .then(bytes => readBrowserHar(Buffer.from(bytes).toString('utf8')));
        recordings.set(path, recording);
        const answers = [...(service.answers ?? []), ...projectBrowserHarAnswers(await recording, address => decide(address) === service).answers];
        const { recordingFile: _recordingFile, ...materialized } = service;
        return { ...materialized, answers };
    }));
    return { v: 1, services };
}

type Request = { address: string; method: string; headers?: Record<string, unknown> };
type Decision = { kind: 'pass' | 'block' } | { kind: 'answer'; answer: BrowserPreparedAnswerV1 };
const token = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

type AnswerSequence = { answers: BrowserPreparedAnswerV1[]; index: number };

export function createPreparedBrowserRequests(rules: BrowserRequestRulesV1) {
    const originDecision = compileBrowserRequestOriginDecisionV1(rules);
    const stats = new Map(rules.services.map(service => [service.id, {
        serviceId: service.id, mode: service.mode, answerCount: service.answers?.length ?? 0, answeredCount: 0, blockedCount: 0,
    }]));
    const sequences = new Map(rules.services.map(service => {
        const exact = new Map<string, AnswerSequence>();
        const masked = new Map<string, Map<string, { query: RecordedQuery; sequence: AnswerSequence }>>();
        const preparedPaths = service.unanswered === 'pass' ? new Set<string>() : undefined;
        for (const answer of service.answers ?? []) {
            preparedPaths?.add(answer.path);
            const pairs = sortedQueryPairs(new URLSearchParams(answer.query));
            const recordedQuery = pairs.some(([, value]) => value === BROWSER_HAR_CREDENTIAL_MASK)
                ? pairs.map(([name, value]) => [name, value === BROWSER_HAR_CREDENTIAL_MASK ? null : value] as const)
                : undefined;
            if (recordedQuery) {
                const route = JSON.stringify([answer.method, answer.path]);
                const patterns = masked.get(route) ?? new Map();
                masked.set(route, patterns);
                const pattern = JSON.stringify(recordedQuery);
                const existing = patterns.get(pattern);
                if (existing) existing.sequence.answers.push(answer);
                else patterns.set(pattern, { query: recordedQuery, sequence: { answers: [answer], index: 0 } });
            } else {
                const key = JSON.stringify([answer.method, answer.path, answer.query]);
                const existing = exact.get(key);
                if (existing) existing.answers.push(answer);
                else exact.set(key, { answers: [answer], index: 0 });
            }
        }
        return [service.id, { exact, masked, preparedPaths }] as const;
    }));
    function blocksUnanswered(service: Service, path: string | undefined): boolean {
        return service.unanswered !== 'pass' || (path !== undefined && sequences.get(service.id)?.preparedPaths?.has(path) === true);
    }
    const unanswered = new Map<string, BrowserUnansweredRequestV1>();
    let setupFailure: { reason: typeof BROWSER_REQUEST_RULES_UNSUPPORTED; reasonMessage: string } | undefined;
    const read = () => ({ services: [...stats.values()].map(item => ({ ...item })), unanswered: [...unanswered.values()] });
    const assignUnanswered = (serviceId: string, method: string, url: URL) => {
        // URL.origin excludes credentials. Search and fragment never leave the request owner.
        const request = { serviceId, method, address: url.origin + url.pathname };
        const key = JSON.stringify(request);
        if (!unanswered.has(key)) unanswered.set(key, request);
    };
    return {
        read,
        readSetupFailure: () => setupFailure,
        recordSetupFailure(reasonMessage: string) {
            setupFailure ??= { reason: BROWSER_REQUEST_RULES_UNSUPPORTED, reasonMessage };
        },
        recordsAddress: (address: string, serviceId: string) => {
            const service = originDecision(address);
            return service?.id === serviceId && service.mode === 'passThrough';
        },
        hasRules: hasBrowserRequestRulesV1(rules),
        /** Guard the network even when no CDP target received the request. */
        stopAtNetworkBoundary(request: Request): boolean {
            const service = originDecision(request.address);
            if (!service || service.mode === 'passThrough') return false;
            const url = service.mode === 'answers' ? new URL(request.address) : undefined;
            // CONNECT exposes only the TLS tunnel's origin. Chromium checks the request path.
            if (!blocksUnanswered(service, request.method === 'CONNECT' ? undefined : url?.pathname)) return false;
            stats.get(service.id)!.blockedCount += 1;
            if (url) assignUnanswered(service.id, request.method, url);
            return true;
        },
        answerRequest(request: Request): Decision {
            const service = originDecision(request.address);
            if (!service || service.mode === 'passThrough') return { kind: 'pass' };
            const counts = stats.get(service.id)!;
            if (service.mode === 'block') {
                counts.blockedCount += 1;
                return { kind: 'block' };
            }
            const url = new URL(request.address);
            const { exact, masked } = sequences.get(service.id)!;
            const select = (method: string) => {
                const exactQuery = exact.get(JSON.stringify([method, url.pathname, url.search.slice(1)]));
                if (exactQuery) return exactQuery;
                const patterns = masked.get(JSON.stringify([method, url.pathname]));
                if (patterns) {
                    const pairs = sortedQueryPairs(url.searchParams);
                    for (const { query, sequence } of patterns.values()) {
                        if (query.length === pairs.length && query.every(([name, value], index) =>
                            name === pairs[index]?.[0] && (value === null || value === pairs[index]?.[1]))) return sequence;
                    }
                }
                return exact.get(JSON.stringify([method, url.pathname, null]));
            };
            const sequence = select(request.method);
            if (sequence) {
                counts.answeredCount += 1;
                const answer = sequence.answers[sequence.index]!;
                sequence.index = Math.min(sequence.index + 1, sequence.answers.length - 1);
                return { kind: 'answer', answer };
            }
            const headers = new Map(Object.entries(request.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]));
            const origin = headers.get('origin');
            const preflightMethod = headers.get(BROWSER_CORS_PREFLIGHT_METHOD_HEADER);
            const preflightHeaders = headers.get('access-control-request-headers');
            if (request.method === 'OPTIONS' && typeof origin === 'string' && !/[\r\n]/.test(origin)
                && typeof preflightMethod === 'string' && token.test(preflightMethod) && select(preflightMethod)
                && (preflightHeaders === undefined || (typeof preflightHeaders === 'string'
                    && preflightHeaders.split(',').every(header => token.test(header.trim()))))) {
                const answer = select(preflightMethod)!.answers[0]!;
                const cors = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => /^access-control-/i.test(name)));
                counts.answeredCount += 1;
                return { kind: 'answer', answer: { method: 'OPTIONS', path: url.pathname, status: 204, headers: {
                    'access-control-allow-origin': origin,
                    'access-control-allow-methods': preflightMethod,
                    ...(typeof preflightHeaders === 'string' ? { 'access-control-allow-headers': preflightHeaders } : {}),
                    ...cors,
                } } };
            }
            if (!blocksUnanswered(service, url.pathname)) return { kind: 'pass' };
            counts.blockedCount += 1;
            assignUnanswered(service.id, request.method, url);
            return { kind: 'block' };
        },
    };
}

export type PreparedBrowserRequests = ReturnType<typeof createPreparedBrowserRequests>;
