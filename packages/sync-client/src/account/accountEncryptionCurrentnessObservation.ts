import {
    AccountEncryptionCurrentnessResponseSchema,
    type AccountEncryptionCurrentnessResponse,
} from '@happier-dev/protocol/account/encryptionMode';
import {
    ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
    AccountModeDowngradeUnverifiedError,
    admitMachineRowPlainMode,
    admitReportedAccountMode,
    admitReportedSessionMode,
    isAccountModeDowngradeUnverifiedError,
    type AccountE2eeCustody,
} from './accountModeAdmission.js';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';

/** Socket identity is not an exact Account-sequence or Settings cursor witness. */
export type AccountEncryptionIdentity = Readonly<Omit<AccountEncryptionCurrentnessResponse, 'version' | 'settingsVersion' | 'accountScopedResealComplete'>>;

export function projectAccountEncryptionIdentity(currentness: AccountEncryptionCurrentnessResponse): AccountEncryptionIdentity {
    const { version: _version, settingsVersion: _settingsVersion, accountScopedResealComplete: _completed, ...identity } = currentness;
    return Object.freeze(identity);
}

export function sameAccountEncryptionIdentity(a: AccountEncryptionIdentity, b: AccountEncryptionIdentity): boolean {
    return a.mode === b.mode && a.updatedAt === b.updatedAt
        && a.signingKeyFingerprint === b.signingKeyFingerprint && a.contentKeyFingerprint === b.contentKeyFingerprint
        && a.rotatedContentKeyFingerprint === b.rotatedContentKeyFingerprint
        && a.pqEnrollmentAvailable === b.pqEnrollmentAvailable
        && a.accountScopedWriteV2At === b.accountScopedWriteV2At;
}

export {
    ACCOUNT_MODE_DOWNGRADE_UNVERIFIED,
    AccountModeDowngradeUnverifiedError,
    admitMachineRowPlainMode,
    admitReportedAccountMode,
    admitReportedSessionMode,
    isAccountModeDowngradeUnverifiedError,
    type AccountE2eeCustody,
};

/** Reader cancellation does not retire another holder's shared subscription. */
export function waitForAccountEncryptionObservation<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const detach = () => signal.removeEventListener('abort', abort);
        const abort = () => { detach(); reject(abortReason(signal)); };
        signal.addEventListener('abort', abort, { once: true });
        operation.then(value => { detach(); resolve(value); }, error => { detach(); reject(error); });
        if (signal.aborted) abort();
    });
}

// React Native's AbortSignal does not require the newer static any() or
// throwIfAborted() methods. Keep the common state on the portable event seam.
function abortReason(signal: AbortSignal): unknown {
    return signal.reason ?? Object.assign(new Error('Account observation reader cancelled'), { name: 'AbortError' });
}

function readPushedSettingsVersion(settings: unknown): number | undefined {
    if (!settings || typeof settings !== 'object' || !('version' in settings)) return undefined;
    const { version } = settings;
    return typeof version === 'number' && Number.isSafeInteger(version) && version >= 0 ? version : undefined;
}

/**
 * The portable state extracted from the requester Account observation. The
 * existing authenticated transport owns scope, credential admission and retry;
 * this owner adds no socket, timer, polling cadence or authorization cache.
 */
export function createAccountEncryptionCurrentnessObservation(options: Readonly<{
    accountId: string;
    /** Custody of the credential this observation is bound to, read at each decision. */
    accountE2eeCustody: () => AccountE2eeCustody;
    readFresh: (signal: AbortSignal) => Promise<AccountEncryptionCurrentnessResponse>;
    unavailable: () => Error;
}>) {
    let fact: Readonly<{ witness: AccountEncryptionCurrentnessResponse; identity: AccountEncryptionIdentity }> | null = null;
    let connected = false;
    let disposed = false;
    let lifetime = new AbortController();
    const retirement = new AbortController();
    let pending: Promise<void> | null = null;
    let readError: unknown = null;
    // A Settings push can overtake the in-flight bootstrap witness without changing encryption identity.
    let pushedSettingsVersion: number | undefined;
    const listeners = new Set<(witness: AccountEncryptionCurrentnessResponse | null) => void>();
    const publish = () => { for (const listener of listeners) listener(fact?.witness ?? null); };
    const invalidate = (announce = true) => {
        const hadFact = fact !== null;
        lifetime.abort();
        lifetime = new AbortController();
        fact = null;
        pending = null;
        readError = null;
        if (hadFact && announce) publish();
    };
    const hasTerminalReadFailure = () => readError !== null && typeof readError === 'object'
        && 'canTryAgain' in readError && readError.canTryAgain === false;
    const readFresh = async (captured: AbortController, afterRefusedPush = false) => {
        if (!afterRefusedPush && hasTerminalReadFailure()) throw readError;
        const next = await waitForAccountEncryptionObservation(options.readFresh(captured.signal), captured.signal);
        const witness = AccountEncryptionCurrentnessResponseSchema.parse(next);
        admitReportedAccountMode({ reported: witness.mode, custody: options.accountE2eeCustody() });
        if (connected && !disposed && lifetime === captured) {
            const prior = fact;
            fact = { witness, identity: prior && sameAccountEncryptionIdentity(witness, prior.identity)
                ? prior.identity : projectAccountEncryptionIdentity(witness) };
            readError = null;
            if (prior?.identity !== fact.identity) publish();
        }
        return witness;
    };
    const refresh = () => {
        if (!connected || disposed || fact !== null || pending || hasTerminalReadFailure()) return;
        const captured = lifetime;
        readError = null;
        pending = readFresh(captured).then(() => undefined)
            .catch(error => { if (lifetime === captured) readError = error; })
            .finally(() => { if (lifetime === captured) pending = null; });
    };
    const readFact = async (signal?: AbortSignal) => {
        if (signal?.aborted) throw abortReason(signal);
        if (disposed) throw options.unavailable();
        if (connected && !fact && !pending) {
            // Let a socket witness already queued during acquisition satisfy
            // this demand before starting the shared HTTP fallback.
            await Promise.resolve();
            if (signal?.aborted) throw abortReason(signal);
            refresh();
        }
        // A reconnect can replace initialization while its retired read settles.
        // Borrow the replacement read rather than declaring its pending fact unavailable.
        while (pending) {
            const operation = waitForAccountEncryptionObservation(pending, retirement.signal);
            await (signal ? waitForAccountEncryptionObservation(operation, signal) : operation);
        }
        if (signal?.aborted) throw abortReason(signal);
        if (retirement.signal.aborted) throw abortReason(retirement.signal);
        if (!connected || !fact) throw readError ?? Object.assign(options.unavailable(), { retryable: true });
        return fact;
    };
    const receiveWitness = (next: AccountEncryptionCurrentnessResponse | null): boolean => {
        if (!connected || disposed) return false;
        if (next && fact && next.version < fact.witness.version) return false;
        if (next) {
            try {
                admitReportedAccountMode({ reported: next.mode, custody: options.accountE2eeCustody() });
            } catch (error) {
                // Settled like any non-retryable verdict until real invalidation. A push carries no statement of the
                // person's choice; the Home's answer to one fresh read does, and that read decides, also by its own failure.
                invalidate();
                readError = error;
                const captured = lifetime;
                pending = readFresh(captured, true).then(() => undefined)
                    .catch(failure => { if (lifetime === captured) readError = failure; })
                    .finally(() => { if (lifetime === captured) pending = null; });
                return true;
            }
        }
        if (next && fact && sameAccountEncryptionIdentity(next, fact.identity)) {
            // Cursor advances still fence stale pushes without retiring an
            // unchanged encryption identity or its consumers' live work.
            fact = { witness: next, identity: fact.identity };
            return false;
        }
        // A push retires the old HTTP lifetime before publishing its fact.
        const hadFact = fact !== null;
        invalidate(false);
        fact = next ? { witness: next, identity: projectAccountEncryptionIdentity(next) } : null;
        if (hadFact || fact) publish();
        return true;
    };
    return {
        /** Passive redacted facts; never refreshes or exposes Account identity/content. */
        getDiagnosticState: (): Readonly<{ connected: boolean; factPresent: boolean; pending: boolean; disposed: boolean }> =>
            ({ connected, factPresent: fact !== null, pending: pending !== null, disposed }),
        invalidate: () => invalidate(),
        connected(input?: Readonly<{ refresh?: boolean }>) {
            if (disposed) return;
            connected = true;
            pushedSettingsVersion = undefined;
            invalidate();
            if (input?.refresh !== false) refresh();
        },
        disconnected() { connected = false; pushedSettingsVersion = undefined; invalidate(); },
        update(raw: unknown): boolean {
            if (!connected || disposed) return false;
            // Route before validating the shared Account feed. The strict
            // container remains the boundary for every matching publication.
            const body = raw && typeof raw === 'object' && 'body' in raw ? raw.body : null;
            if (!body || typeof body !== 'object' || !('t' in body)) return false;
            const ownAccount = body.t === 'update-account' && 'id' in body && body.id === options.accountId;
            const hasEncryption = ownAccount && 'encryptionCurrentness' in body;
            if (body.t !== 'account-settings-changed'
                && !(ownAccount && ('settingsV2' in body || 'settings' in body || hasEncryption))) return false;
            const parsed = UpdateContainerSchema.safeParse(raw);
            if (!parsed.success) {
                if (!hasEncryption) return false;
                invalidate();
                return true;
            }
            const update = parsed.data.body;
            if (update.t === 'account-settings-changed') {
                // This hint is already scoped by the authenticated Account socket.
                pushedSettingsVersion = Math.max(pushedSettingsVersion ?? 0, update.settingsVersion);
                return false;
            }
            if (update.t !== 'update-account' || update.id !== options.accountId) return false;
            const version = readPushedSettingsVersion(update.settingsV2 ?? update.settings);
            if (version !== undefined) pushedSettingsVersion = Math.max(pushedSettingsVersion ?? 0, version);
            return hasEncryption ? receiveWitness(update.encryptionCurrentness ?? null) : false;
        },
        receiveWitness,
        subscribeWitness(listener: (witness: AccountEncryptionCurrentnessResponse | null) => void): () => void {
            listener(fact?.witness ?? null);
            if (!disposed) listeners.add(listener);
            return () => { listeners.delete(listener); };
        },
        isCurrent: (expected: AccountEncryptionIdentity) => !disposed && connected && fact !== null
            && sameAccountEncryptionIdentity(fact.identity, expected),
        peek: (): AccountEncryptionIdentity | null => !disposed && connected && fact
            ? fact.identity : null,
        async read(signal?: AbortSignal): Promise<AccountEncryptionIdentity> {
            return (await readFact(signal)).identity;
        },
        /** The full response is retained for Settings floors, not identity currentness. */
        async readWitness(signal?: AbortSignal, input?: Readonly<{ refresh?: true }>): Promise<AccountEncryptionCurrentnessResponse> {
            if (!input?.refresh) {
                const { witness } = await readFact(signal);
                const version = pushedSettingsVersion;
                return version !== undefined && (witness.settingsVersion === undefined || version > witness.settingsVersion)
                    ? { ...witness, settingsVersion: version }
                    : witness;
            }
            for (;;) {
                if (signal?.aborted) throw abortReason(signal);
                if (disposed) throw options.unavailable();
                if (!connected) throw Object.assign(options.unavailable(), { retryable: true });
                // Every admission owns its one full response and Settings floor.
                // Identity borrowers can share that read without another HTTP request.
                const captured = lifetime;
                const operation = readFresh(captured).catch(error => {
                    if (lifetime === captured) readError = error;
                    throw error;
                });
                if (!pending) {
                    pending = operation.then(() => undefined, () => undefined)
                        .finally(() => { if (lifetime === captured) pending = null; });
                }
                try {
                    return await (signal ? waitForAccountEncryptionObservation(operation, signal) : operation);
                } catch (error) {
                    // A pushed fact or reconnect replaced this read, not the caller's admission: read the new state.
                    if (lifetime === captured) throw error;
                }
            }
        },
        dispose() { disposed = true; connected = false; retirement.abort(); invalidate(); listeners.clear(); },
    };
}
