import { normalizeRawMessage, type NormalizedMessage } from '@happier-dev/session-core/raw';
import type { SessionMessageV1 } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { isSessionListPreviewMessage, SESSION_LIST_PREVIEW_TEXT_LIMIT } from '@happier-dev/protocol/sessions/messages/sessionMessageRole';

import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import { subscribeSessionSurfaceVisibilityReset } from '@/sync/domains/session/sessionSurfaceVisibility';
import { readRegisteredStorageState } from '@/sync/domains/state/storageStateReaderBridge';
import type { SessionContentReader } from '@/sync/encryption/scopedAccountEncryption';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { readStoredSessionMessage } from '@/sync/runtime/readStoredSessionContent';
import type { ApiUpdateContainer } from '@/sync/api/types/apiTypes';

type Preview = Readonly<{ seq: number; revision: number; text: string | null }>;
type RetainedPreview = Readonly<{ preview: Preview; rowVersion: string | null }>;
type Demand = Readonly<{ address: SessionAddress; viewports: Set<string> }> & { preview?: Preview };
const RETAINED_PREVIEWS_MAX_ENTRIES = 128;
const viewports = new Map<string, Map<string, Demand>>();
const demands = new Map<string, Demand>();
const retainedPreviews = new Map<string, RetainedPreview>();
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

function readRowPreviewVersion(address: SessionAddress): string | null {
    const row = readSessionListRowForServerId(
        readRegisteredStorageState()?.sessionListRowsByServerId,
        address.serverId,
        address.sessionId,
    );
    return row ? `${row.seq}:${row.updatedAt}` : null;
}

function retainDepartedPreview(key: string, demand: Demand): void {
    if (!demand.preview) return;
    retainedPreviews.delete(key);
    retainedPreviews.set(key, {
        preview: demand.preview,
        rowVersion: readRowPreviewVersion(demand.address),
    });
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
            demand = { address, viewports: new Set(), ...(retained ? { preview: retained.preview } : {}) };
            demands.set(key, demand);
            demandAdded = true;
            const unchangedWhileCovered = retained !== undefined
                && retained.rowVersion !== null
                && retained.rowVersion === readRowPreviewVersion(address);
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
    return demands.get(key)?.preview?.text ?? retainedPreviews.get(key)?.preview.text ?? null;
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

function isNewerPreview(demand: Demand, message: SessionMessageV1): boolean {
    const previous = demand.preview;
    const revision = message.updatedAt ?? message.createdAt;
    return !previous || message.seq > previous.seq || (message.seq === previous.seq && revision > previous.revision);
}

export async function applySessionListLatestMessage(
    demand: Demand, message: SessionMessageV1, encryption: SessionContentReader | null, isCurrent: () => boolean,
): Promise<void> {
    const { address } = demand;
    const canApply = () => isCurrent() && isSessionListLatestMessageDemandCurrent(demand) && isNewerPreview(demand, message);
    if (!canApply()) return;
    const row = readSessionListRowForServerId(readRegisteredStorageState()?.sessionListRowsByServerId, address.serverId, address.sessionId);
    if (!row?.encryptionMode) return;
    const sessionEncryption = encryption?.getSessionEncryption(address.sessionId);
    const opened = await readStoredSessionMessage({ message, sessionEncryptionMode: row.encryptionMode,
        decryptMessage: sessionEncryption ? value => sessionEncryption.decryptMessage(value) : undefined });
    if (!opened?.content || !canApply()) return;
    const normalized = normalizeRawMessage(opened.id, opened.localId, opened.createdAt, opened.content, { messageRole: opened.messageRole });
    publishLatestMessage(demand, message, normalized);
}

function publishLatestMessage(demand: Demand, message: SessionMessageV1, normalized: NormalizedMessage | null): void {
    const body = normalized?.role === 'user' ? normalized.content.text : normalized?.role === 'agent'
        ? normalized.content.flatMap(part => part.type === 'text' ? [part.text] : []).join(' ')
        : '';
    const text = body.trim().slice(0, SESSION_LIST_PREVIEW_TEXT_LIMIT).replace(/\s+/gu, ' ') || null;
    const previousText = demand.preview?.text ?? null;
    demand.preview = { seq: message.seq, revision: message.updatedAt ?? message.createdAt, text };
    if (text !== previousText) publishRowChange(sessionAddressKey(demand.address));
}

/** A transcript consumer supplies its opened result. A sidebar-only consumer can open a new row. */
export type SessionListLatestMessageUpdateConsumer = (normalized?: NormalizedMessage | null) => void | Promise<void>;

export function prepareSessionListLatestMessageUpdate(
    body: ApiUpdateContainer['body'], serverId: string, encryption: SessionContentReader | null, isCurrent: () => boolean,
): SessionListLatestMessageUpdateConsumer | undefined {
    if (demands.size === 0 || (body.t !== 'new-message' && body.t !== 'message-updated') || body.delivery === 'hint') return;
    const demand = readDemand({ serverId, sessionId: body.sid });
    const { message } = body;
    if (!demand || !isSessionListPreviewMessage(message) || !isNewerPreview(demand, message)) return;

    return normalized => {
        if (normalized === undefined) {
            if (body.t === 'new-message') return applySessionListLatestMessage(demand, message, encryption, isCurrent);
        } else if (isCurrent() && isSessionListLatestMessageDemandCurrent(demand) && isNewerPreview(demand, message)) {
            publishLatestMessage(demand, message, normalized);
        }
    };
}
