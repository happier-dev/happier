import '@/components/tools/shell/approvals/approvalFailureOutcome';
import { createSessionActionTarget } from '@/components/sessions/actions/sessionActionContext';
import { t } from '@/text';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
    applySessionListRenderablePatch,
    buildSessionListRenderableFromSession,
    areSessionListRenderablesEqual,
    deriveSessionListRenderableHasUnreadMessagesFromMetadataPatch,
    deriveSessionListRenderableHasUnreadMessagesFromSession,
    derivePendingRequestFlagsFromAgentState,
    didSessionListRenderableReachabilityPeerFieldsChange,
    isSessionListRenderableWarmCacheProgressOnlyChange,
    preserveSessionListRenderableStaleFields,
    preserveSessionListRenderableTransientState,
    readSessionListRenderableSourceMetadata,
    SESSION_LIST_DOCUMENT_ADMISSION,
} from './sessionListRenderable';
import { resolveSessionReadStateAction } from '../readState/sessionReadState';
import { buildSessionListRenderableMetadataComparison } from './sessionListRenderableMetadataComparison';
import type { Session } from '@/sync/domains/state/storageTypes';
import type { SessionListRenderableSession } from './sessionListRenderable';
import { createSessionAccessFixture, createSessionFixture, createSessionViewerFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { SESSION_OWNER_METADATA_PROJECTION, type SessionOwnerMetadataProjection } from '@/sync/domains/session/readSessionOwnerMetadataView';

const canonicalExternalSessionLink = {
    v: 1 as const,
    agentId: 'codex',
    machineId: 'machine-1',
    remoteSessionId: 'remote-1',
    source: { kind: 'codexHome' as const, home: 'user' as const },
};

const storageState = vi.hoisted(() => ({
    sessionMessages: {} as Record<string, unknown>,
}));
const readStorageState = () => storageState as any;

vi.mock('@/sync/domains/state/storage', async () => {
    const { createStorageModuleStub } = await import('@/dev/testkit/mocks/storage');
    return createStorageModuleStub({
        storage: {
            getState: () => storageState,
            getInitialState: () => storageState,
            setState: () => undefined,
            subscribe: () => () => undefined,
            destroy: () => undefined,
        },
    } as any);
});

beforeEach(() => {
    storageState.sessionMessages = {};
});

describe('Session image input availability projection', () => {
    it('retains a remote row dispatcher refusal and updates it when negotiated support changes', () => {
        const session = createSessionFixture({ id: 'remote-image-session', serverId: 'other-home', metadata: {
            path: '/workspace', host: 'remote',
            agentRuntimeCapabilitiesV1: { backend: { session: { media: { acceptsImageInput: { supported: false } } } } },
        } });
        const row = buildSessionListRenderableFromSession(session);
        expect(row.imageInputAvailability).toEqual({ available: false, reason: 'image_input_unsupported' });
        expect(buildSessionListRenderableFromSession(session, row)).toBe(row);
        const changed = buildSessionListRenderableFromSession({ ...session, metadataVersion: session.metadataVersion + 1,
            metadata: { ...session.metadata!, agentRuntimeCapabilitiesV1: {
                backend: { session: { media: { acceptsImageInput: { supported: true } } } },
            } },
        }, row);
        expect(changed.imageInputAvailability).toEqual({ available: true });
    });
});

beforeEach(async () => {
    const { registerStorageStateReader } = await import('@/sync/domains/state/storageStateReaderBridge');
    registerStorageStateReader(readStorageState);
});

function buildRenderable(
    overrides: Partial<SessionListRenderableSession> & Pick<SessionListRenderableSession, 'id'>,
): SessionListRenderableSession {
    const { id, ...rest } = overrides;

    return {
        id,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: false,
        activeAt: 1,
        archivedAt: null,
        metadataVersion: 1,
        agentStateVersion: 0,
        metadata: null,
        thinking: false,
        thinkingAt: 0,
        presence: 1,
        ...rest,
    };
}

describe('derivePendingRequestFlagsFromAgentState', () => {
    it('retains current request reference identity across unrelated publications in a thousand-row list', () => {
        const sources = Array.from({ length: 1_000 }, (_, index) => createSessionFixture({
            id: `request-row-${index}`, serverId: 'home-a', active: true, activeAt: 1_000,
            agentState: { requests: { pending: { kind: 'permission', tool: 'Bash',
                arguments: { command: 'private command' }, createdAt: 10, turnId: `turn-${index}` } } },
        }));
        const rows = sources.map(source => buildSessionListRenderableFromSession(source, undefined, []));
        expect(rows[0].currentRequestRef).toEqual({ kind: 'permission', requestId: 'pending', turnId: 'turn-0' });
        let changedReferences = 0;
        for (let publication = 0; publication < 5; publication++) {
            for (const [index, source] of sources.entries()) {
                const previous = rows[index];
                // List refreshes may change unrelated activity and recreate the held Agent tuple.
                const next = buildSessionListRenderableFromSession({ ...source, seq: source.seq + publication + 1,
                    updatedAt: source.updatedAt + publication + 1,
                    agentState: { requests: { ...source.agentState!.requests } },
                }, previous, []);
                if (next.currentRequestRef !== previous.currentRequestRef) changedReferences++;
                rows[index] = next;
            }
        }
        expect(changedReferences).toBe(0);
        const replacement = buildSessionListRenderableFromSession({ ...sources[0], agentStateVersion: 1,
            agentState: { requests: { pending: { kind: 'permission', tool: 'Bash', arguments: {}, createdAt: 10, turnId: 'turn-new' } } },
        }, rows[0], []);
        expect(replacement.currentRequestRef).not.toBe(rows[0].currentRequestRef);
        expect(replacement.currentRequestRef?.turnId).toBe('turn-new');
        const settled = buildSessionListRenderableFromSession({ ...sources[0], agentStateVersion: 2,
            agentState: { requests: {} },
        }, replacement, []);
        expect(settled.currentRequestRef).toBeNull();
        expect(preserveSessionListRenderableStaleFields(settled, { ...rows[0], updatedAt: 5_000 }).currentRequestRef).toBeNull();
    });

    it('retains omitted empty request flags only for an otherwise unchanged row', () => {
        const previous = buildRenderable({ id: 'empty-request-projection',
            encryptedContentAvailability: 'ready',
            hasPendingPermissionRequests: false, hasPendingUserActionRequests: false,
        });
        const { hasPendingPermissionRequests: _permission, hasPendingUserActionRequests: _action, ...omitted } = previous;
        expect(preserveSessionListRenderableStaleFields(previous, omitted)).toBe(previous);
        const replacedOwnerProjection = { kind: 'owner', ownerMetadataEnvelope: { t: 'plain', v: { v: 1 } },
            ownerMetadata: { v: 1 } } satisfies SessionOwnerMetadataProjection;
        for (const changed of [
            { ...omitted, agentStateVersion: previous.agentStateVersion + 1 },
            { ...omitted, metadataVersion: previous.metadataVersion + 1 },
            { ...omitted, accessLevel: 'view' as const, access: createSessionAccessFixture('view') },
            { ...omitted, encryptedContentAvailability: 'encrypted_content_unavailable' as const },
            { ...omitted, [SESSION_OWNER_METADATA_PROJECTION]: replacedOwnerProjection },
        ]) {
            const next = preserveSessionListRenderableStaleFields(previous, changed);
            expect(next).not.toBe(previous);
            expect(next.hasPendingPermissionRequests).toBeUndefined();
            expect(next.hasPendingUserActionRequests).toBeUndefined();
        }
        expect(preserveSessionListRenderableStaleFields(previous, { ...omitted,
            hasPendingPermissionRequests: true, hasPendingUserActionRequests: true,
        })).toMatchObject({ hasPendingPermissionRequests: true, hasPendingUserActionRequests: true });
        const observedEmpty = { ...previous, pendingRequestObservedAt: 100 };
        const newerObservation = preserveSessionListRenderableStaleFields(observedEmpty, {
            ...omitted, pendingRequestObservedAt: 200,
        });
        expect(newerObservation.pendingRequestObservedAt).toBe(200);
        expect(newerObservation.hasPendingPermissionRequests).toBeUndefined();
        expect(newerObservation.hasPendingUserActionRequests).toBeUndefined();
    });

    it('admits cleared pending flags on a privacy layout contraction with reset versions', () => {
        const previous = buildRenderable({
            id: 's_contracted', metadataLayoutVersion: 0, metadataVersion: 9, agentStateVersion: 8,
            hasPendingPermissionRequests: true, pendingRequestObservedAt: 500,
        });
        const incoming = { ...previous, metadataLayoutVersion: 1, metadataVersion: 1, agentStateVersion: 1,
            hasPendingPermissionRequests: false, pendingRequestObservedAt: null };
        expect(preserveSessionListRenderableStaleFields(previous, incoming)).toMatchObject({
            metadataLayoutVersion: 1, agentStateVersion: 1, hasPendingPermissionRequests: false,
            pendingRequestObservedAt: null,
        });
    });

    it('admits a newer request version even when its observation timestamp is older', () => {
        const previous = buildRenderable({
            id: 's_newer', agentStateVersion: 2, hasPendingPermissionRequests: true, pendingRequestObservedAt: 500,
        });
        expect(preserveSessionListRenderableStaleFields(previous, {
            ...previous, agentStateVersion: 3, hasPendingPermissionRequests: false, pendingRequestObservedAt: 100,
        })).toMatchObject({ agentStateVersion: 3, hasPendingPermissionRequests: false, pendingRequestObservedAt: 100 });
    });

    it('keeps settled pending flags when an older request version has a later unrelated update time', () => {
        const settled = buildRenderable({
            id: 's_settled', active: true, agentStateVersion: 3, updatedAt: 300,
            hasPendingPermissionRequests: false, hasPendingUserActionRequests: false, pendingRequestObservedAt: null,
        });
        const result = preserveSessionListRenderableStaleFields(settled, {
            ...settled, agentStateVersion: 2, updatedAt: 400,
            hasPendingPermissionRequests: true, hasPendingUserActionRequests: true, pendingRequestObservedAt: 100,
        });
        expect(result).toMatchObject({
            agentStateVersion: 3, hasPendingPermissionRequests: false, hasPendingUserActionRequests: false,
            pendingRequestObservedAt: null,
        });
    });
    it('reads forward shared Bot metadata without admitting owner facts or malformed known markers', () => {
        const session = {
            metadataLayoutVersion: 1,
            accessLevel: 'view',
            access: createSessionAccessFixture('view'),
            metadata: { v: 1, bot: { kind: 'bot', futureMarkerField: true }, futureSharedField: true },
        } as unknown as Pick<Session, 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'accessLevel' | 'access'>;
        expect(readSessionListRenderableSourceMetadata(session)).toEqual({ v: 1, bot: { kind: 'bot' } });
        expect(readSessionListRenderableSourceMetadata({ ...session,
            metadata: { v: 1, bot: { kind: 'ordinary' } } as unknown as Session['metadata'],
        })).toBeNull();
    });
    it('reuses a shared empty flags object when there are no requests', () => {
        const first = derivePendingRequestFlagsFromAgentState(null);
        const second = derivePendingRequestFlagsFromAgentState(undefined);
        const third = derivePendingRequestFlagsFromAgentState({
            requests: {},
            completedRequests: {},
        } as any);

        expect(first).toBe(second);
        expect(second).toBe(third);
        expect(first).toEqual({
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: false,
        });
    });

    it('treats legacy AskUserQuestion requests without kind as user actions', () => {
        const flags = derivePendingRequestFlagsFromAgentState({
            requests: {
                req1: {
                    tool: 'AskUserQuestion',
                    arguments: {},
                    createdAt: 1,
                },
            },
            completedRequests: {},
        } as any);

        expect(flags).toEqual({
            hasPendingPermissionRequests: false,
            hasPendingUserActionRequests: true,
        });
    });
});

describe('preserveSessionListRenderableStaleFields', () => {
    it.each([
        ['name', { name: 'Alicia' }],
        ['supporter ring', { supporter: true as const }],
    ])('does not reuse a renderable when only the responsible Account %s changes', (_field, change) => {
        const previous = buildSessionListRenderableFromSession(createSessionFixture({
            id: 's_responsible_summary',
            latestReadyEventSeq: null,
            latestReadyEventAt: null,
            responsibleAccountId: 'account-alice',
            responsibleAccount: {
                kind: 'account', accountId: 'account-alice', name: 'Alice', firstName: 'Alice', lastName: null, username: 'alice', avatarUrl: null,
            },
        }));
        const next = {
            ...previous,
            responsibleAccount: {
                kind: 'account', accountId: 'account-alice', name: 'Alice', firstName: 'Alice', lastName: null, username: 'alice', avatarUrl: null,
                ...change,
            },
        } satisfies SessionListRenderableSession;

        expect(areSessionListRenderablesEqual(previous, next)).toBe(false);
        expect(preserveSessionListRenderableStaleFields(previous, next)).toBe(next);
    });

    it('reuses the previous renderable when the rebuilt one is field-identical', () => {
        // A projection pass re-derives every renderable, so an unchanged session still arrives as a
        // fresh object. Handing that on defeats identity all the way up the session list: the row is
        // rebuilt around it, then the array, then the whole list re-renders. Measured on the preview
        // build: ~4000 field-identical rebuilds per 12s idle, 99.8% of which changed nothing, and 18
        // list re-renders for a single genuinely-changed session.
        const metadataFields = {
            path: '/repo',
            homeDir: '/home/user',
            host: 'host-a',
            machineId: 'machine-a',
            flavor: 'codex',
        };
        const previous = buildRenderable({
            id: 's_identity',
            metadata: { ...metadataFields },
            metadataVersion: 7,
        });
        const rebuiltButEqual = buildRenderable({
            id: 's_identity',
            metadata: { ...metadataFields },
            metadataVersion: 7,
        });
        expect(rebuiltButEqual).not.toBe(previous);

        expect(preserveSessionListRenderableStaleFields(previous, rebuiltButEqual)).toBe(previous);
    });

    it('takes the new renderable when a field actually changed', () => {
        const previous = buildRenderable({
            id: 's_changed',
            metadata: { path: '/repo', flavor: 'codex' },
            metadataVersion: 7,
        });
        const changed = buildRenderable({
            id: 's_changed',
            metadata: { path: '/repo', flavor: 'claude' },
            metadataVersion: 8,
        });

        const result = preserveSessionListRenderableStaleFields(previous, changed);

        expect(result.metadata?.flavor).toBe('claude');
    });

    it('retains the incoming metadata layout when no stale owner metadata is being preserved', () => {
        const previous = buildRenderable({
            id: 's_layout',
            metadataLayoutVersion: 0,
            metadata: { path: '/repo', flavor: 'codex' },
        });
        const next = buildRenderable({
            id: 's_layout',
            metadataLayoutVersion: 1,
            // Layout version 1 carries the shared summary projection instead of the
            // classic owner metadata shape the `Session['metadata']` type describes.
            metadata: { v: 1, summary: { text: 'Shared', updatedAt: 2 } } as unknown as Session['metadata'],
            access: {
                role: 'recipient',
                level: 'view',
                capabilities: createSessionAccessFixture('view').capabilities,
            },
        });

        expect(preserveSessionListRenderableStaleFields(previous, next).metadataLayoutVersion).toBe(1);
    });

    it.each(['replacement', 'patch'] as const)('keeps an observed title through a title-less %s', (mode) => {
        const previous = buildRenderable({
            id: 's_title', serverId: 'home', metadataVersion: 4, active: true,
            metadata: { path: '/work/project', summaryText: 'Reply exactly: Stop QA ready.' },
        });
        const incoming = {
            ...previous, metadataVersion: 5, active: false, activeAt: 2, updatedAt: 2,
            metadata: { path: '/work/project' },
        };
        const reconciled = mode === 'patch'
            ? applySessionListRenderablePatch(previous, incoming)
            : preserveSessionListRenderableStaleFields(previous, incoming);

        expect(reconciled).toMatchObject({
            active: false,
            metadataVersion: 5,
            metadata: { summaryText: 'Reply exactly: Stop QA ready.' },
        });

        const rename = { ...incoming, metadataVersion: 6, metadata: { ...incoming.metadata, summaryText: 'Rename received' } };
        const renamed = mode === 'patch'
            ? applySessionListRenderablePatch(reconciled, rename)
            : preserveSessionListRenderableStaleFields(reconciled, rename);
        expect(renamed.metadata?.summaryText).toBe('Rename received');
    });

    it.each(['replacement', 'patch'] as const)('drops a stored title that was removed, and keeps one the transcript supplied, on %s', (mode) => {
        const settle = (previous: SessionListRenderableSession, next: SessionListRenderableSession) => mode === 'patch'
            ? applySessionListRenderablePatch(previous, next)
            : preserveSessionListRenderableStaleFields(previous, next);
        const untitled = createSessionFixture({ id: 's_removed_title', metadataVersion: 2,
            metadata: { path: '/work/project', host: 'work', summary: undefined } });
        const titled = { ...untitled, metadataVersion: 1,
            metadata: { ...untitled.metadata!, summary: { text: 'Named by its Agent', updatedAt: 1 } } };
        const stored = buildSessionListRenderableFromSession(titled);
        expect(stored.metadata?.summaryText).toBe('Named by its Agent');

        // An unopened refresh says nothing about the title.
        const unopened = settle(stored, buildSessionListRenderableFromSession(
            { ...untitled, metadata: null, metadataUndecided: true, metadataVersion: 1, updatedAt: untitled.updatedAt + 1 }, stored));
        expect(unopened.metadata?.summaryText).toBe('Named by its Agent');

        // The opened newer document no longer has one: it was taken away.
        const removed = settle(unopened, buildSessionListRenderableFromSession(untitled, unopened));
        expect(removed.metadata?.summaryText ?? null).toBeNull();

        const fromTranscript = buildSessionListRenderableFromSession({ ...untitled, metadataVersion: 1 }, undefined, [
            { kind: 'user-text', id: 'first', localId: null, createdAt: 1, text: 'Fix the red tests' },
        ]);
        expect(fromTranscript.metadata?.summaryText).toBe('Fix the red tests');
        expect(settle(fromTranscript, buildSessionListRenderableFromSession(untitled, fromTranscript)).metadata?.summaryText)
            .toBe('Fix the red tests');
    });

    it.each(['replacement', 'patch'] as const)('does not bring a title across changed document custody on %s', (mode) => {
        const admission = { scope: 'home:account', metadataLayoutVersion: 1, metadataAudience: 'owner',
            encryptionMode: 'e2ee', dataEncryptionKey: 'key-1' } as const;
        const previous = buildRenderable({
            id: 's_title', serverId: 'home', metadataLayoutVersion: 1, metadataVersion: 4,
            metadata: { path: '/work/project', summaryText: 'Private title' },
            [SESSION_LIST_DOCUMENT_ADMISSION]: admission,
        });
        const incoming = {
            ...previous,
            metadataVersion: 5,
            metadata: { path: '/work/project' },
            [SESSION_LIST_DOCUMENT_ADMISSION]: { ...admission, dataEncryptionKey: 'key-2' },
        };
        const reconciled = mode === 'patch'
            ? applySessionListRenderablePatch(previous, incoming)
            : preserveSessionListRenderableStaleFields(previous, incoming);

        expect(reconciled.metadata?.summaryText).toBeUndefined();
    });

    it.each(['replacement', 'patch'] as const)('keeps unread based on admitted metadata through a %s', (mode) => {
        const previous = buildRenderable({
            id: 's_metadata_unread', seq: 10, latestReadyEventSeq: 10, latestTurnStatus: 'completed',
            hasUnreadMessages: false, metadataVersion: 3,
            metadata: { path: '/current', readStateV1: { v: 1, sessionSeq: 10, pendingActivityAt: 0, updatedAt: 400 } },
        });
        const incoming = { ...previous, updatedAt: 500, metadataVersion: 2, hasUnreadMessages: true,
            metadata: { path: '/older', readStateV1: { v: 1 as const, sessionSeq: 0, pendingActivityAt: 0, updatedAt: 200 } },
        };
        const result = mode === 'patch'
            ? applySessionListRenderablePatch(previous, incoming)
            : preserveSessionListRenderableStaleFields(previous, incoming);
        expect(result.metadata).toBe(previous.metadata);
        expect(result.hasUnreadMessages).toBe(false);
    });

    it.each([
        { previousRead: 0, read: 0, ready: null, unread: true },
        { previousRead: 0, read: 3, ready: null, unread: false },
        { previousRead: 0, read: 10, ready: null, unread: false },
        { previousRead: 5, read: 5, ready: 5, unread: true },
    ].flatMap(testCase => (['replacement', 'patch'] as const).map(mode => ({ ...testCase, mode }))))(
        'reconciles unknown transcript unread through a $mode (read: $previousRead → $read, ready: $ready)',
        ({ mode, previousRead, read, ready, unread }) => {
        const previous = buildRenderable({ id: 's_unknown_activity', seq: 10,
            latestTurnStatus: 'in_progress', latestReadyEventSeq: ready,
            lastViewedSessionSeq: previousRead, hasUnreadMessages: true,
            metadataVersion: 3, metadata: { path: '/repo' },
        });
        const incoming = { ...previous, metadataVersion: 2, metadata: { path: '/older' },
            lastViewedSessionSeq: read, hasUnreadMessages: false,
        };
        const result = mode === 'patch'
            ? applySessionListRenderablePatch(previous, incoming)
            : preserveSessionListRenderableStaleFields(previous, incoming);
        expect(result.hasUnreadMessages).toBe(unread);
    });

    it('keeps metadata-unavailable settled state across placeholder replacements', () => {
        const previous = buildRenderable({
            id: 's_unavailable',
            metadata: null,
            metadataVersion: 2,
            metadataUnavailable: true,
        } as Partial<SessionListRenderableSession> & { id: string; metadataUnavailable: true });
        const next = preserveSessionListRenderableStaleFields(
            previous,
            buildRenderable({
                id: 's_unavailable',
                metadata: null,
                metadataVersion: 2,
            }),
        );

        expect((next as { metadataUnavailable?: boolean }).metadataUnavailable).toBe(true);
    });

    it('preserves stale metadata instead of metadata-unavailable state when safe metadata exists', () => {
        const previousMetadata = {
            path: '/repo',
            homeDir: '/home/user',
            host: 'host-a',
            machineId: 'machine-a',
            flavor: 'codex',
        };
        const previous = buildRenderable({
            id: 's_stale',
            metadata: previousMetadata,
            metadataVersion: 4,
            metadataUnavailable: true,
        } as Partial<SessionListRenderableSession> & { id: string; metadataUnavailable: true });
        const next = preserveSessionListRenderableStaleFields(
            previous,
            buildRenderable({
                id: 's_stale',
                metadata: null,
                metadataVersion: 5,
            }),
        );

        expect(next.metadata).toBe(previousMetadata);
        expect(next.metadataVersion).toBe(4);
        expect((next as { metadataUnavailable?: boolean }).metadataUnavailable).not.toBe(true);
    });

    it('does not preserve stale metadata across an explicit unavailable contraction', () => {
        const previous = buildRenderable({
            id: 's_locked',
            metadata: {
                path: '/private/repo',
                host: 'private-host',
            },
            metadataVersion: 4,
        });
        const next = preserveSessionListRenderableStaleFields(
            previous,
            buildRenderable({
                id: 's_locked',
                metadata: null,
                metadataVersion: 5,
                metadataUnavailable: true,
            } as Partial<SessionListRenderableSession> & {
                id: string;
                metadataUnavailable: true;
            }),
        );

        expect(next.metadata).toBeNull();
        expect(next.metadataVersion).toBe(5);
        expect(next.metadataUnavailable).toBe(true);
    });

    it('preserves ready metadata and known unread across unread-unknown replacements', () => {
        const previous = buildRenderable({
            id: 's_ready',
            seq: 10,
            lastViewedSessionSeq: 8,
            latestTurnStatus: 'in_progress',
            latestReadyEventSeq: 9,
            latestReadyEventAt: 9_000,
            hasUnreadMessages: true,
        });
        const next = preserveSessionListRenderableStaleFields(
            previous,
            buildRenderable({
                id: 's_ready',
                seq: 10,
                lastViewedSessionSeq: 8,
                latestTurnStatus: 'in_progress',
                latestReadyEventSeq: null,
                latestReadyEventAt: null,
                hasUnreadMessages: false,
            }),
        );

        expect(next.latestReadyEventSeq).toBe(9);
        expect(next.latestReadyEventAt).toBe(9_000);
        expect(next.hasUnreadMessages).toBe(true);
    });
});

describe('buildSessionListRenderableFromSession', () => {
    it.each([
        { flavor: 'claude', runtimeDescriptorV1: { v: 1 as const, agentId: 'codex', agent: {}, provider: {} } },
        { codexSessionId: 'native-codex-session' },
    ])('preserves canonical legacy Agent identity when compacting metadata: %j', (identity) => {
        const session = createSessionFixture({ metadataLayoutVersion: 0,
            metadata: { path: '/repo', host: 'home', ...identity } });
        expect(buildSessionListRenderableFromSession(session).metadata?.flavor).toBe('codex');
    });


    // Immutable server-v0.2.11 (98ea8fb) projected the Session-scoped cursor
    // and owner metadata for both owners and `share` recipients. These vectors
    // pin the UI's bounded pre-viewer compatibility decision.
    it('keeps a released shared-recipient row quiet despite owner legacy read facts', () => {
        expect(deriveSessionListRenderableHasUnreadMessagesFromSession({
            seq: 8,
            lastViewedSessionSeq: 2,
            accessLevel: 'view',
            metadata: {
                path: '/repo',
                host: 'host',
                readStateV1: { v: 1, sessionSeq: 2, pendingActivityAt: 0, updatedAt: 1 },
            },
            latestReadyEventSeq: 8,
        })).toBe(false);
    });

    it('retains released unread behavior for a proven pre-viewer owner row', () => {
        expect(deriveSessionListRenderableHasUnreadMessagesFromSession({
            seq: 8,
            lastViewedSessionSeq: 2,
            metadata: {
                path: '/repo',
                host: 'host',
                readStateV1: { v: 1, sessionSeq: 2, pendingActivityAt: 0, updatedAt: 1 },
            },
            latestReadyEventSeq: 8,
        })).toBe(true);
    });

    it('keeps a valid current viewer projection authoritative over legacy scalars', () => {
        expect(deriveSessionListRenderableHasUnreadMessagesFromSession({
            seq: 8,
            lastViewedSessionSeq: 2,
            metadata: null,
            latestReadyEventSeq: 8,
            viewer: {
                latestFailureSeq: null,
                readState: { state: 'not_started' },
                relevance: { relevant: false, reasons: [] },
                attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' },
                follow: { follows: false, notificationLevel: null },
                notification: { level: 'none', source: 'none' },
            },
        })).toBe(false);
    });

    it('shows new content of a conversation that stays with its Agent, which the Home cannot know', () => {
        const viewer = (state: 'tracking' | 'not_started') => ({
            latestFailureSeq: null,
            readState: state === 'tracking' ? { state, lastViewedSessionSeq: 0, unreadSince: null } : { state },
            relevance: { relevant: true, reasons: [] },
            attention: { needsAttention: false, reasons: [], primary: null, presentation: 'full' as const },
            follow: { follows: false, notificationLevel: null },
            notification: { level: 'none' as const, source: 'none' as const },
        });
        const metadata = (viewedProgressToken: string) => ({
            path: '/repo', host: 'host', externalSessionV1: canonicalExternalSessionLink,
            externalSessionAttentionV1: { v: 1 as const, observedProgressToken: '2:b', observedAtMs: 2, viewedProgressToken },
        });
        const isUnread = (viewed: string, state: 'tracking' | 'not_started' = 'tracking') =>
            deriveSessionListRenderableHasUnreadMessagesFromSession({
                seq: 0, lastViewedSessionSeq: 0, metadata: metadata(viewed), viewer: viewer(state),
            });
        expect(isUnread('1:a')).toBe(true);
        expect(isUnread('2:b')).toBe(false);
        // Somebody who doesn't follow the Session isn't told.
        expect(isUnread('1:a', 'not_started')).toBe(false);

        // A later update that carries no metadata (a turn began) leaves it unread.
        expect(deriveSessionListRenderableHasUnreadMessagesFromMetadataPatch({
            viewer: viewer('tracking'), metadata: undefined, rowMetadata: metadata('1:a'), nextSessionSeq: 0, recomputeUnread: true,
        })).toBe(true);
    });

    it('fails a malformed current viewer projection closed instead of reviving owner legacy facts', () => {
        expect(deriveSessionListRenderableHasUnreadMessagesFromSession({
            seq: 8,
            lastViewedSessionSeq: 2,
            metadata: null,
            latestReadyEventSeq: 8,
            viewer: {
                readState: { state: 'tracking', lastViewedSessionSeq: '2', unreadSince: null },
            } as never,
        })).toBe(false);
    });

    it('projects the audience collaborator fact onto the Home-qualified list row', () => {
        // The transcript's authorship owner reads this row for the exact Home
        // (`useSessionMessageAuthorshipScope`), so a row that never carries the
        // fact suppresses every Account byline on a Home-scoped transcript.
        const shared = buildSessionListRenderableFromSession({
            id: 'audience-shared', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
            metadata: null, metadataVersion: 1, agentState: null, agentStateVersion: 0,
            thinking: false, thinkingAt: 0, presence: 'online',
            hasOtherNamedCollaborator: true,
        } as Session);
        const solo = buildSessionListRenderableFromSession({
            id: 'audience-solo', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
            metadata: null, metadataVersion: 1, agentState: null, agentStateVersion: 0,
            thinking: false, thinkingAt: 0, presence: 'online',
            hasOtherNamedCollaborator: false,
        } as Session);
        const unknown = buildSessionListRenderableFromSession({
            id: 'audience-unknown', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
            metadata: null, metadataVersion: 1, agentState: null, agentStateVersion: 0,
            thinking: false, thinkingAt: 0, presence: 'online',
        } as Session);

        expect(shared.hasOtherNamedCollaborator).toBe(true);
        expect(solo.hasOtherNamedCollaborator).toBe(false);
        // Absent stays absent, like its `responsibleAccount*` siblings, so a
        // Session acquired without audience facts is not pinned to "solo".
        expect(Object.prototype.hasOwnProperty.call(unknown, 'hasOtherNamedCollaborator')).toBe(false);
        // A Session that gains a collaborator must not reuse the solo row.
        expect(areSessionListRenderablesEqual(solo, { ...solo, hasOtherNamedCollaborator: true })).toBe(false);
    });

    it('keeps the owner-readable Agent headline on the Home-qualified list row', () => {
        const headline = {
            v: 1 as const,
            backendId: 'claude',
            updatedAt: 100,
            activeEntries: [{
                entryId: 'workflow_agent:wf_1:toolu_1',
                kind: 'workflow_agent' as const,
                title: 'Home A review',
                status: 'running' as const,
                updatedAt: 100,
            }],
        };
        const renderable = buildSessionListRenderableFromSession({
            id: 'same-id',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: { path: '/repo', host: 'tester.local', sessionAgentActivityHeadlineV1: headline },
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as Session);

        expect(renderable.agentActivityHeadline).toEqual(headline);
    });

    it('does not suppress an Agent-headline-only concurrent row update as heartbeat progress', () => {
        const previous = buildSessionListRenderableFromSession({
            id: 'same-id', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
            metadata: {
                path: '/repo', host: 'tester.local',
                sessionAgentActivityHeadlineV1: { v: 1, backendId: 'claude', updatedAt: 1, activeEntries: [] },
            },
            metadataVersion: 1, agentState: null, agentStateVersion: 0, thinking: false, thinkingAt: 0, presence: 'online',
        } as Session);
        const next = buildSessionListRenderableFromSession({
            id: 'same-id', seq: 1, createdAt: 1, updatedAt: 1, active: true, activeAt: 1,
            metadata: {
                path: '/repo', host: 'tester.local',
                sessionAgentActivityHeadlineV1: {
                    v: 1, backendId: 'claude', updatedAt: 2,
                    activeEntries: [{ entryId: 'workflow_agent:wf_1:toolu_1', kind: 'workflow_agent', title: 'Fresh', status: 'running', updatedAt: 2 }],
                },
            },
            metadataVersion: 1, agentState: null, agentStateVersion: 0, thinking: false, thinkingAt: 0, presence: 'online',
        } as Session);

        expect(areSessionListRenderablesEqual(previous, next)).toBe(false);
        expect(isSessionListRenderableWarmCacheProgressOnlyChange(previous, next)).toBe(false);
    });

    it('projects layout-v1 owner-private list facts from the canonical owner view', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 'layout1-owner',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: { text: 'Shared title', updatedAt: 1 },
                agentPresentation: { agentId: 'claude' },
            } as unknown as Session['metadata'],
            ownerMetadataView: {
                name: 'Owner name',
                path: '/owner/private/repo',
                homeDir: '/owner',
                host: 'owner.local',
                machineId: 'owner-machine',
                flavor: 'codex',
                runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: {}, provider: {} },
            } as Session['metadata'],
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        } as Session);

        expect(renderable.metadata).toMatchObject({
            name: 'Owner name',
            path: '/owner/private/repo',
            homeDir: '/owner',
            host: 'owner.local',
            machineId: 'owner-machine',
            flavor: 'claude',
        });
        expect(renderable.metadataUnavailable).not.toBe(true);
    });

    it('keeps layout-v1 participant renderables on strict shared metadata without owner facts', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 'layout1-participant',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            accessLevel: 'view',
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: { text: 'Shared title', updatedAt: 1 },
                agentPresentation: { agentId: 'claude' },
            } as unknown as Session['metadata'],
            ownerMetadataView: {
                name: 'Forbidden owner name',
                path: '/owner/private/repo',
                homeDir: '/owner',
                host: 'owner.local',
                machineId: 'owner-machine',
            } as Session['metadata'],
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        } as Session);

        expect(renderable.metadata).toEqual({
            name: undefined,
            summaryText: 'Shared title',
            summaryTextStored: true,
            sessionWorkspaceLocationV1: null,
            path: '',
            homeDir: null,
            host: null,
            machineId: null,
            flavor: 'claude',
            externalSessionV1: null,
            externalAgentObservationV1: null,
            readStateV1: null,
            hiddenSystemSession: false,
            sessionDirectoryV1: null,
            terminalControlServiceabilityV1: null,
        });
        expect(renderable.metadataUnavailable).not.toBe(true);
    });

    it('distinguishes a retained legacy display from an unavailable legacy row after a failed open', () => {
        const session = createSessionFixture({
            id: 'legacy-failed-open',
            metadataLayoutVersion: 0,
            metadataVersion: 2,
            metadata: { name: 'Visible legacy session', path: '/legacy', host: 'host' },
        });
        const previous = buildSessionListRenderableFromSession(session);
        const failedOpen = {
            ...session,
            metadataVersion: 3,
            metadata: null,
            metadataUnavailable: true,
            encryptedContentAvailability: 'encrypted_content_unavailable' as const,
        };

        expect(buildSessionListRenderableFromSession(failedOpen)).toMatchObject({
            metadata: null,
            metadataVersion: 3,
            metadataUnavailable: true,
            encryptedContentAvailability: 'encrypted_content_unavailable',
        });
        const retained = buildSessionListRenderableFromSession(failedOpen, previous);
        expect(retained).toMatchObject({
            metadata: { name: 'Visible legacy session', path: '/legacy' },
            metadataVersion: 2,
            encryptedContentAvailability: 'encrypted_content_unavailable',
        });
        expect(retained.metadataUnavailable).not.toBe(true);
    });

    it('marks a layout-v1 owner row unavailable when its owner view is absent', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 'layout1-owner-list-shell',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadataLayoutVersion: 1,
            metadata: {
                v: 1,
                summary: { text: 'Shared title', updatedAt: 1 },
            } as unknown as Session['metadata'],
            ownerMetadataView: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        } as Session);

        expect(renderable.metadata).toBeNull();
        expect(renderable.metadataUnavailable).toBe(true);
    });

    it('does not use raw updatedAt as meaningful activity for inactive rows', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_inactive_churn',
            seq: 4,
            lastViewedSessionSeq: 4,
            createdAt: 1_000,
            updatedAt: 50_000,
            active: false,
            activeAt: 0,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 1_000,
            thinking: false,
            thinkingAt: 0,
            presence: 0,
        } satisfies Session);

        expect(renderable.meaningfulActivityAt).toBe(1_000);
    });

    it('projects the first user message as a transient title fallback when metadata has no display title', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_prompt_title_fallback',
            seq: 2,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            archivedAt: null,
            metadata: {
                path: '/Users/leeroy/Documents/Development/happier/dev',
                host: 'leeroy-mbp',
                homeDir: '/Users/leeroy',
            },
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } satisfies Session, undefined, [{
            id: 'm-user',
            kind: 'user-text',
            seq: 1,
            localId: null,
            createdAt: 1,
            text: 'QA detail/title/tool/turn-state audit 2026-07-01. Reply exactly QA_DETAIL_AUDIT_OK.',
        }]);

        expect(renderable.metadata?.summaryText).toBe('QA detail/title/tool/turn-state audit 2026-07-01. Reply exactly QA_DETAIL_AUDIT_OK.');
    });

    it('says in words why a check declined an Action when that is the first message', () => {
        const title = (message: string) => buildSessionListRenderableFromSession(createSessionFixture({ metadata: { path: '/repo', host: 'machine' } }), undefined, [{
            kind: 'user-text', id: 'declined', localId: 'approval-result:artifact-1', createdAt: 1,
            text: JSON.stringify({ actionId: 'browser.workspace.open', status: 'rejected',
                execution: { executedAtMs: 2, ok: false, errorCode: 'action_interception_rejected', details: { message } } }),
            meta: { happierProvenanceV1: { v: 1, kind: 'host', producer: 'sessionAction' } },
        }]).metadata?.summaryText;
        expect(title('command_failed')).toContain(t('workflows.problem.commandFailed'));
        expect(title('The kitchen is closed.')).toContain('The kitchen is closed.');
    });

    it('treats terminal turn projection as authoritative over legacy thinking in renderable state', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_terminal_thinking',
            seq: 4,
            lastViewedSessionSeq: 4,
            createdAt: 1,
            updatedAt: 10_000,
            meaningfulActivityAt: 9_500,
            active: true,
            activeAt: 10_000,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 9_500,
            thinking: true,
            thinkingAt: 10_000,
            presence: 'online',
        } as Session);

        expect(renderable.thinking).toBe(false);
        expect(renderable.thinkingAt).toBe(9_500);
        expect(renderable.meaningfulActivityAt).toBe(9_500);
        expect(renderable.latestTurnStatus).toBe('completed');
    });

    it('does not mark cache-only non-terminal rows unread from raw session seq when transcript activity is unavailable', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_unhydrated_usage_tail',
            seq: 946,
            lastViewedSessionSeq: 945,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'in_progress',
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasUnreadMessages).toBe(false);
    });

    it('marks cache-only rows unread from ready metadata when ready seq is newer than the cursor', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_ready_unread',
            seq: 946,
            lastViewedSessionSeq: 945,
            latestReadyEventSeq: 946,
            latestReadyEventAt: 2_000,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'in_progress',
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        } as any);

        expect(renderable.hasUnreadMessages).toBe(true);
    });

    it('does not keep rows unread for trailing non-displayable session activity after visible messages are read', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_read_usage_tail',
            seq: 946,
            lastViewedSessionSeq: 945,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'in_progress',
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any, undefined, [{
            id: 'm-visible',
            kind: 'agent-text',
            seq: 945,
            localId: null,
            createdAt: 1,
            text: 'Visible final assistant message',
        }]);

        expect(renderable.hasUnreadMessages).toBe(false);
    });

    it('does not treat trailing connected-service auth maintenance events as unread or meaningful activity', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_auth_maintenance_tail',
            seq: 946,
            lastViewedSessionSeq: 945,
            createdAt: 1,
            updatedAt: 10_000,
            active: true,
            activeAt: 10_000,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'in_progress',
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any, undefined, [
            {
                id: 'm-visible',
                kind: 'agent-text',
                seq: 945,
                localId: null,
                createdAt: 1_000,
                text: 'Visible assistant message',
            },
            {
                id: 'm-auth',
                kind: 'agent-event',
                localId: null,
                seq: 946,
                createdAt: 9_000,
                event: {
                    type: 'connected-service-account-switch',
                    serviceId: 'openai-codex',
                    groupId: 'group-1',
                    fromProfileId: 'profile-a',
                    toProfileId: 'profile-b',
                    reason: 'usage_limit',
                },
            },
        ]);

        expect(renderable.hasUnreadMessages).toBe(false);
        expect(renderable.meaningfulActivityAt).toBe(1_000);
    });

    it('does not use raw terminal session seq when trailing connected-service auth maintenance is projected', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_terminal_auth_maintenance_tail',
            seq: 946,
            lastViewedSessionSeq: 945,
            createdAt: 1,
            updatedAt: 10_000,
            active: true,
            activeAt: 10_000,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: 10_000,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any, undefined, [
            {
                id: 'm-visible',
                kind: 'agent-text',
                seq: 945,
                localId: null,
                createdAt: 1_000,
                text: 'Visible assistant message',
            },
            {
                id: 'm-auth',
                kind: 'agent-event',
                localId: null,
                seq: 946,
                createdAt: 9_000,
                event: {
                    type: 'connected-service-account-switch',
                    serviceId: 'openai-codex',
                    groupId: 'group-1',
                    fromProfileId: 'profile-a',
                    toProfileId: 'profile-b',
                    reason: 'usage_limit',
                },
            },
        ]);

        expect(renderable.hasUnreadMessages).toBe(false);
        expect(renderable.meaningfulActivityAt).toBe(1_000);
    });

    it('keeps rows unread when a displayable message is newer than the cursor', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_unread_visible',
            seq: 946,
            lastViewedSessionSeq: 944,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            latestTurnStatus: 'in_progress',
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any, undefined, [{
            id: 'm-visible',
            kind: 'agent-text',
            seq: 945,
            localId: null,
            createdAt: 1,
            text: 'Visible assistant message',
        }]);

        expect(renderable.hasUnreadMessages).toBe(true);
    });

    it('keeps read-state actions derived from the projected session cursor', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_read',
            seq: 4,
            lastViewedSessionSeq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            archivedAt: null,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        } satisfies Session);

        expect(resolveSessionReadStateAction(renderable)).toEqual({
            kind: 'mark-unread',
            visible: true,
            targetState: 'unread',
        });
    });

    it('offers the read-state action for compact linked Sessions with no Home messages', () => {
        const owner = createSessionFixture({ seq: 0, metadataLayoutVersion: 1, metadata: null, ownerMetadataView: null,
            access: createSessionAccessFixture('owner') });
        const compact = buildSessionListRenderableFromSession(owner);
        const row = {
            ...compact,
            metadata: {
                ...compact.metadata,
                path: '/repo',
                externalSessionV1: canonicalExternalSessionLink,
                externalSessionAttentionV1: { v: 1 as const, observedProgressToken: '2:message', viewedProgressToken: '1:message' },
            },
        };
        expect(createSessionActionTarget({ session: row }).readStateAction.kind).toBe('mark-read');
        expect(createSessionActionTarget({ session: { ...row, metadata: {
            ...row.metadata,
            externalSessionAttentionV1: { ...row.metadata.externalSessionAttentionV1, viewedProgressToken: '2:message' },
        } } }).readStateAction.kind).toBe('mark-unread');
        expect(createSessionActionTarget({ session: { ...row, seq: 4, access: createSessionAccessFixture('view'),
            latestTurnStatus: 'completed', viewer: createSessionViewerFixture({
                readState: { state: 'tracking', lastViewedSessionSeq: 4, unreadSince: null },
            }),
        } }).readStateAction.kind).toBe('mark-unread');
    });

    it('keeps read-state actions derived from projected legacy metadata', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's_legacy_read',
            seq: 4,
            latestTurnStatus: 'completed',
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            archivedAt: null,
            metadata: {
                path: '',
                host: '',
                readStateV1: { v: 1, sessionSeq: 4, pendingActivityAt: 0, updatedAt: 1 },
            },
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 1,
        } satisfies Session);

        expect(resolveSessionReadStateAction(renderable)).toEqual({
            kind: 'mark-unread',
            visible: true,
            targetState: 'unread',
        });
    });

    it('prefers projected pending-request counts when they are present on the session', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            pendingPermissionRequestCount: 2,
            pendingUserActionRequestCount: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(true);
        expect(renderable.hasPendingUserActionRequests).toBe(true);
    });

    it('still prefers projected pending-request counts when completedRequests history exists', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: {
                    old_req: {
                        tool: 'Bash',
                        arguments: { command: 'pwd' },
                        createdAt: 1,
                        completedAt: 2,
                        status: 'approved',
                    },
                },
            },
            agentStateVersion: 3,
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(true);
        expect(renderable.hasPendingUserActionRequests).toBe(false);
    });

    it('still prefers projected pending-request counts when the cached transcript only has old terminal history', () => {
        storageState.sessionMessages = {
            s1: {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-old',
                        localId: null,
                        createdAt: 50,
                        children: [],
                        tool: {
                            id: 'old_req',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'old?' },
                            createdAt: 50,
                            completedAt: 51,
                            permission: {
                                id: 'old_req',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
            },
        };

        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1_000,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: null,
            },
            agentStateVersion: 3,
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(true);
        expect(renderable.hasPendingUserActionRequests).toBe(false);
    });

    it('does not prefer projected pending-request counts when the transcript has a newer terminal outcome', () => {
        storageState.sessionMessages = {
            s1: {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-terminal',
                        localId: null,
                        createdAt: 150,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'continue?' },
                            createdAt: 150,
                            completedAt: 151,
                            permission: {
                                id: 'req1',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
            },
        };

        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 100,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: null,
            },
            agentStateVersion: 3,
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(false);
        expect(renderable.hasPendingUserActionRequests).toBe(false);
    });

    it('keeps lasting questions as attention while inactive without retaining native permission prompts', () => {
        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: false,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 1 },
                    req2: { tool: 'AskUserQuestion', kind: 'user_action', arguments: {}, createdAt: 2 },
                },
                completedRequests: null,
            },
            agentStateVersion: 0,
            pendingPermissionRequestCount: 2,
            pendingUserActionRequestCount: 1,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(false);
        expect(renderable.hasPendingUserActionRequests).toBe(true);
        expect(renderable.pendingRequestObservedAt).toBe(2);
    });

    it('does not keep stale pending flags when the transcript already marked the request canceled', () => {
        storageState.sessionMessages = {
            s1: {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-1',
                        localId: null,
                        createdAt: 100,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'continue?' },
                            createdAt: 100,
                            completedAt: 101,
                            permission: {
                                id: 'req1',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
            },
        };

        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { q: 'continue?' }, createdAt: 100 },
                },
                completedRequests: null,
            },
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(false);
        expect(renderable.hasPendingUserActionRequests).toBe(false);
    });

    it('keeps a newer pending request visible when an older transcript entry with the same id was canceled', () => {
        storageState.sessionMessages = {
            s1: {
                messages: [
                    {
                        kind: 'tool-call',
                        id: 'm-tool-1',
                        localId: null,
                        createdAt: 100,
                        children: [],
                        tool: {
                            id: 'req1',
                            name: 'AskUserQuestion',
                            state: 'error',
                            input: { q: 'continue?' },
                            createdAt: 100,
                            completedAt: 101,
                            permission: {
                                id: 'req1',
                                status: 'canceled',
                                kind: 'user_action',
                            },
                        },
                    },
                ],
            },
        };

        const renderable = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            metadata: null,
            metadataVersion: 1,
            agentState: {
                controlledByUser: null,
                requests: {
                    req1: { tool: 'AskUserQuestion', kind: 'user_action', arguments: { q: 'continue again?' }, createdAt: 200 },
                },
                completedRequests: null,
            },
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(renderable.hasPendingPermissionRequests).toBe(false);
        expect(renderable.hasPendingUserActionRequests).toBe(true);
    });

    it('reuses the previous renderable when the session data is semantically identical', () => {
        const session = {
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: {
                name: 'Repo',
                summary: { text: 'Summary' },
                path: '/home/u/repo',
                homeDir: '/home/u',
                host: 'mbp',
                machineId: 'm1',
                flavor: 'pro',
                externalSessionV1: canonicalExternalSessionLink,
                systemSessionV1: { hidden: false },
            },
            metadataVersion: 4,
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: {},
            },
            agentStateVersion: 5,
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0,
            pendingVersion: 7,
            pendingCount: 8,
            thinking: false,
            thinkingAt: 0,
            presence: 'online' as const,
            optimisticThinkingAt: null,
            owner: 'owner-a',
            accessLevel: 'edit' as const,
            canApprovePermissions: true,
        };

        const previous = buildSessionListRenderableFromSession(session as any);
        const next = buildSessionListRenderableFromSession(session as any, previous);

        expect(next).toBe(previous);
    });

    it('projects canonical external-session agent identity changes without providerId', () => {
        const baseSession = {
            id: 'external-agent-change',
            seq: 1,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: {
                path: '/home/u/repo',
                externalSessionV1: {
                    v: 1 as const,
                    agentId: 'codex',
                    machineId: 'machine-1',
                    remoteSessionId: 'remote-1',
                    source: { kind: 'codexHome' as const, home: 'user' as const },
                },
            },
            metadataVersion: 4,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online' as const,
        };

        const previous = buildSessionListRenderableFromSession(baseSession as any);
        const next = buildSessionListRenderableFromSession({
            ...baseSession,
            metadata: {
                ...baseSession.metadata,
                externalSessionV1: {
                    ...baseSession.metadata.externalSessionV1,
                    agentId: 'claude',
                },
            },
        } as any, previous);

        expect(next).not.toBe(previous);
        expect(next.metadata).not.toBe(previous.metadata);
        expect(next.metadata?.externalSessionV1).toMatchObject({
            agentId: 'claude',
            machineId: 'machine-1',
            remoteSessionId: 'remote-1',
        });
        expect(next.metadata?.externalSessionV1).not.toHaveProperty('providerId');

        const sourceChanged = buildSessionListRenderableFromSession({
            ...baseSession,
            metadata: {
                ...baseSession.metadata,
                externalSessionV1: {
                    ...baseSession.metadata.externalSessionV1,
                    agentId: 'claude',
                    source: { kind: 'codexHome', home: 'user', homePath: '/tmp/codex' },
                },
            },
        } as any, next);

        expect(sourceChanged).not.toBe(next);
        expect(sourceChanged.metadata?.externalSessionV1?.source).toEqual({
            kind: 'codexHome',
            home: 'user',
            homePath: '/tmp/codex',
        });
    });

    it('reuses the previous metadata object when only non-metadata session fields change', () => {
        const baseSession = {
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: {
                name: 'Repo',
                summary: { text: 'Summary' },
                path: '/home/u/repo',
                homeDir: '/home/u',
                host: 'mbp',
                machineId: 'm1',
                flavor: 'pro',
                externalSessionV1: canonicalExternalSessionLink,
                systemSessionV1: { hidden: false },
            },
            metadataVersion: 4,
            agentState: {
                controlledByUser: null,
                requests: {},
                completedRequests: {},
            },
            agentStateVersion: 5,
            pendingPermissionRequestCount: 1,
            pendingUserActionRequestCount: 0,
            pendingVersion: 7,
            pendingCount: 8,
            thinking: false,
            thinkingAt: 0,
            presence: 'online' as const,
            optimisticThinkingAt: null,
            owner: 'owner-a',
            accessLevel: 'edit' as const,
            canApprovePermissions: true,
        };

        const previous = buildSessionListRenderableFromSession(baseSession as any);
        const next = buildSessionListRenderableFromSession({
            ...baseSession,
            updatedAt: 3,
            presence: 3 as const,
        } as any, previous);

        expect(next).not.toBe(previous);
        expect(next.metadata).toBe(previous.metadata);
    });

    it('reuses the previous metadata object when the metadata payload is semantically identical', () => {
        const metadata = {
            name: 'Repo',
            summary: { text: 'Summary' },
            path: '/home/u/repo',
            homeDir: '/home/u',
            host: 'mbp',
            machineId: 'm1',
            flavor: 'pro',
            externalSessionV1: canonicalExternalSessionLink,
            systemSessionV1: { hidden: false },
        };

        const previous = buildSessionListRenderableMetadataComparison(metadata as any);
        const next = buildSessionListRenderableMetadataComparison(metadata as any, previous);

        expect(next).toBe(previous);
    });

    it('reuses the nested externalSessionV1 object when only unrelated metadata fields change', () => {
        const baseMetadata = {
            name: 'Repo',
            summary: { text: 'Summary' },
            path: '/home/u/repo',
            homeDir: '/home/u',
            host: 'mbp',
            machineId: 'm1',
            flavor: 'pro',
            externalSessionV1: canonicalExternalSessionLink,
            systemSessionV1: { hidden: false },
        };

        const previous = buildSessionListRenderableMetadataComparison(baseMetadata as any);
        const next = buildSessionListRenderableMetadataComparison({
            ...baseMetadata,
            summary: { text: 'Updated summary' },
        } as any, previous);

        expect(next).not.toBe(previous);
        expect(next?.externalSessionV1).toBe(previous?.externalSessionV1);
    });

    it('projects canonical pushed external-Agent observation changes into list renderables', () => {
        const workingObservation = {
            v: 1,
            qualifiedLinkIdentity: {
                v: 1,
                agent: {
                    pluginId: 'happier.opencode',
                    localId: 'opencode',
                },
                source: {
                    kind: 'opencode.server',
                    contractVersion: 1,
                },
            },
            linkGeneration: 'link-generation-1',
            status: 'working',
            observedAtMs: 1_000,
            expiresAtMs: 2_000,
        } as const;
        const baseMetadata = {
            path: '/home/u/repo',
            externalSessionV1: canonicalExternalSessionLink,
            externalAgentObservationV1: workingObservation,
        };

        const previous = buildSessionListRenderableMetadataComparison(baseMetadata as any);
        const semanticallyEqual = buildSessionListRenderableMetadataComparison({
            ...baseMetadata,
            externalAgentObservationV1: { ...workingObservation },
        } as any, previous);
        const changed = buildSessionListRenderableMetadataComparison({
            ...baseMetadata,
            externalAgentObservationV1: {
                ...workingObservation,
                status: 'waiting',
            },
        } as any, previous);

        expect(previous?.externalAgentObservationV1).toEqual(workingObservation);
        expect(semanticallyEqual).toBe(previous);
        expect(changed).not.toBe(previous);
        expect(changed?.externalAgentObservationV1?.status).toBe('waiting');
    });

    it('returns the next renderable unchanged when there is no transient state to preserve', () => {
        const previous = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 2,
            active: true,
            activeAt: 2,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);
        const next = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 3,
            active: true,
            activeAt: 3,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(preserveSessionListRenderableTransientState(previous, next)).toBe(next);
    });

    it('preserves transient visibility when the previous renderable was pinned visible', () => {
        const previous = {
            ...buildSessionListRenderableFromSession({
                id: 's1',
                seq: 1,
                createdAt: 1,
                updatedAt: 2,
                active: true,
                activeAt: 2,
                metadata: null,
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            } as any),
            keepVisibleWhenInactive: true,
        };
        const next = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 3,
            active: true,
            activeAt: 3,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as any);

        expect(preserveSessionListRenderableTransientState(previous, next)).toEqual({
            ...next,
            keepVisibleWhenInactive: true,
        });
    });

    it('returns the next renderable unchanged when transient visibility is already preserved', () => {
        const previous = {
            ...buildSessionListRenderableFromSession({
                id: 's1',
                seq: 1,
                createdAt: 1,
                updatedAt: 2,
                active: true,
                activeAt: 2,
                metadata: null,
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            } as any),
            keepVisibleWhenInactive: true,
        };
        const next = {
            ...buildSessionListRenderableFromSession({
                id: 's1',
                seq: 1,
                createdAt: 1,
                updatedAt: 3,
                active: true,
                activeAt: 3,
                metadata: null,
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                thinking: false,
                thinkingAt: 0,
                presence: 'online',
            } as any),
            keepVisibleWhenInactive: true,
        };

        expect(preserveSessionListRenderableTransientState(previous, next)).toBe(next);
    });

    it('allows the local session owner to propagate an explicit resuming marker clear', () => {
        const next = buildSessionListRenderableFromSession({
            id: 's1',
            seq: 1,
            createdAt: 1,
            updatedAt: 3,
            active: true,
            activeAt: 3,
            metadata: null,
            metadataVersion: 1,
            agentState: null,
            agentStateVersion: 0,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
            resumingAt: null,
        } as any);
        const previous = {
            ...next,
            resumingAt: 123,
        };

        expect(preserveSessionListRenderableTransientState(previous, next, {
            preserveResumingAt: false,
        })).toBe(next);
    });
});

describe('didSessionListRenderableReachabilityPeerFieldsChange', () => {
    it('ignores active metadata-version-only updates when explicit reachability targets stay stable', () => {
        const previous = buildRenderable({
            id: 's_reachability_metadata_version',
            metadataVersion: 1,
            active: true,
            metadata: {
                machineId: 'machine-a',
                host: 'host-a',
                path: '/repo',
                homeDir: '/home/alice',
                name: 'Initial title',
            } as any,
        });

        expect(didSessionListRenderableReachabilityPeerFieldsChange(previous, {
            ...previous,
            metadataVersion: 2,
            metadata: {
                ...previous.metadata,
                name: 'Updated title',
                summaryText: 'Updated non-reachability summary',
            } as any,
        })).toBe(false);
    });
});

describe('buildSessionListRenderableFromSession with transcript aggregate', () => {
    function buildTranscriptFixture() {
        const messages = [
            {
                id: 'u1',
                kind: 'user-text',
                localId: null,
                createdAt: 1_000,
                seq: 3,
                text: 'run it',
            },
            {
                id: 't1',
                kind: 'tool-call',
                localId: null,
                createdAt: 2_000,
                seq: 5,
                tool: {
                    id: 't1-tool',
                    name: 'bash',
                    state: 'running',
                    input: { command: 'ls' },
                    createdAt: 2_000,
                    startedAt: 2_000,
                    completedAt: null,
                    description: null,
                    permission: {
                        id: 't1-perm',
                        status: 'pending',
                    },
                },
                children: [],
            },
            {
                id: 'a1',
                kind: 'agent-text',
                localId: null,
                createdAt: 3_000,
                seq: 7,
                text: 'done',
            },
        ] as unknown as import("@happier-dev/session-core/messages").Message[];

        const session = {
            id: 's_aggregate',
            seq: 7,
            lastViewedSessionSeq: 3,
            createdAt: 1,
            updatedAt: 3_000,
            active: true,
            activeAt: 3_000,
            archivedAt: null,
            // No display title: exercises the transient first-user-text
            // title fallback through the aggregate.
            metadata: {
                path: '/home/u/repo',
            },
            metadataVersion: 1,
            agentState: {
                requests: {},
                completedRequests: null,
            },
            agentStateVersion: 2,
            thinking: false,
            thinkingAt: 0,
            presence: 'online',
        } as unknown as Session;

        return { session, messages };
    }

    it('derives a byte-identical renderable from the aggregate without a messages walk', async () => {
        const { buildTranscriptRenderableAggregate } = await import('./transcriptRenderableAggregate');
        const { session, messages } = buildTranscriptFixture();

        const fromMessages = buildSessionListRenderableFromSession(session, undefined, messages);
        const aggregate = buildTranscriptRenderableAggregate({
            messages,
            completedRequests: null,
        });
        const fromAggregate = buildSessionListRenderableFromSession(session, undefined, undefined, aggregate);

        expect(fromAggregate).toEqual(fromMessages);
        expect(fromMessages.hasPendingPermissionRequests).toBe(true);
        expect(fromMessages.hasUnreadMessages).toBe(true);
        expect(fromMessages.meaningfulActivityAt).toBe(3_000);
        expect(fromMessages.pendingRequestObservedAt).toBe(2_000);
        expect(fromMessages.metadata?.summaryText).toBe('run it');
    });

    it('retains the first-prompt title when metadata hydration precedes the transcript', () => {
        const { session, messages } = buildTranscriptFixture();
        const previous = buildSessionListRenderableFromSession(session, undefined, messages);
        const hydrated = buildSessionListRenderableFromSession({ ...session, metadataVersion: session.metadataVersion + 1 }, previous, []);
        expect(hydrated.metadata?.summaryText).toBe('run it');
        const named = buildSessionListRenderableFromSession({ ...session,
            metadata: { ...session.metadata!, name: 'Explicit title' },
        }, previous, []);
        expect(named.metadata?.name).toBe('Explicit title');
        expect(named.metadata?.summaryText).toBeFalsy();
        const locked = buildSessionListRenderableFromSession({ ...session, metadata: null,
            metadataLayoutVersion: 1, ownerMetadataView: null,
        }, previous, []);
        expect(locked.metadata?.summaryText).toBeFalsy();
    });

    it('does not fall back to stored-transcript reads when an aggregate is provided', async () => {
        const { buildTranscriptRenderableAggregate } = await import('./transcriptRenderableAggregate');
        const { session, messages } = buildTranscriptFixture();

        // Poison the storage bridge for this session: a stored-messages
        // fallback would surface this bogus (empty) transcript instead.
        storageState.sessionMessages[session.id] = {
            messageIdsOldestFirst: [],
            messagesById: {},
            messagesVersion: 0,
        };

        const aggregate = buildTranscriptRenderableAggregate({
            messages,
            completedRequests: null,
        });
        const fromAggregate = buildSessionListRenderableFromSession(session, undefined, undefined, aggregate);

        expect(fromAggregate.hasPendingPermissionRequests).toBe(true);
        expect(fromAggregate.pendingRequestObservedAt).toBe(2_000);
    });
});
