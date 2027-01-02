import { isPortableRelativePath } from '../../filesystem/portablePathSegment.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BROWSER_CORS_PREFLIGHT_METHOD_HEADER = 'access-control-request-method';

export function isBrowserCorsPreflight(method: string, headerNames: readonly string[]): boolean {
    return method === 'OPTIONS' && headerNames.some(name => name.toLowerCase() === BROWSER_CORS_PREFLIGHT_METHOD_HEADER);
}

const IdSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const MethodSchema = lazyZodSchema(() => z.string().check(z.regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/)));
const HeaderValueSchema = lazyZodSchema(() => z.string().check(z.regex(/^[^\0\r\n]*$/)));

type RequestOrigin = { scheme: string; hostname: string; port: string; subdomains: boolean };

function parseOrigin(value: string, pattern: boolean): RequestOrigin | undefined {
    try {
        const subdomains = pattern && /^https?:\/\/\*\./i.test(value);
        const url = new URL(subdomains ? value.replace('://*.', '://') : value);
        const scheme = url.protocol === 'ws:' ? 'http:' : url.protocol === 'wss:' ? 'https:' : url.protocol;
        if (scheme !== 'http:' && scheme !== 'https:') return;
        if (pattern && (!/^https?:\/\/[^/?#\\]+$/i.test(value) || url.pathname !== '/' || url.username || url.password)) return;
        if (url.hostname.includes('*') || (subdomains && url.hostname.startsWith('['))) return;
        return { scheme, hostname: url.hostname.replace(/\.$/, ''), port: url.port, subdomains };
    } catch {
        return;
    }
}

function matchesOrigin(pattern: RequestOrigin, address: RequestOrigin): boolean {
    return pattern.scheme === address.scheme && pattern.port === address.port && (
        pattern.subdomains ? address.hostname.endsWith('.' + pattern.hostname) : address.hostname === pattern.hostname
    );
}

function overlapsOrigin(a: RequestOrigin, b: RequestOrigin): boolean {
    return matchesOrigin(a, b) || matchesOrigin(b, a)
        || (a.subdomains && b.subdomains && a.scheme === b.scheme && a.port === b.port && a.hostname === b.hostname);
}

export const BrowserPreparedAnswerV1Schema = lazyZodSchema(() => z.strictObject({
    method: MethodSchema,
    path: z.string().check(z.regex(/^\/[^?#]*$/)),
    query: z.optional(z.string()),
    status: z.number().check(z.int(), z.minimum(200), z.maximum(599)),
    headers: z.record(MethodSchema, HeaderValueSchema),
    body: z.optional(z.strictObject({ encoding: z.enum(['utf8', 'base64']), data: z.string() })),
}));
export type BrowserPreparedAnswerV1 = z.infer<typeof BrowserPreparedAnswerV1Schema>;

const BrowserFileAnswerRecordingV1Schema = lazyZodSchema(() => z.strictObject({
    file: z.string().check(z.refine(isPortableRelativePath)),
    expectedHash: z.union([z.literal('absent'), z.string().check(z.regex(/^[a-f0-9]{64}$/))]),
}));
export type BrowserFileAnswerRecordingV1 = z.infer<typeof BrowserFileAnswerRecordingV1Schema>;

const BrowserAnswerRecordingV1Schema = lazyZodSchema(() => z.union([
    BrowserFileAnswerRecordingV1Schema,
    z.strictObject({ destination: z.literal('suite') }),
]));
export type BrowserAnswerRecordingV1 = z.infer<typeof BrowserAnswerRecordingV1Schema>;

const BrowserRequestServiceV1Schema = lazyZodSchema(() => z.strictObject({
    id: IdSchema,
    name: IdSchema,
    origins: z.array(z.string()).check(z.minLength(1)),
    mode: z.enum(['answers', 'block', 'passThrough']),
    unanswered: z.optional(z.literal('pass')),
    answers: z.optional(z.array(BrowserPreparedAnswerV1Schema)),
    recordingFile: z.optional(z.string().check(z.refine(isPortableRelativePath))),
    record: z.optional(BrowserAnswerRecordingV1Schema),
}).check(z.superRefine((service, context) => {
    if (service.record !== undefined && service.mode !== 'passThrough') {
        context.addIssue({ code: 'custom', path: ['record'], message: 'Recording needs a live outside service' });
    }
    if (service.unanswered !== undefined && service.mode !== 'answers') {
        context.addIssue({ code: 'custom', path: ['unanswered'], message: 'Unanswered requests can pass only in answers mode' });
    }
})));
export type BrowserRequestServiceV1 = z.infer<typeof BrowserRequestServiceV1Schema>;

export const BrowserRequestRulesV1Schema = lazyZodSchema(() => z.strictObject({
    v: z.literal(1),
    services: z.array(BrowserRequestServiceV1Schema),
}).check(z.superRefine((rules, context) => {
    const ids = new Set<string>();
    const origins: { origin: RequestOrigin; serviceId: string }[] = [];
    let recordsService = false;
    for (const [serviceIndex, service] of rules.services.entries()) {
        if (service.record) {
            if (recordsService) context.addIssue({ code: 'custom', path: ['services', serviceIndex, 'record'],
                message: 'A Run records one outside service' });
            recordsService = true;
        }
        if (ids.has(service.id)) context.addIssue({ code: 'custom', path: ['services', serviceIndex, 'id'], message: 'Duplicate service id' });
        ids.add(service.id);
        for (const [index, raw] of service.origins.entries()) {
            const origin = parseOrigin(raw, true);
            if (!origin || origins.some(entry => entry.serviceId !== service.id && overlapsOrigin(entry.origin, origin))) {
                context.addIssue({ code: 'custom', path: ['services', serviceIndex, 'origins', index], message: 'Invalid or overlapping service origin' });
            } else {
                origins.push({ origin, serviceId: service.id });
            }
        }
    }
})));
export type BrowserRequestRulesV1 = z.infer<typeof BrowserRequestRulesV1Schema>;

/** A test's services replace the suite's services with the same id. */
export function mergeBrowserRequestRulesV1(
    suite: BrowserRequestRulesV1, own: BrowserRequestRulesV1 | null,
): BrowserRequestRulesV1 {
    if (!own) return suite;
    const overridden = new Set(own.services.map(service => service.id));
    return { v: 1, services: [...suite.services.filter(service => !overridden.has(service.id)), ...own.services] };
}

export function hasBrowserRequestRulesV1(rules: BrowserRequestRulesV1): boolean {
    return rules.services.some(service => service.mode !== 'passThrough' || service.record !== undefined);
}

/** Both Chromium's network boundary and paused requests consume this origin decision. */
export function compileBrowserRequestOriginDecisionV1(rules: BrowserRequestRulesV1): (url: string) => BrowserRequestServiceV1 | undefined {
    const origins = rules.services.flatMap(service => service.origins.flatMap(raw => {
        const origin = parseOrigin(raw, true);
        return origin ? [{ origin, service }] : [];
    }));
    return (url) => {
        const address = parseOrigin(url, false);
        return address && origins.find(entry => matchesOrigin(entry.origin, address))?.service;
    };
}

export const BrowserRequestRulesSetInputV1Schema = lazyZodSchema(() => z.strictObject({
    browserSessionId: IdSchema,
    rules: z.nullable(BrowserRequestRulesV1Schema),
    liveAnswers: z.optional(z.literal(true)),
}));
export const BrowserRequestRulesSetOutputV1Schema = lazyZodSchema(() => z.strictObject({ ok: z.literal(true), changed: z.optional(z.boolean()) }));
export const BrowserRequestRulesReadInputV1Schema = lazyZodSchema(() => z.strictObject({ browserSessionId: IdSchema }));

const BrowserUnansweredRequestV1Schema = lazyZodSchema(() => z.strictObject({
    serviceId: IdSchema,
    method: MethodSchema,
    address: z.string(),
}));
export type BrowserUnansweredRequestV1 = z.infer<typeof BrowserUnansweredRequestV1Schema>;

export const BrowserRequestRulesReadOutputV1Schema = lazyZodSchema(() => z.strictObject({
    services: z.array(z.strictObject({
        serviceId: IdSchema,
        mode: BrowserRequestServiceV1Schema.shape.mode,
        answerCount: z.number().check(z.int(), z.nonnegative()),
        answeredCount: z.number().check(z.int(), z.nonnegative()),
        blockedCount: z.number().check(z.int(), z.nonnegative()),
    })),
    unanswered: z.array(BrowserUnansweredRequestV1Schema),
}));
