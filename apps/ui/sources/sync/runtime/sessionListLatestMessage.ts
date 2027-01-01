import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import type { SessionMessagePageRowV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { isSessionListPreviewMessage, SESSION_LIST_PREVIEW_TEXT_LIMIT } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { subscribeSessionSurfaceVisibilityReset } from '@/sync/domains/session/sessionSurfaceVisibility';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { SessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readStoredSessionMessage } from '@/sync/runtime/readStoredSessionContent';
import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';

type Preview = Readonly<{ seq: number; revision: number; text: string | null; rowVersion: string | null }>;
type Demand = Readonly<{ address: SessionAddress; viewports: Set<string> }> & { preview?: Preview };
const RETAINED_PREVIEWS_MAX_ENTRIES = 128;
const viewports = new Map<string, Map<string, Demand>>();
const demands = new Map<string, Demand>();
const retainedPreviews = new Map<string, Preview>();
const rowListeners = new Map<string, Set<() => void>>();
const demandListeners = new Set<() => void>();

function publishDemandChange(): void {
    for (const listener of demandListeners) listener();
}

function publishRowChange(key: string): void {
    for (const listener of rowListeners.get(key) ?? []) listener();
}

function readDemand(address: SessionAddress): Demand | undefined {
    return demands.get(sessionAddressKey(address));
}

function sessionListLatestMessageRowVersion(seq: number, updatedAt: number): string {
    return `${seq}:${updatedAt}`;
}

export function readSessionListLatestMessageRowVersion(
    address: SessionAddress,
    rowsByServerId = readRegisteredStorageState()?.sessionListRowsByServerId,
): string | null {
    const row = readSessionListRowForServerId(rowsByServerId, address.serverId, address.sessionId);
    return row ? sessionListLatestMessageRowVersion(row.seq, row.updatedAt) : null;
}

/** Compare the rows this catch-up read, then use the viewport demand that still owns each preview. */
export function captureSessionListLatestMessageRowRefresh(serverId: string, sessionIds: readonly string[]): () => Demand[] {
    const previousRows = readRegisteredStorageState()?.sessionListRowsByServerId;
    return () => {
        const changed: Demand[] = [];
        if (demands.size === 0) return changed;
        const currentRows = readRegisteredStorageState()?.sessionListRowsByServerId;
        for (const sessionId of sessionIds) {
            const demand = readDemand({ serverId, sessionId });
            if (!demand) continue;
            const currentVersion = readSessionListLatestMessageRowVersion(demand.address, currentRows);
            if (currentVersion !== null && demand.preview?.rowVersion !== currentVersion
                && (!previousRows || readSessionListLatestMessageRowVersion(demand.address, previousRows) !== currentVersion)) {
                changed.push(demand);
            }
        }
        return changed;
    };
}

function retainDepartedPreview(key: string, demand: Demand): void {
    if (!demand.preview) return;
    retainedPreviews.delete(key);
    retainedPreviews.set(key, demand.preview);
    while (retainedPreviews.size > RETAINED_PREVIEWS_MAX_ENTRIES) {
        const oldestKey = retainedPreviews.keys().next().value;
        if (oldestKey === undefined) break;
        retainedPreviews.delete(oldestKey);
    }
}

/** Publishes only the viewport entrants. Departing rows release their opened text unless retained across temporary cover. */
export function replaceSessionListLatestMessageViewport(
    viewportId: string,
    addresses: readonly SessionAddress[],
    admitNewRows = true,
    options?: Readonly<{ retainDeparted?: boolean }>,
): readonly Demand[] {
    const previous = viewports.get(viewportId);
    const next = new Map<string, Demand>();
    const entered: Demand[] = [];
    let demandAdded = false;
    for (const address of addresses) {
        const key = sessionAddressKey(address);
        if (!admitNewRows && !previous?.has(key)) continue;
        let demand = demands.get(key);
        if (!demand) {
            const retained = retainedPreviews.get(key);
            if (retained) retainedPreviews.delete(key);
            demand = { address, viewports: new Set(), ...(retained ? { preview: retained } : {}) };
            demands.set(key, demand);
            demandAdded = true;
            const unchangedWhileCovered = retained !== undefined
                && retained.rowVersion !== null
                && retained.rowVersion === readSessionListLatestMessageRowVersion(address);
            if (!unchangedWhileCovered) entered.push(demand);
        }
        demand.viewports.add(viewportId);
        next.set(key, demand);
    }
    let changed = demandAdded;
    for (const [key, demand] of previous ?? []) {
        if (next.has(key)) continue;
        demand.viewports.delete(viewportId);
        if (demand.viewports.size !== 0) continue;
        demands.delete(key);
        if (options?.retainDeparted === true && demand.preview) {
            retainDepartedPreview(key, demand);
        } else {
            retainedPreviews.delete(key);
            if (demand.preview?.text) publishRowChange(key);
        }
        changed = true;
    }
    if (next.size) viewports.set(viewportId, next);
    else viewports.delete(viewportId);
    if (changed) publishDemandChange();
    return entered;
}

subscribeSessionSurfaceVisibilityReset(() => {
    retainedPreviews.clear();
    for (const viewportId of viewports.keys()) replaceSessionListLatestMessageViewport(viewportId, []);
});

export function readLatestMessageSessionIds(serverId: string): string[] {
    return [...demands.values()].filter(({ address }) =>
        areServerProfileIdentifiersEquivalent(address.serverId, serverId)).map(({ address }) => address.sessionId);
}

export function subscribeLatestMessageDemand(listener: () => void): () => void {
    demandListeners.add(listener);
    return () => { demandListeners.delete(listener); };
}

export function readSessionListLatestMessage(address: SessionAddress): string | null {
    const key = sessionAddressKey(address);
    return demands.get(key)?.preview?.text ?? retainedPreviews.get(key)?.text ?? null;
}

export function subscribeSessionListLatestMessage(address: SessionAddress, listener: () => void): () => void {
    const key = sessionAddressKey(address);
    const listeners = rowListeners.get(key) ?? new Set();
    listeners.add(listener);
    rowListeners.set(key, listeners);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) rowListeners.delete(key);
    };
}

export function isSessionListLatestMessageDemandCurrent(demand: Demand): boolean {
    return readDemand(demand.address) === demand;
}

function isNewerPreview(demand: Demand, message: SessionMessagePageRowV1): boolean {
    const previous = demand.preview;
    const revision = message.updatedAt ?? message.createdAt;
    return !previous || message.seq > previous.seq || (message.seq === previous.seq && revision > previous.revision);
}

export async function applySessionListLatestMessage(
    demand: Demand, message: SessionMessagePageRowV1, encryption: SessionContentReader | null, isCurrent: () => boolean,
    rowVersion = readSessionListLatestMessageRowVersion(demand.address),
): Promise<void> {
    const { address } = demand;
    const canApply = () => isCurrent() && isSessionListLatestMessageDemandCurrent(demand);
    if (!canApply()) return;
    if (!isNewerPreview(demand, message)) {
        const previous = demand.preview;
        // A latest-only read can confirm the same text after the Session row advances.
        if (previous?.seq === message.seq && previous.revision === (message.updatedAt ?? message.createdAt)
            && previous.rowVersion !== rowVersion && rowVersion === readSessionListLatestMessageRowVersion(address)) {
            demand.preview = { ...previous, rowVersion };
        }
        return;
    }
    const row = readSessionListRowForServerId(readRegisteredStorageState()?.sessionListRowsByServerId, address.serverId, address.sessionId);
    if (!row?.encryptionMode) return;
    const sessionEncryption = encryption?.getSessionEncryption(address.sessionId);
    const opened = await readStoredSessionMessage({ message, sessionEncryptionMode: row.encryptionMode,
        decryptMessage: sessionEncryption ? value => sessionEncryption.decryptMessage(value) : undefined });
    if (!opened?.content || !canApply() || !isNewerPreview(demand, message)) return;
    const normalized = normalizeRawMessage(opened.id, opened.localId, opened.createdAt, opened.content, {
        messageRole: opened.messageRole,
        agentId: readSessionRowPresentationAgentId(row),
    });
    publishLatestMessage(demand, message, normalized, rowVersion);
}

function publishLatestMessage(
    demand: Demand, message: SessionMessagePageRowV1, normalized: NormalizedMessage | null, rowVersion: string | null,
): void {
    const body = normalized?.role === 'user' ? normalized.content.text : normalized?.role === 'agent'
        ? normalized.content.flatMap(part => part.type === 'text' ? [part.text] : []).join(' ')
        : '';
    const text = body.trim().slice(0, SESSION_LIST_PREVIEW_TEXT_LIMIT).replace(/\s+/gu, ' ') || null;
    const previousText = demand.preview?.text ?? null;
    demand.preview = { seq: message.seq, revision: message.updatedAt ?? message.createdAt, text, rowVersion };
    if (text !== previousText) publishRowChange(sessionAddressKey(demand.address));
}

/** A transcript consumer supplies its opened result. A sidebar-only consumer can open a new row. */
export type SessionListLatestMessageUpdateConsumer = (normalized?: NormalizedMessage | null) => void | Promise<void>;

export function prepareSessionListLatestMessageUpdate(
    update: ApiUpdateContainer, serverId: string, encryption: SessionContentReader | null, isCurrent: () => boolean,
): SessionListLatestMessageUpdateConsumer | undefined {
    const { body } = update;
    if (demands.size === 0 || (body.t !== 'new-message' && body.t !== 'message-updated') || body.delivery === 'hint') return;
    const demand = readDemand({ serverId, sessionId: body.sid });
    const { message } = body;
    if (!demand || !isSessionListPreviewMessage(message) || !isNewerPreview(demand, message)) return;
    return normalized => {
        // A live message can publish before its coalesced row patch. The version
        // covers the preview only once the stored row matches that publication.
        const rowVersion = body.t === 'new-message'
            ? sessionListLatestMessageRowVersion(message.seq, update.createdAt)
            : readSessionListLatestMessageRowVersion(demand.address);
        if (normalized === undefined) {
            if (body.t === 'new-message') return applySessionListLatestMessage(demand, message, encryption, isCurrent, rowVersion);
        } else if (isCurrent() && isSessionListLatestMessageDemandCurrent(demand) && isNewerPreview(demand, message)) {
            publishLatestMessage(demand, message, normalized, rowVersion);
        }
    };
}
