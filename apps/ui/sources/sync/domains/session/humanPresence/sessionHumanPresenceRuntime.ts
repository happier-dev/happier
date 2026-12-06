import type { SessionAddress } from '../sessionAddress';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { DiscussionAddressV1Schema } from '@happier-dev/protocol/discussions/content';
import type { UiFocusStateV1 } from '@happier-dev/protocol/rpc/answeringClient';
import { subscribeDesktopAppWindowMountedSurfaces } from '@/desktop/window/appWindowSurface';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import {
    ArtifactHumanPresenceSnapshotV1Schema,
    SessionHumanPresenceVisibleReplaceResultV1Schema,
    SESSION_HUMAN_PRESENCE_VISIBLE_REPLACE_EVENT as VISIBLE_EVENT,
    SESSION_HUMAN_PRESENCE_TYPING_SET_EVENT as TYPING_EVENT,
    type SessionHumanPresencePendingMessageEditV1,
    type ArtifactHumanPresenceLocationV1,
    type ArtifactHumanPresenceSnapshotV1,
} from '@happier-dev/protocol/sessions';
import { getVisibleSessionSurfaces, subscribeSessionSurfaceVisibility } from '../sessionSurfaceVisibility';
import { readSessionUiSocketMembership } from '../sessionUiSocketMembership';
import { readHostActivelyViewed, subscribeToHostActivelyViewed } from '@/utils/runtime/useHostActivelyViewed';
import { readComputerUiFocusState, subscribeToRuntimeActiveChange } from '@/utils/runtime/isRuntimeActive';
import { humanPresenceLocationKey, sessionHumanPresenceStore, type DiscussionHumanPresenceTarget, type SessionHumanPresenceTarget } from './sessionHumanPresenceStore';

export type SessionHumanPresenceSocketTransport = Readonly<{
    isConnected(): boolean;
    subscribeStatus(listener: () => void): () => void;
    sendWithAck(event: string, payload: unknown): Promise<unknown>;
    send(event: string, payload: unknown): void;
    subscribeSnapshot(listener: (payload: unknown) => void): () => void;
}>;

type Attachment = {
    accountId: string;
    dispose(preserveObservation?: boolean): void;
    publish(): void;
    publishFocus(): void;
    edit(target: SessionHumanPresenceTarget, nonEmpty: boolean): void;
    stop(target?: SessionHumanPresenceTarget): void;
};
const homes = new Map<string, Attachment>();
type ArtifactPresenceListener = (snapshot: ArtifactHumanPresenceSnapshotV1 | null) => void;
type ArtifactPresenceWatch = {
    location: ArtifactHumanPresenceLocationV1;
    listeners: Set<ArtifactPresenceListener>;
    latest: ArtifactHumanPresenceSnapshotV1 | null;
};
const artifactWatchesByHome = new Map<string, Map<string, ArtifactPresenceWatch>>();
const accountHomeKey = (serverId: string, accountId: string) => JSON.stringify([serverId, accountId]);

function deliverArtifactPresence(watch: ArtifactPresenceWatch, snapshot: ArtifactHumanPresenceSnapshotV1 | null): void {
    if (watch.latest === null && snapshot === null) return;
    watch.latest = snapshot;
    for (const listener of watch.listeners) {
        try { listener(snapshot); } catch { /* An observer cannot interrupt Socket.IO delivery to other mounted observers. */ }
    }
}
// The existing registration owner covers both rendered Discussions and admitted
// pending edits. It retains desired declarations across socket replacement.
const registeredLocations = new Map<string, {
    target: SessionHumanPresenceTarget;
    accountId: string;
    count: number;
    pendingEdit?: { holdId: string; settleAdmission?: (admitted: boolean) => void };
}>();
let detachVisibility: (() => void) | null = null;

const targetKey = (target: SessionHumanPresenceTarget) => JSON.stringify([target.serverId, humanPresenceLocationKey(target)]);
const targetIdentity = (target: SessionHumanPresenceTarget) => target.discussionId === undefined
    ? { sessionId: target.sessionId } : { discussionId: target.discussionId };

function currentDiscussionAttachment(target: DiscussionHumanPresenceTarget, lifetime: ServerAccountScopeLifetime): Attachment | undefined {
    const serverId = resolveServerProfileScopeIdForIdentifier(target.serverId);
    if (!lifetime.isCurrent() || resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId) !== serverId) return;
    const home = homes.get(serverId);
    return home?.accountId === lifetime.scope.accountId ? home : undefined;
}

/** Retain an Artifact room only while at least one current, visible mount needs it. */
export function watchArtifactHumanPresence(location: ArtifactHumanPresenceLocationV1,
    lifetime: ServerAccountScopeLifetime, listener: ArtifactPresenceListener): () => void {
    if (!lifetime.isCurrent()) return () => {};
    const serverId = resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId);
    const { accountId } = lifetime.scope;
    const key = accountHomeKey(serverId, accountId);
    const watches = artifactWatchesByHome.get(key) ?? new Map<string, ArtifactPresenceWatch>();
    artifactWatchesByHome.set(key, watches);
    const watch = watches.get(location.artifactId) ?? { location, listeners: new Set<ArtifactPresenceListener>(), latest: null };
    watches.set(location.artifactId, watch);
    const deliver: ArtifactPresenceListener = snapshot => { if (lifetime.isCurrent()) listener(snapshot); };
    watch.listeners.add(deliver);
    let retirement: Readonly<{ dispose(): void }> | undefined;
    const dispose = () => {
        if (!watch.listeners.delete(deliver)) return;
        retirement?.dispose();
        if (watch.listeners.size > 0 || watches.get(location.artifactId) !== watch) return;
        watches.delete(location.artifactId);
        if (watches.size === 0) artifactWatchesByHome.delete(key);
        const home = homes.get(serverId);
        if (home?.accountId === accountId) home.publish();
    };
    retirement = lifetime.onRetire(dispose);
    try { deliver(watch.latest); } catch (error) { dispose(); throw error; }
    const home = homes.get(serverId);
    if (home?.accountId === accountId) home.publish();
    return dispose;
}

/** Registers one visible discussion through the existing per-Home replace-set owner. */
export function registerDiscussionHumanPresence(target: DiscussionHumanPresenceTarget, lifetime: ServerAccountScopeLifetime): () => void {
    const parsed = DiscussionAddressV1Schema.safeParse(target);
    if (!parsed.success || !lifetime.isCurrent()) return () => {};
    const normalized = { ...parsed.data, serverId: resolveServerProfileScopeIdForIdentifier(parsed.data.serverId) };
    if (resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId) !== normalized.serverId) return () => {};
    const key = JSON.stringify([lifetime.scope.accountId, targetKey(normalized)]);
    const entry = registeredLocations.get(key) ?? { target: normalized, accountId: lifetime.scope.accountId, count: 0 };
    entry.count++;
    registeredLocations.set(key, entry);
    homes.get(normalized.serverId)?.publish();
    let disposed = false;
    let retirement: Readonly<{ dispose(): void }> | undefined;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        retirement?.dispose();
        if (registeredLocations.get(key) !== entry) return;
        if (--entry.count === 0) registeredLocations.delete(key);
        homes.get(normalized.serverId)?.publish();
    };
    retirement = lifetime.onRetire(dispose);
    return dispose;
}

/** Acquire only after the existing socket owner admits this edit declaration. */
export async function registerSessionPendingMessageEdit(
    target: SessionAddress,
    holdId: string,
    lifetime: ServerAccountScopeLifetime,
): Promise<() => void> {
    const serverId = resolveServerProfileScopeIdForIdentifier(target.serverId);
    const home = homes.get(serverId);
    if (!lifetime.isCurrent() || resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId) !== serverId
        || !home || home.accountId !== lifetime.scope.accountId) {
        throw new Error('Pending message edit presence unavailable');
    }
    return new Promise((resolve, reject) => {
        const normalized = { serverId, sessionId: target.sessionId };
        const key = JSON.stringify([lifetime.scope.accountId, targetKey(normalized), holdId]);
        let disposed = false;
        let retirement: Readonly<{ dispose(): void }> | undefined;
        const pendingEdit: { holdId: string; settleAdmission?: (admitted: boolean) => void } = {
            holdId,
            settleAdmission(admitted) {
                pendingEdit.settleAdmission = undefined;
                if (admitted) resolve(dispose);
                else { dispose(); reject(new Error('Pending message edit presence unavailable')); }
            },
        };
        const entry = { target: normalized, accountId: lifetime.scope.accountId, count: 1, pendingEdit };
        function dispose() {
            if (disposed) return;
            disposed = true;
            retirement?.dispose();
            if (registeredLocations.get(key) === entry) registeredLocations.delete(key);
            pendingEdit.settleAdmission?.(false);
            homes.get(serverId)?.publish();
        }
        registeredLocations.set(key, entry);
        retirement = lifetime.onRetire(dispose);
        home.publish();
    });
}

export function reportSessionTypingEdit(address: SessionAddress, nonEmpty: boolean): void {
    const serverId = resolveServerProfileScopeIdForIdentifier(address.serverId);
    homes.get(serverId)?.edit({ ...address, serverId }, nonEmpty);
}
export function stopSessionTyping(address: SessionAddress): void {
    const serverId = resolveServerProfileScopeIdForIdentifier(address.serverId);
    homes.get(serverId)?.stop({ ...address, serverId });
}
export function reportDiscussionTypingEdit(target: DiscussionHumanPresenceTarget, nonEmpty: boolean, lifetime: ServerAccountScopeLifetime): void {
    currentDiscussionAttachment(target, lifetime)?.edit({ ...target, serverId: resolveServerProfileScopeIdForIdentifier(target.serverId) }, nonEmpty);
}
export function stopDiscussionTyping(target: DiscussionHumanPresenceTarget, lifetime: ServerAccountScopeLifetime): void {
    currentDiscussionAttachment(target, lifetime)?.stop({ ...target, serverId: resolveServerProfileScopeIdForIdentifier(target.serverId) });
}

export function attachSessionHumanPresenceSocket(input: Readonly<{
    serverId: string;
    accountId: string;
    transport: SessionHumanPresenceSocketTransport;
}>): () => void {
    const { accountId, transport } = input;
    const serverId = resolveServerProfileScopeIdForIdentifier(input.serverId);
    const watchKey = accountHomeKey(serverId, accountId);
    const readArtifactWatches = () => artifactWatchesByHome.get(watchKey);
    const clearArtifactSnapshots = () => {
        for (const watch of readArtifactWatches()?.values() ?? []) deliverArtifactPresence(watch, null);
    };
    homes.get(serverId)?.dispose(true);
    let handle = sessionHumanPresenceStore.attachHome(serverId, accountId);
    let connected = false;
    let disposed = false;
    let focusSignature: string | null = null;
    let focusPublicationPending = false;
    const visibleSessionIds = () => [...new Set(getVisibleSessionSurfaces()
        .filter((address) => address.serverId === serverId)
        .map((address) => address.sessionId))].sort();
    const publishFocus = () => {
        if (disposed || !connected) return;
        const focus = {
            ...readComputerUiFocusState(), sessionIds: readSessionUiSocketMembership(serverId, accountId),
        } satisfies UiFocusStateV1;
        const next = JSON.stringify(focus);
        if (next === focusSignature) return;
        focusSignature = next;
        transport.send('ui-focus', focus);
    };
    let generation = 0;
    let support: 'unknown' | 'supported' | 'unavailable' = 'unknown';
    let pending = false;
    let signature: string | null = null;
    let unacknowledgedDeclarationMayBeApplied = false;
    let admitted = new Set<string>();
    let admittedLocations = new Set<string>();
    let admittedArtifacts = new Set<string>();
    let artifactPresenceUnsupported = false;
    let typing: {target: SessionHumanPresenceTarget; renewedAt: number; timer: ReturnType<typeof setTimeout>} | null = null;
    const currentLocations = (): DiscussionHumanPresenceTarget[] => readHostActivelyViewed()
        ? [...registeredLocations.values()].filter((entry) => entry.accountId === accountId && entry.target.serverId === serverId
                && entry.target.discussionId !== undefined)
            .map((entry) => entry.target as DiscussionHumanPresenceTarget)
            .sort((left, right) => left.discussionId.localeCompare(right.discussionId))
        : [];
    const currentIds = () => readHostActivelyViewed() ? visibleSessionIds() : [];
    const stop = (target?: SessionHumanPresenceTarget) => {
        if (!typing || (target && targetKey(target) !== targetKey(typing.target))) return;
        clearTimeout(typing.timer);
        if (transport.isConnected() && support === 'supported') transport.send(TYPING_EVENT, {
            v: 1,
            ...targetIdentity(typing.target),
            typing: false,
        });
        typing = null;
    };
    const publish = () => {
        const ids = currentIds();
        const locations = currentLocations().map(({ discussionId }) => ({ discussionId }));
        const watches = readArtifactWatches();
        const watchLocations = watches && !artifactPresenceUnsupported && readHostActivelyViewed()
            ? [...watches.values()].map(watch => watch.location)
                .sort((left, right) => left.artifactId.localeCompare(right.artifactId))
            : [];
        if (watchLocations.length === 0) clearArtifactSnapshots();
        const edits = [...registeredLocations.values()].filter(entry => entry.accountId === accountId
            && entry.target.serverId === serverId && entry.pendingEdit !== undefined);
        const pendingMessageEdits = edits.map(entry => ({ sessionId: entry.target.sessionId!, holdId: entry.pendingEdit!.holdId }))
            .sort((left, right) => left.sessionId.localeCompare(right.sessionId) || left.holdId.localeCompare(right.holdId));
        const settleEdits = (admittedEdits: readonly SessionHumanPresencePendingMessageEditV1[]) => {
            for (const entry of edits) entry.pendingEdit!.settleAdmission?.(admittedEdits.some(edit =>
                edit.sessionId === entry.target.sessionId && edit.holdId === entry.pendingEdit!.holdId));
        };
        const desiredKeys = new Set(locations.map((location) => location.discussionId));
        if (typing && (typeof typing.target.sessionId === 'string'
            ? !ids.includes(typing.target.sessionId)
            : !desiredKeys.has(typing.target.discussionId))) stop();
        if (disposed || !connected) { settleEdits([]); return; }
        if (pending) return;
        const includePendingEdits = pendingMessageEdits.length > 0;
        const nextSignature = JSON.stringify([ids, locations, includePendingEdits ? pendingMessageEdits : null, watchLocations]);
        if (signature === nextSignature) return;
        if (support === 'unavailable') {
            settleEdits([]);
            // A timed-out/malformed acknowledgement does not reveal whether the Home
            // committed the declaration. Do not probe again, but clear that possible
            // declaration once when this host stops presenting every Session.
            if (ids.length === 0 && locations.length === 0 && watchLocations.length === 0 && unacknowledgedDeclarationMayBeApplied) {
                transport.send(VISIBLE_EVENT, { v: 1, sessionIds: [] });
                unacknowledgedDeclarationMayBeApplied = false;
                signature = nextSignature;
            }
            return;
        }
        signature = nextSignature;
        pending = true;
        unacknowledgedDeclarationMayBeApplied = true;
        const issuedGeneration = generation;
        handle.beginDeclaration(ids, locations);
        const payload = {
            v: 1 as const,
            sessionIds: ids,
            ...(locations.length > 0 ? { locations } : {}),
            ...(includePendingEdits ? { pendingMessageEdits } : {}),
            ...(watchLocations.length > 0 ? { artifactLocations: watchLocations } : {}),
        };
        void transport.sendWithAck(VISIBLE_EVENT, payload).then((raw) => {
            if (disposed || issuedGeneration !== generation) return;
            const parsed = SessionHumanPresenceVisibleReplaceResultV1Schema.safeParse(raw);
            if (!parsed.success) {
                settleEdits([]);
                // A malformed or absent reply is inconclusive transport evidence, not
                // proof about the Home. Stop probing this generation.
                stop();
                support = 'unavailable';
                admittedArtifacts.clear();
                clearArtifactSnapshots();
                handle.setStatus('unavailable');
                return;
            }
            unacknowledgedDeclarationMayBeApplied = false;
            if (!parsed.data.ok) {
                if (watchLocations.length > 0 && parsed.data.errorCode === 'INVALID_REQUEST') {
                    // Older Homes reject the optional Artifact field. One ordinary
                    // declaration preserves their Session/Discussion presence.
                    artifactPresenceUnsupported = true;
                    admittedArtifacts.clear();
                    clearArtifactSnapshots();
                    return;
                }
                settleEdits([]);
                stop();
                admitted.clear();
                admittedLocations.clear();
                admittedArtifacts.clear();
                clearArtifactSnapshots();
                if (parsed.data.errorCode === 'UNSUPPORTED_VERSION') {
                    support = 'unavailable';
                    handle.setStatus('unsupported');
                    return;
                }
                // A strict V1 refusal still proves the operation exists, so temporary
                // unavailability must not permanently silence this Home. The attempted
                // signature is retained so the same rejected set is not retried in a
                // loop; the next actual visibility change declares again.
                support = 'supported';
                handle.setStatus('unavailable');
                return;
            }
            support = 'supported';
            settleEdits(parsed.data.admittedPendingMessageEdits ?? []);
            admitted = new Set(parsed.data.admittedSessionIds.filter((sessionId) => ids.includes(sessionId)));
            admittedLocations = new Set((parsed.data.admittedLocations ?? [])
                .map((location) => location.discussionId)
                .filter((key): key is string => typeof key === 'string' && desiredKeys.has(key)));
            admittedArtifacts = new Set(parsed.data.admittedArtifactLocations?.map(location => location.artifactId) ?? []);
            for (const location of watchLocations) {
                const watch = readArtifactWatches()?.get(location.artifactId);
                if (watch?.latest?.state === 'active' && !admittedArtifacts.has(location.artifactId)) deliverArtifactPresence(watch, null);
            }
            handle.confirmDeclaration(
                [...admitted],
                locations.filter((location) => admittedLocations.has(location.discussionId)),
            );
            if (typing && (typeof typing.target.sessionId === 'string'
                ? !admitted.has(typing.target.sessionId)
                : !admittedLocations.has(typing.target.discussionId))) stop();
        }).catch(() => {
            if (disposed || issuedGeneration !== generation) return;
            stop();
            support = 'unavailable';
            admittedArtifacts.clear();
            clearArtifactSnapshots();
            settleEdits([]);
            handle.setStatus('unavailable');
        }).finally(() => {
            if (disposed || issuedGeneration !== generation) return;
            pending = false;
            publish();
        });
    };
    const attachment: Attachment = {
        accountId,
        dispose: (preserveObservation) => dispose(preserveObservation),
        publish,
        publishFocus() {
            if (focusPublicationPending) return;
            focusPublicationPending = true;
            // A Session switch releases the old surface and mounts the new one
            // in the same turn; advertise the resulting set once.
            queueMicrotask(() => {
                focusPublicationPending = false;
                publishFocus();
            });
        },
        stop,
        edit(target, nonEmpty) {
            if (!nonEmpty) { stop(target); return; }
            const targetAdmitted = typeof target.sessionId === 'string'
                ? admitted.has(target.sessionId)
                : admittedLocations.has(target.discussionId);
            const targetVisible = typeof target.sessionId === 'string'
                ? currentIds().includes(target.sessionId)
                : currentLocations().some((location) => targetKey(location) === targetKey(target));
            if (disposed || !connected || support !== 'supported' || !targetAdmitted || !targetVisible) return;
            if (!typing || targetKey(typing.target) !== targetKey(target)) stop();
            const now = Date.now();
            const renew = !typing || now - typing.renewedAt >= 2_000;
            const renewedAt = renew ? now : typing!.renewedAt;
            if (typing) clearTimeout(typing.timer);
            if (renew) transport.send(TYPING_EVENT, {
                v: 1,
                ...targetIdentity(target),
                typing: true,
            });
            typing = { target, renewedAt, timer: setTimeout(() => stop(target), 4_000) };
        },
    };
    homes.set(serverId, attachment);
    if (!detachVisibility) {
        const notify = () => { for (const home of homes.values()) { home.publish(); home.publishFocus(); } };
        const offSurfaces = subscribeSessionSurfaceVisibility(notify);
        const offHost = subscribeToHostActivelyViewed(notify);
        detachVisibility = () => { offSurfaces(); offHost(); };
    }
    const changeStatus = () => {
        const next = transport.isConnected();
        if (next === connected) return;
        stop();
        connected = next;
        focusSignature = null;
        generation++;
        pending = false;
        signature = null;
        admitted.clear();
        admittedLocations.clear();
        admittedArtifacts.clear();
        artifactPresenceUnsupported = false;
        clearArtifactSnapshots();
        unacknowledgedDeclarationMayBeApplied = false;
        if (!connected) {
            // A retired transport cannot acknowledge a new acquire. Admitted
            // declarations have no pending callback and remain desired on reconnect.
            for (const entry of registeredLocations.values()) {
                if (entry.accountId === accountId && entry.target.serverId === serverId) entry.pendingEdit?.settleAdmission?.(false);
            }
        }
        if (connected) {
            publishFocus();
            handle = sessionHumanPresenceStore.attachHome(serverId, accountId);
            support = 'unknown';
            publish();
        } else handle.setStatus('connecting');
    };
    const offStatus = transport.subscribeStatus(changeStatus);
    const offFocus = subscribeToRuntimeActiveChange(publishFocus, { includeWindowFocus: true });
    const offDesktopSurfaces = subscribeDesktopAppWindowMountedSurfaces(attachment.publishFocus);
    const offSnapshot = transport.subscribeSnapshot((raw) => {
        if (disposed || !connected || support !== 'supported') return;
        if (typeof raw === 'object' && raw !== null && 'artifactId' in raw) {
            if (!readHostActivelyViewed() || typeof raw.artifactId !== 'string' || !admittedArtifacts.has(raw.artifactId)) return;
            const watches = readArtifactWatches();
            const watch = watches?.get(raw.artifactId);
            if (!watches || !watch) return;
            const parsed = ArtifactHumanPresenceSnapshotV1Schema.safeParse(raw);
            if (!parsed.success) return;
            if (parsed.data.state === 'withdrawn') {
                admittedArtifacts.delete(parsed.data.artifactId);
                watches.delete(parsed.data.artifactId);
                if (watches.size === 0) artifactWatchesByHome.delete(watchKey);
                // Only an explicit new subscription can re-enter a withdrawn room.
                signature = null;
            }
            deliverArtifactPresence(watch, parsed.data);
            return;
        }
        handle.receiveSnapshot(raw);
    });
    changeStatus();
    function dispose(preserveObservation = false) {
        if (disposed) return;
        if (connected && focusSignature !== null) transport.send('ui-focus', {
            computer: readComputerUiFocusState().computer, focused: false, sessionIds: [],
        } satisfies UiFocusStateV1);
        stop();
        if (connected && (support === 'supported' || unacknowledgedDeclarationMayBeApplied)) {
            transport.send(VISIBLE_EVENT, { v: 1, sessionIds: [] });
            unacknowledgedDeclarationMayBeApplied = false;
        }
        disposed = true;
        clearArtifactSnapshots();
        generation++;
        offStatus(); offSnapshot(); offFocus(); offDesktopSurfaces();
        if (!preserveObservation) handle.dispose();
        if (homes.get(serverId) === attachment) homes.delete(serverId);
        if (homes.size === 0) { detachVisibility?.(); detachVisibility = null; }
    }
    return dispose;
}
