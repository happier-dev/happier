import type { AnalyticsClient, AnalyticsVersionContext, AnalyticsVersionOutcome } from './index.js';
import { ANALYTICS_DIRECT_SOURCE_KEY, browserReferrerHost, readPageviewAttribution, sanitizeAnalyticsCampaignLabel, type AnalyticsCampaignKey } from './attribution.js';

type Consent = 'allowed' | 'refused' | 'unknown';
type Pin = Readonly<{
    testId: string;
    visitorId: string;
    versionId: string;
    allocationRevision: number;
    untilMs: number | null;
    round?: number;
}>;
type Assignment = Pin & Readonly<{ round: number }>;
type Value =
    | Readonly<{ kind: 'branch'; name: string }>
    | Readonly<{ kind: 'text'; text: string }>
    | Readonly<{ kind: 'number'; number: number }>
    | Readonly<{ kind: 'page'; address: string }>;
export type DeploymentVersionAnswer = Readonly<{
    visitorId?: string;
    versions: readonly Readonly<{
        key: string; revision: number; versionId: string; value: Value; assignment?: Assignment; retainedPin?: Pin;
    }>[];
}>;
type VisitorFacts = Readonly<{ device?: 'phones' | 'computers'; source?: string; campaign?: string }>;

type Visit = Readonly<{
    path: string;
    consent: Consent;
    /** Reuse the same object for consent updates during hydration. Omit it or use a new object for navigation. */
    view?: object;
    /** Server callers can provide the browser's user agent and the attribution for this visit. */
    userAgent?: string;
    referrer?: string;
    /** On the app server, use facts.source = ANALYTICS_DIRECT_SOURCE_KEY to explicitly assert a direct entry. */
    facts?: VisitorFacts;
    pins?: readonly Pin[];
    visitorId?: string;
    signal?: AbortSignal;
}>;

export type DeploymentVersionAudience = Readonly<{
    personId?: string;
    groups?: readonly Readonly<{ id: string; name: string }>[];
}>;

type Transport = Readonly<{ endpoint: string; fetch?: typeof globalThis.fetch }>;
type AnswerRequest = Readonly<{ path: string; consent: Consent; visitorId?: string; pins: readonly Pin[]; facts?: VisitorFacts; teamProof?: string }>;

async function requestAnswer(options: Transport, visit: Visit, body: AnswerRequest,
    trusted?: { authorization: string; audience: DeploymentVersionAudience }): Promise<DeploymentVersionAnswer | undefined> {
    try {
        const response = await (options.fetch ?? globalThis.fetch)(options.endpoint, {
            method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error', signal: visit.signal,
            headers: trusted
                ? { 'content-type': 'application/json', authorization: trusted.authorization,
                    ...(visit.userAgent ? { 'user-agent': visit.userAgent } : {}) }
                : { 'content-type': 'text/plain' },
            body: JSON.stringify(trusted ? { ...body, audience: trusted.audience } : body),
        });
        if (!response.ok || response.redirected || visit.signal?.aborted) return undefined;
        return readAnswer(await response.json());
    } catch {
        return undefined;
    }
}

/** Use per page request from the app server. Pass only the returned answer to the browser. */
export function createServerDeploymentVersions(options: Transport & Readonly<{ authorization: string }>) {
    return {
        load(visit: Visit, audience: DeploymentVersionAudience) {
            if (visit.signal?.aborted) return Promise.resolve(undefined);
            const allow = visit.consent === 'allowed';
            const { pathname, campaign } = readPageviewAttribution(visit.path, undefined, allow);
            const facts = {
                ...(visit.facts?.device && { device: visit.facts.device }),
                ...(allow && campaignFacts(campaign, visit.facts, visit.referrer)),
            };
            return requestAnswer(options, visit, {
                path: pathname ?? visit.path, consent: visit.consent,
                ...(Object.keys(facts).length ? { facts } : {}),
                ...(allow && visit.visitorId ? { visitorId: visit.visitorId } : {}),
                pins: allow ? visit.pins ?? [] : [],
            }, { authorization: options.authorization, audience });
        },
    };
}

function campaignFacts(campaign?: Partial<Record<AnalyticsCampaignKey, string>>, facts?: Readonly<Record<string, unknown>>, referrer?: string) {
    const host = facts?.source === ANALYTICS_DIRECT_SOURCE_KEY ? ANALYTICS_DIRECT_SOURCE_KEY
        : browserReferrerHost(typeof facts?.source === 'string' ? facts.source : referrer);
    const source = host && host.length <= 128 ? host : undefined;
    const label = sanitizeAnalyticsCampaignLabel(facts?.campaign) ?? campaign?.utm_campaign;
    return { ...(source && { source }), ...(label && { campaign: label }) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyFields(value: unknown, fields: readonly string[]): value is Record<string, unknown> {
    return isRecord(value) && Object.keys(value).every(key => fields.includes(key));
}

function isIdentifier(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0;
}

function isPositiveInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isValue(value: unknown): value is Value {
    if (!isRecord(value)) return false;
    switch (value.kind) {
        case 'branch':
            return hasOnlyFields(value, ['kind', 'name']) && isIdentifier(value.name);
        case 'text':
            return hasOnlyFields(value, ['kind', 'text']) && typeof value.text === 'string';
        case 'number':
            return hasOnlyFields(value, ['kind', 'number']) && typeof value.number === 'number' && Number.isFinite(value.number);
        case 'page': {
            if (!hasOnlyFields(value, ['kind', 'address']) || typeof value.address !== 'string') return false;
            try {
                const { protocol } = new URL(value.address);
                return protocol === 'https:' || protocol === 'http:';
            } catch {
                return false;
            }
        }
        default:
            return false;
    }
}

function isPin(value: unknown): value is Pin {
    return hasOnlyFields(value, ['testId', 'visitorId', 'versionId', 'round', 'allocationRevision', 'untilMs'])
        && isIdentifier(value.testId) && isIdentifier(value.visitorId) && isIdentifier(value.versionId)
        && (value.round === undefined || isPositiveInteger(value.round)) && isPositiveInteger(value.allocationRevision)
        && (value.untilMs === null || value.untilMs === 0 || isPositiveInteger(value.untilMs));
}

type Version = DeploymentVersionAnswer['versions'][number];

function isVersion(value: unknown): value is Version {
    return hasOnlyFields(value, ['key', 'revision', 'versionId', 'value', 'assignment', 'retainedPin'])
        && isIdentifier(value.key) && isPositiveInteger(value.revision) && isIdentifier(value.versionId) && isValue(value.value)
        && (value.assignment === undefined || (value.retainedPin === undefined && isPin(value.assignment) && value.assignment.round !== undefined))
        && (value.retainedPin === undefined || isPin(value.retainedPin));
}

/** The standalone browser client accepts the Home's public V1 answer at its network and hydration boundaries. */
function readAnswer(value: unknown): DeploymentVersionAnswer | undefined {
    if (!hasOnlyFields(value, ['visitorId', 'versions']) || !Array.isArray(value.versions)
        || !value.versions.every(isVersion) || (value.visitorId !== undefined && !isIdentifier(value.visitorId))) return undefined;
    return { ...(value.visitorId !== undefined ? { visitorId: value.visitorId } : {}), versions: value.versions };
}

function pinIsLive(pin: Pin, nowMs: number): boolean {
    return pin.untilMs === null || pin.untilMs > nowMs;
}

function withoutExpiredVersions(answer: DeploymentVersionAnswer | undefined, nowMs: number): DeploymentVersionAnswer | undefined {
    if (!answer) return undefined;
    const versions = answer.versions.filter(version => {
        const pin = version.assignment ?? version.retainedPin;
        return !pin || pinIsLive(pin, nowMs);
    });
    return versions.length === answer.versions.length ? answer : { ...answer, versions };
}

function answerPins(answer: DeploymentVersionAnswer): Pin[] {
    return answer.versions.flatMap(({ assignment, retainedPin }) => {
        const pin = assignment ?? retainedPin;
        return pin ? [pin] : [];
    });
}

function nextPinExpiry(answer: DeploymentVersionAnswer | undefined): number {
    let next = Infinity;
    for (const { assignment, retainedPin } of answer?.versions ?? []) {
        const untilMs = (assignment ?? retainedPin)?.untilMs;
        if (untilMs != null && untilMs < next) next = untilMs;
    }
    return next;
}

function readValue(value: Value | undefined): string | number | undefined {
    switch (value?.kind) {
        case 'branch': return value.name;
        case 'text': return value.text;
        case 'number': return value.number;
        case 'page': return value.address;
        default: return undefined;
    }
}

// Keep the fragment name in sync with DEPLOYMENT_VERSION_ONLY_US_FRAGMENT_V1.
const onlyUsFragment = 'happier-only-us';

function createBrowserTeamProof(options: Transport) {
    const miss = { needsAnswer: false, resolve: async () => undefined };
    if (typeof window === 'undefined') return miss;
    let endpoint: URL;
    try {
        endpoint = new URL(options.endpoint, window.location.href);
    } catch {
        return miss;
    }
    if (!/^https?:$/.test(endpoint.protocol) || !endpoint.pathname.endsWith('/versions/answer')) return miss;
    const storageKey = `happier-only-us:${endpoint.origin}${endpoint.pathname}`;
    const address = new URL(window.location.href);
    const fragment = new URLSearchParams(address.hash.slice(1));
    const code = fragment.get(onlyUsFragment);
    let stored: string | undefined;
    try {
        if (code !== null) window.localStorage.removeItem(storageKey);
        else stored = window.localStorage.getItem(storageKey) ?? undefined;
    } catch {
        // A private browser may disable persistence.
    }
    if (code !== null) {
        address.hash = fragment.get('anchor') ?? '';
        window.history.replaceState(window.history.state, '', address.href);
    }
    async function exchange() {
        try {
            const url = new URL(endpoint);
            url.pathname = endpoint.pathname.replace(/\/answer$/, '/only-us/exchange');
            url.search = '';
            url.hash = '';
            const response = await (options.fetch ?? globalThis.fetch)(url.href, {
                method: 'POST', credentials: 'omit', cache: 'no-store', redirect: 'error',
                headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ code }),
            });
            if (!response.ok) return undefined;
            const claim: unknown = await response.json();
            if (typeof claim !== 'object' || claim === null || !('proof' in claim) || typeof claim.proof !== 'string') return undefined;
            try { window.localStorage.setItem(storageKey, claim.proof); } catch { /* use the proof for this page */ }
            return claim.proof;
        } catch {
            return undefined;
        }
    }
    let pending: Promise<string | undefined> | undefined;
    return {
        needsAnswer: code !== null || stored !== undefined,
        resolve: () => code === null ? Promise.resolve(stored) : pending ??= exchange(),
    };
}

export function createDeploymentVersions(options: Readonly<{
    endpoint: string;
    fetch?: typeof globalThis.fetch;
    initialAnswer?: DeploymentVersionAnswer;
    document?: Readonly<{ location: Pick<Location, 'origin' | 'pathname' | 'search'>; referrer: string }>;
    analytics?: Pick<AnalyticsClient, 'capture'>;
}>) {
    const storageKey = `happier-versions:${options.endpoint}`;
    const attributionKey = `${storageKey}:entry`;
    const page = options.document ?? globalThis.document;
    let entryFacts: ReturnType<typeof campaignFacts> | undefined;
    function rememberAttribution(allow: boolean, campaign?: Partial<Record<AnalyticsCampaignKey, string>>) {
        if (!allow) {
            entryFacts = undefined;
            try { globalThis.sessionStorage?.removeItem(attributionKey); } catch { /* Storage is optional. */ }
            return;
        }
        if (entryFacts !== undefined) return;
        const referrer = page?.referrer;
        let inside = false;
        if (referrer) {
            try { inside = new URL(referrer).origin === page?.location.origin; } catch { /* An invalid referrer is unknown. */ }
        }
        const navigation = globalThis.performance?.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
        const reloaded = navigation?.type === 'reload';
        const continuing = inside || reloaded || navigation?.type === 'back_forward';
        // A continuation is unknown until storage answers.
        const direct = referrer === '' && !continuing ? { source: ANALYTICS_DIRECT_SOURCE_KEY } : undefined;
        entryFacts = campaignFacts(campaign, direct, inside ? undefined : referrer);
        try {
            const storage = globalThis.sessionStorage;
            // A no-referrer link can still be part of the current tab's visit.
            if (continuing || (referrer === '' && !campaign?.utm_campaign)) {
                const saved: unknown = JSON.parse(storage?.getItem(attributionKey) ?? 'null');
                if (isRecord(saved)) entryFacts = campaignFacts(campaign, saved);
                // A reload keeps the page's referrer. With nothing saved, consent came after the page first opened.
                else if (reloaded && referrer === '') entryFacts = campaignFacts(campaign, { source: ANALYTICS_DIRECT_SOURCE_KEY });
            }
            if (Object.keys(entryFacts).length) storage?.setItem(attributionKey, JSON.stringify(entryFacts));
            else storage?.removeItem(attributionKey);
        } catch { /* The in-memory attribution still lasts across in-document navigation. */ }
    }
    const team = createBrowserTeamProof(options);
    let answer = team.needsAnswer ? undefined : readAnswer(options.initialAnswer);
    let expiresAt = nextPinExpiry(answer);
    let hydrated = answer !== undefined;
    let hydrationView: object | undefined;
    let currentVisit: Visit | undefined;
    let answeredVisit: Visit | undefined;
    let trackedAnswer = false;
    let cachedAnswer: DeploymentVersionAnswer | undefined;
    let cachedContext: AnalyticsVersionContext[] = [];
    function readStored(nowMs: number): { visitorId?: string; pins?: Pin[] } {
        let saved: unknown;
        try {
            const raw = globalThis.localStorage?.getItem(storageKey);
            if (raw) saved = JSON.parse(raw);
        } catch {
            return {};
        }
        if (!isRecord(saved) || !isIdentifier(saved.visitorId)) return {};
        const visitorId = saved.visitorId;
        if (!Array.isArray(saved.pins)) return { visitorId };
        const pins = saved.pins.filter(pin => isPin(pin) && pinIsLive(pin, nowMs));
        if (pins.length !== saved.pins.length) {
            try {
                globalThis.localStorage?.setItem(storageKey, JSON.stringify({ visitorId, pins }));
            } catch {
                // Use the live pins for this page even if storage is unavailable.
            }
        }
        return { visitorId, pins };
    }
    function remember(allow: boolean) {
        try {
            if (allow && answer?.visitorId) {
                globalThis.localStorage?.setItem(storageKey, JSON.stringify({
                    visitorId: answer.visitorId, pins: answerPins(answer),
                }));
            } else if (!allow) globalThis.localStorage?.removeItem(storageKey);
        } catch {
            // Access to local storage is optional, including in browsers.
        }
    }
    function expireAnswer() {
        if (expiresAt === Infinity) return;
        const nowMs = Date.now();
        if (nowMs < expiresAt) return;
        answer = withoutExpiredVersions(answer, nowMs);
        expiresAt = nextPinExpiry(answer);
        readStored(nowMs);
    }
    function setAnswer(result: DeploymentVersionAnswer | undefined, visit: Visit, allow: boolean) {
        answer = withoutExpiredVersions(result, Date.now());
        expiresAt = nextPinExpiry(answer);
        if (trackedAnswer !== allow) cachedAnswer = undefined;
        answeredVisit = visit;
        trackedAnswer = allow;
        remember(allow);
        return answer;
    }

    function readVersionContext(): readonly AnalyticsVersionContext[] {
        expireAnswer();
        if (!answer || answeredVisit !== currentVisit || currentVisit?.signal?.aborted) return [];
        if (answer !== cachedAnswer) {
            cachedAnswer = answer;
            const visitorId = trackedAnswer ? answer.visitorId : undefined;
            cachedContext = answer.versions.map<AnalyticsVersionContext>(({ key, revision, versionId, assignment, retainedPin }) => {
                const pin = assignment ?? retainedPin;
                if (trackedAnswer && pin?.round !== undefined && pin.versionId === versionId) {
                    return { kind: 'test', testId: pin.testId, round: pin.round, allocationRevision: pin.allocationRevision,
                        visitorId: pin.visitorId, version: versionId };
                }
                const flag = { kind: 'flag' as const, key, revision, version: versionId };
                return visitorId ? { ...flag, visitorId, outcome: 'assigned' } : flag;
            });
        }
        return cachedContext;
    }
    return {
        readVersionContext,
        /** Report the result of applying the current choice. Loading or looking up a choice does not report a display. */
        reportOutcome(key: string, outcome: AnalyticsVersionOutcome) {
            if (!options.analytics || !trackedAnswer) return;
            const context = readVersionContext();
            const targetIndex = answer?.versions.findIndex(version => version.key === key) ?? -1;
            const target = context[targetIndex];
            if (!target?.visitorId) return;
            options.analytics.capture('$version', undefined, {
                versionContext: context.map((entry, index) => index === targetIndex ? { ...target, outcome } : entry),
            });
        },
        clearVisitor() {
            answer = undefined;
            expiresAt = Infinity;
            hydrated = false;
            currentVisit = undefined;
            answeredVisit = undefined;
            cachedAnswer = undefined;
            cachedContext = [];
            trackedAnswer = false;
            rememberAttribution(false);
            remember(false);
        },
        async load(visit: Visit): Promise<DeploymentVersionAnswer | undefined> {
            currentVisit = visit;
            if (visit.signal?.aborted) return undefined;
            const teamProof = team.needsAnswer ? await team.resolve() : undefined;
            if (currentVisit !== visit || visit.signal?.aborted) return undefined;
            const allow = visit.consent === 'allowed' && !teamProof;
            const { pathname, campaign } = readPageviewAttribution(visit.path, page?.location, allow && entryFacts === undefined);
            rememberAttribution(allow, campaign);
            const ordinaryAnswer = !answer?.visitorId && !answer?.versions.some(version => version.assignment || version.retainedPin);
            const sameHydrationView = visit.view !== undefined && visit.view === hydrationView;
            if ((hydrated || sameHydrationView) && (allow || ordinaryAnswer) && !visit.signal?.aborted) {
                if (hydrated) hydrationView = visit.view;
                hydrated = false;
                return setAnswer(answer, visit, allow);
            }
            hydrated = false;
            hydrationView = undefined;
            const nowMs = Date.now();
            const previous = withoutExpiredVersions(answer, nowMs);
            answer = undefined;
            expiresAt = Infinity;
            if (!allow) remember(allow);
            if (visit.signal?.aborted) return undefined;
            const stored = allow ? readStored(nowMs) : {};
            const previousPins = previous && answerPins(previous);
            const result = await requestAnswer(options, visit, {
                path: pathname ?? visit.path, consent: teamProof ? 'refused' : visit.consent,
                ...(entryFacts && Object.keys(entryFacts).length ? { facts: entryFacts } : {}),
                ...(teamProof ? { teamProof } : {}),
                visitorId: allow ? visit.visitorId ?? previous?.visitorId ?? stored.visitorId : undefined,
                pins: allow ? visit.pins ?? previousPins ?? stored.pins ?? [] : [],
            });
            if (currentVisit !== visit || visit.signal?.aborted || !result) return undefined;
            return setAnswer(result, visit, allow);
        },
        variant<T>(key: string, original?: T): string | number | T | undefined {
            expireAnswer();
            if (currentVisit?.signal?.aborted) return original;
            return readValue(answer?.versions.find(version => version.key === key)?.value) ?? original;
        },
    };
}
