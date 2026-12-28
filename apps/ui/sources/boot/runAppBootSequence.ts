import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { isSyncRuntimeLoading, whenSyncRuntimeReady } from '@/sync/sync';

export type AppBootReadyState = Readonly<{
    credentials: AuthCredentials | null;
    authenticatedDisplay?: true;
}>;

export type AppBootPhase = 'session-drafts' | 'credentials' | 'crypto' | 'translations' | 'ready';

/** Only a debug desktop launched with its explicit QA observer installs this sink. */
export function reportDesktopAppBootPhase(phase: AppBootPhase): void {
    const observer = (globalThis as typeof globalThis & {
        __HAPPIER_DESKTOP_BOOT_OBSERVER__?: { setPhase: (phase: AppBootPhase) => void };
    }).__HAPPIER_DESKTOP_BOOT_OBSERVER__;
    observer?.setPhase(phase);
}

type ReadBootCredential = () => AuthCredentials | null;
export type ReceivePreparedBootCredential = (readCurrent: ReadBootCredential) => void;

export type AppBootSequence = Readonly<{
    context?: 'app' | 'embed' | 'presenter' | 'demo';
    loadFonts: () => Promise<unknown>;
    sodiumReady: PromiseLike<unknown>;
    resolveCredentials: (receivePrepared: ReceivePreparedBootCredential) => Promise<AuthCredentials | null>;
    /**
     * Retires plaintext warm-cache bytes older builds left behind and resolves the cache's at-rest
     * key. Returning native launches wait before synchronous hydration can read the cache.
     */
    prepareWarmCache: () => Promise<unknown>;
    waitForWarmCache?: boolean;
    /** Browser projection bytes are Account-qualified once the boot credential is known. */
    prepareCredentialWarmCache?: (credentials: AuthCredentials) => void;
    /** Authoritative user input must be loaded before any synchronous reader can mount. */
    prepareSessionDrafts: () => Promise<void>;
    /** Loads the selected locale and English fallback after local Account settings are restored. */
    prepareTranslations: () => Promise<void>;
    /**
     * `null` when this host must not restore sync (the desktop activity overlay window renders
     * against the already-running main window's sync).
     *
     * Contract: the call publishes the local restore phase (warm cache -> store) synchronously
     * before it returns; the returned promise is the transport phase (carrier, socket, bootstrap),
     * which first paint never waits for.
     */
    restoreSync: ((credentials: AuthCredentials) => Promise<unknown>) | null;
    onAuthResolved?: (accountRestored: boolean) => void;
    onReady: (state: AppBootReadyState) => void;
    onPhase?: (phase: AppBootPhase) => void;
}>;

const readSignedOut: ReadBootCredential = () => null;

function start<T>(operation: () => Promise<T>): Promise<T> {
    try {
        return operation();
    } catch (error) {
        return Promise.reject(error);
    }
}

/**
 * Starts restore: its local phase has run when this returns, its transport phase continues in the
 * background. A transport failure keeps the app usable; the connection owner's retry path recovers.
 */
function startSyncRestore(sequence: AppBootSequence, credentials: AuthCredentials): void {
    if (!sequence.restoreSync) return;
    start(() => sequence.restoreSync!(credentials)).catch((error: unknown) => {
        // A developer diagnostic: startup continues and sync recovers through its own owner. Expo turns console.error
        // into a raw on-screen toast, which is never a person's error state (the fireAndForget rule).
        console.info('Failed to restore sync during init, continuing startup:', error);
    });
}

/**
 * Owns everything that gates the app's first paint.
 *
 * Fonts, the libsodium runtime and the credential read start together. Optional fonts never gate
 * first paint: the platform fallback is usable while registration continues. Account authority
 * comes from the credential read, never from how long the read takes.
 *
 * Native returning boots settle cache preparation in parallel with credentials before the
 * synchronous local restore reads the encrypted cache. A failed preparation allows a cold boot.
 * The transport phase (an Iroh carrier, the socket, bootstrap) stays in the background. The connection
 * owner serializes any switch or retry behind that phase.
 */
export async function runAppBootSequence(sequence: AppBootSequence): Promise<void> {
    // Independent preparation starts together.
    void start(sequence.loadFonts).then(
        () => {},
        (error: unknown) => {
            // Font loading failures should not brick startup.
            console.info('Font loading unavailable, using platform fallback:', error);
        },
    );
    if (sequence.context === 'embed') {
        // The bridge is the credential authority in this realm. No persisted app state belongs
        // to the frame, including drafts or a warm cache from another signed-in Account.
        sequence.onPhase?.('crypto');
        await Promise.resolve(sequence.sodiumReady);
        sequence.onPhase?.('translations');
        await start(sequence.prepareTranslations);
        sequence.onPhase?.('ready');
        sequence.onReady({ credentials: null });
        return;
    }
    // Mandatory prerequisites start together with credential resolution and warm-cache preparation.
    // Neither IndexedDB draft scanning nor crypto initialization may delay credential-resolved restore
    // or translation loading, while failures in either still abort boot before first paint.
    let prerequisiteFailed = false;
    const draftsPrepared = start(sequence.prepareSessionDrafts).catch((error: unknown) => {
        prerequisiteFailed = true;
        throw error;
    });
    const sodiumReady = Promise.resolve(sequence.sodiumReady).catch((error: unknown) => {
        prerequisiteFailed = true;
        sequence.onPhase?.('crypto');
        throw error;
    });
    // Attach early rejection handlers so a fast failure never triggers an unhandled rejection
    // while the other parallel boot legs settle.
    void draftsPrepared.catch(() => {});
    void sodiumReady.catch(() => {});

    // Thin desktop presenters dispatch Account work to the main realm. Reading its
    // credential here enters the Home mutation lock and can prevent the presenter
    // from mounting while another realm holds that lock.
    let readPrepared: ReadBootCredential | undefined;
    const credentialsResolved: Promise<ReadBootCredential> = (sequence.context === 'presenter' || sequence.context === 'demo')
        ? Promise.resolve(readSignedOut)
        : start(() => sequence.resolveCredentials(readCurrent => { readPrepared = readCurrent; })).then(
            (credentials) => credentials ? readPrepared ?? (() => credentials) : readSignedOut,
            (error: unknown) => {
                console.error('Failed to resolve credentials during init, continuing startup:', error);
                // A rejected read is a definitive answer for this boot.
                return readSignedOut;
            },
        ).then(readCurrent => {
            sequence.onAuthResolved?.(readCurrent() !== null);
            return readCurrent;
        });
    const warmCachePrepared = sequence.context !== 'presenter' && sequence.context !== 'demo'
        ? start(sequence.prepareWarmCache).catch(() => {
            console.info('[warm-cache] Preparation failed; continuing with a cold restore.');
        })
        : undefined;

    sequence.onPhase?.('credentials');
    // Strictly gate credential-dependent restore on credentialsResolved, then overlap
    // local restore + translations with pending draft storage and crypto readiness.
    const authAndTranslations = (async () => {
        const readCurrent = await credentialsResolved;
        if (prerequisiteFailed) return readCurrent;
        if (readCurrent()) {
            if (sequence.waitForWarmCache) await warmCachePrepared;
            if (prerequisiteFailed) return readCurrent;
            const credentials = readCurrent();
            if (credentials) {
                sequence.prepareCredentialWarmCache?.(credentials);
                startSyncRestore(sequence, credentials);
            }
        }
        if (prerequisiteFailed) return readCurrent;
        sequence.onPhase?.('translations');
        await start(sequence.prepareTranslations);
        return readCurrent;
    })();

    const syncRuntimeReady = sequence.restoreSync !== null && isSyncRuntimeLoading()
        ? whenSyncRuntimeReady()
        : undefined;

    const [readCurrent] = await Promise.all([
        authAndTranslations,
        draftsPrepared,
        sodiumReady,
        ...(syncRuntimeReady ? [syncRuntimeReady] : []),
    ]);

    sequence.onPhase?.('ready');
    sequence.onReady(sequence.context === 'demo'
        ? { credentials: null, authenticatedDisplay: true }
        : { credentials: readCurrent() });
}
