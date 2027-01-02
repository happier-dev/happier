/**
 * Product analytics for docs.happier.dev.
 *
 * This is the marketing site's analytics module (apps/website/src/analytics)
 * reduced to what a documentation site needs, and it keeps every one of that
 * module's promises. Read the long header there for the reasoning; the short
 * version, because the privacy policy now states all of it as fact:
 *
 *   - cookieless_mode: 'always'. No cookie, no stored visitor id, no profile
 *     that survives a page load. This is what lets the policy say the sites set
 *     nothing on your device except your own refusal.
 *   - Global Privacy Control is checked BEFORE init, so a browser that refuses
 *     is never even loaded into.
 *   - api_host is a path on this origin. The `/ingest` route handler forwards to
 *     PostHog EU, so the page makes no third-party request.
 *   - No session recording, no surveys, no autocapture, no feature-flag round
 *     trip. A docs page has nothing behind a flag and nothing worth replaying.
 *
 * REGION IS A COMPILE-TIME CONSTANT. PostHog Cloud US and EU are separate
 * deployments and a key from one is not valid in the other; posting to the wrong
 * host loses the event silently. Project 129992 is EU. apps/ui shipped with a US
 * fallback for exactly this reason and lost data until it was corrected.
 */
import type { PostHog } from 'posthog-js';

/** First-party path, proxied to PostHog EU by src/app/ingest/[...path]/route.ts. */
export const INGEST_PATH = '/ingest';

/** PostHog app host, so "open in PostHog" links and the toolbar resolve. */
export const UI_ORIGIN = 'https://eu.posthog.com';

/**
 * Stamped on every event so happier.dev, docs.*, guides.* and app.* can share
 * one project and still be told apart, without sharing an identity.
 */
export const SITE = 'docs.happier.dev' as const;

/** The visitor's refusal. The only key this site ever writes. */
export const OPT_OUT_STORAGE_KEY = 'happier:analytics';

const POSTHOG_KEY = process.env.NEXT_PUBLIC_POSTHOG_KEY ?? '';

let client: PostHog | null = null;
let started = false;
let pendingStart: Promise<void> | undefined;
let unsavedOptOut = false;

export type AnalyticsStatus =
    | 'loading'
    | 'active'
    | 'opted-out'
    | 'browser-refused'
    | 'unavailable';

let status: AnalyticsStatus = 'loading';
const statusListeners = new Set<() => void>();

function setAnalyticsStatus(next: AnalyticsStatus): void {
    if (status === next) return;
    status = next;
    for (const listener of statusListeners) listener();
}

export function getAnalyticsStatus(): AnalyticsStatus {
    return status;
}

export function subscribeAnalyticsStatus(listener: () => void): () => void {
    statusListeners.add(listener);
    return () => statusListeners.delete(listener);
}

/**
 * `navigator.globalPrivacyControl` ONLY, deliberately — `doNotTrack` used to be
 * checked here too and is not any more.
 *
 * GPC is a recognised opt-out under CCPA/CPRA, Colorado and Connecticut, and
 * Brave and DuckDuckGo send it by default. DNT binds nobody: the W3C
 * discontinued the spec in 2019, Safari removed the property outright the same
 * year (it had become a fingerprinting vector), and Firefox has retired its
 * checkbox in favour of GPC. Honouring it only dropped traffic — skewed towards
 * the privacy-minded developers these docs are written for.
 */
function browserRefuses(): boolean {
    if (typeof navigator === 'undefined') return true;
    const nav = navigator as Navigator & { globalPrivacyControl?: boolean };
    return nav.globalPrivacyControl === true;
}

/** Reads the visitor's stored refusal, keeping a refusal in this tab when storage fails. */
export function readOptOut(): boolean {
    if (unsavedOptOut) return true;
    try {
        return window.localStorage.getItem(OPT_OUT_STORAGE_KEY) === 'off';
    } catch {
        return status === 'opted-out';
    }
}

export function isAnalyticsActive(): boolean {
    return status === 'active';
}

function captureBlockStatus(): Extract<AnalyticsStatus, 'opted-out' | 'browser-refused'> | null {
    if (browserRefuses()) return 'browser-refused';
    if (readOptOut()) return 'opted-out';
    return null;
}

/**
 * Turn analytics off, now and for future visits.
 *
 * `opt_out_capturing()` is a no-op under cookieless_mode, so the kill switch is
 * a `before_send` that drops every event before it is queued.
 */
export function optOut(): void {
    try {
        window.localStorage.setItem(OPT_OUT_STORAGE_KEY, 'off');
        unsavedOptOut = false;
    } catch {
        unsavedOptOut = true;
    }
    client?.set_config({ before_send: () => null });
    setAnalyticsStatus('opted-out');
}

function reconcileCaptureChoice(): void {
    const blocked = captureBlockStatus();
    if (blocked) {
        if (status !== blocked) {
            client?.set_config({ before_send: () => null });
            setAnalyticsStatus(blocked);
        }
    } else if (client && started) {
        if (status !== 'active') {
            // PostHog skips undefined config updates, so replace the drop hook with an empty list.
            client.set_config({ before_send: [] });
            setAnalyticsStatus('active');
        }
    } else {
        void start();
    }
}

function onStoredChoiceChanged(event: StorageEvent): void {
    if (event.key === OPT_OUT_STORAGE_KEY || event.key === null) reconcileCaptureChoice();
}

function onPageRestored(event: PageTransitionEvent): void {
    if (event.persisted) reconcileCaptureChoice();
}

export function optIn(): void {
    unsavedOptOut = false;
    try {
        window.localStorage.removeItem(OPT_OUT_STORAGE_KEY);
    } catch {
        /* ignore */
    }
    // An explicit choice can replace the in-memory refusal if storage is unavailable.
    if (status === 'opted-out') setAnalyticsStatus('loading');
    reconcileCaptureChoice();
}

/** Boots PostHog once, lazily. Safe to call on every navigation. */
export function start(): Promise<void> {
    if (pendingStart) return pendingStart;
    if (started || typeof window === 'undefined') return Promise.resolve();
    window.addEventListener('storage', onStoredChoiceChanged);
    window.addEventListener('pageshow', onPageRestored);
    const blocked = captureBlockStatus();
    if (blocked) {
        setAnalyticsStatus(blocked);
        return Promise.resolve();
    }
    if (!POSTHOG_KEY) {
        setAnalyticsStatus('unavailable');
        console.error('[analytics] NEXT_PUBLIC_POSTHOG_KEY is not set — docs analytics are unavailable.');
        return Promise.resolve();
    }
    pendingStart = initialize().finally(() => { pendingStart = undefined; });
    setAnalyticsStatus('loading');
    return pendingStart;
}

async function initialize(): Promise<void> {
    try {
        const { default: posthog } = await import('posthog-js');
        // The visitor may have opted out while the chunk was loading.
        const delayedBlock = captureBlockStatus();
        if (delayedBlock) {
            setAnalyticsStatus(delayedBlock);
            return;
        }
        client = posthog;
        posthog.init(POSTHOG_KEY, {
            api_host: INGEST_PATH,
            ui_host: UI_ORIGIN,

            cookieless_mode: 'always',
            persistence: 'memory',
            person_profiles: 'never',

            defaults: '2026-06-25',
            autocapture: false,
            rageclick: false,
            // Handled by capturePageview() below. The App Router changes the URL
            // without a document load, and an implicit history hook is one more
            // behaviour to verify per posthog-js upgrade; an explicit call on
            // pathname change is the same data and reads as what it is.
            capture_pageview: false,
            capture_pageleave: true,
            capture_dead_clicks: false,
            capture_exceptions: false,
            capture_performance: { web_vitals: true, network_timing: false },
            mask_personal_data_properties: true,

            disable_session_recording: true,
            disable_surveys: true,
            disable_web_experiments: true,
            advanced_disable_feature_flags: true,
            advanced_disable_flags: true,
            disable_external_dependency_loading: true,

            loaded: () => {
                started = true;
                setAnalyticsStatus('active');
            },
        });
        posthog.register({ site: SITE });
        started = true;
        setAnalyticsStatus('active');
    } catch (error: unknown) {
        setAnalyticsStatus('unavailable');
        console.error('[analytics] failed to load PostHog', error);
    }
}

/** One `$pageview` per route. Called by the client component on pathname change. */
export function capturePageview(): void {
    if (!client || status !== 'active') return;
    client.capture('$pageview', { site: SITE });
}
