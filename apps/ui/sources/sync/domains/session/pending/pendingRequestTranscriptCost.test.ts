import { afterEach, expect, it } from 'vitest';
import {
    SESSION_METADATA_LAYOUT_VERSION_V1,
    type SessionSharedMetadataV1,
} from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { NormalizedMessage } from '@happier-dev/session-core/raw';

import { createSessionFixture } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { parseDecryptedSessionMetadata } from '@/sync/domains/session/parsePlainSessionPayload';
import { storage } from '@/sync/domains/state/storageStore';

import { readStoredTranscriptRequestStatesCache } from './listPendingSessionRequests';

const original = storage.getState();
afterEach(() => storage.setState(original));

it('reuses request facts after repeated reads and ordinary replies in a shared conversation', () => {
    const { serverId } = getActiveServerSnapshot();
    const sessionId = 'shared';
    const metadataLayoutVersion = SESSION_METADATA_LAYOUT_VERSION_V1;
    const sharedMetadata = { v: 1, publicAgentState: { completedRequests: {
        item: { tool: 'Read', createdAt: 2, completedAt: 3, status: 'approved' },
    } } } satisfies SessionSharedMetadataV1;
    const openSharedMetadata = (value: SessionSharedMetadataV1) => {
        const metadata = parseDecryptedSessionMetadata(value, metadataLayoutVersion);
        if (!metadata) throw new Error('Expected valid shared Session metadata');
        return metadata;
    };
    const session = createSessionFixture({ id: sessionId, serverId, active: true,
        accessLevel: 'view', metadataLayoutVersion, metadata: openSharedMetadata(sharedMetadata) });
    storage.setState({ sessions: { [sessionId]: session }, sessionMessages: {},
        sessionListRowsByServerId: { [serverId]: { [sessionId]: buildSessionListRenderableFromSession(session) } } });
    const text = (i: number): NormalizedMessage => ({
        id: `reply-${i}`, localId: null, createdAt: i + 10, isSidechain: false, role: 'agent',
        content: [{ type: 'text', text: 'Previous reply', uuid: `reply-${i}`, parentUUID: null }],
    });
    const apply = (messages: NormalizedMessage[]) => storage.getState().applyMessages(sessionId, messages);
    const transcript = () => storage.getState().sessionMessages[sessionId]!;
    const read = () => readStoredTranscriptRequestStatesCache(transcript(), session);
    apply(Array.from({ length: 5_000 }, (_, i) => text(i)));
    const originalAggregate = transcript().renderableAggregate;
    expect(originalAggregate?.completedRequestsRef).toEqual(sharedMetadata.publicAgentState.completedRequests);
    for (let i = 0; i < 10; i += 1) { apply([text(5_000 + i)]); read(); }

    const pieces = 80;
    for (let i = 0; i < pieces; i += 1) {
        apply([text(5_010 + i)]);
        read();
    }

    let historicalReads = 0;
    const current = transcript();
    const byId = new Proxy(current.messagesById, {
        get(target, key, receiver) {
            if (typeof key === 'string') historicalReads += 1;
            return Reflect.get(target, key, receiver);
        },
    });
    const observed = { ...current, messagesById: byId };
    readStoredTranscriptRequestStatesCache(observed, session);
    readStoredTranscriptRequestStatesCache(observed, session);
    const repeatedReads = historicalReads;
    const changed = createSessionFixture({ ...session, metadata: openSharedMetadata({
        ...sharedMetadata, publicAgentState: { completedRequests: { item: { ...sharedMetadata.publicAgentState.completedRequests.item, status: 'denied' } } },
    }) });
    readStoredTranscriptRequestStatesCache(observed, changed);
    expect(historicalReads - repeatedReads).toBe(current.messageIdsOldestFirst.length);
    const differentCoverage = createSessionFixture({ ...session, metadata: openSharedMetadata({
        ...sharedMetadata, agentPresentation: { agentId: 'claude' },
    }) });
    const beforeCoverageChange = historicalReads;
    readStoredTranscriptRequestStatesCache(observed, differentCoverage);
    expect(historicalReads - beforeCoverageChange).toBe(current.messageIdsOldestFirst.length);
    expect(repeatedReads).toBe(0);
    expect(current.renderableAggregate).toBe(originalAggregate);
});
