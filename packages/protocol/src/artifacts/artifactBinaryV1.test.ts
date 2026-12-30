import { describe, expect, it } from 'vitest';
import { artifactSavedByFromActionContextV1, artifactWriteAttributionFromActionContextV1, artifactWriteAuthorityCeilingFromActionContextV1, ArtifactBlobStoredContentV1Schema, ArtifactBlobUploadInitV1Schema, ArtifactBodyEnvelopeV1Schema, ArtifactBodyEnvelopeV1StoredSchema } from './artifactBinaryV1';
import { createArtifactBodyEnvelopeV1 } from './artifactBinaryV1';
import { readArtifactRevisionDisplayAuthorV1, readArtifactSavedByV1 } from './artifactSavedByV1';
import type { ActionCaller, ActionExecutorContext } from '../actions/executor/types.js';

describe('Artifact author attribution', () => {
    it('does not relabel automated host and Run authors as people', () => {
        const base = { runtimeAccountId: 'account-one', actionCaller: { kind: 'host' as const }, surface: 'cli' as const };
        expect(artifactSavedByFromActionContextV1({ ...base, authority: 'account_automation' }))
            .toEqual({ kind: 'agent', accountId: 'account-one' });
        const runs: ActionCaller[] = [
            { kind: 'workflowRun', runId: 'run-one', authorization: { principal: { kind: 'host' }, admittedPermissionCeiling: 'default' } },
            { kind: 'automationRun', runId: 'run-one', automationId: 'automation-one', cause: { kind: 'manual', invokedAt: 1 } },
        ];
        for (const actionCaller of runs) {
            expect(artifactWriteAttributionFromActionContextV1({ ...base, authority: 'present_user', actionCaller }, true))
                .toMatchObject({ savedBy: { kind: 'agent', accountId: 'account-one' } });
        }
        expect(artifactSavedByFromActionContextV1({ ...base, authority: 'present_user' }))
            .toEqual({ kind: 'person', accountId: 'account-one' });
        expect(artifactSavedByFromActionContextV1({ ...base, surface: 'ui', authority: 'present_user',
            approvedActionReplay: { artifactId: 'approved-save', origin: { surface: 'agent', accountId: 'original-author',
                caller: { kind: 'session', sessionId: 'origin-session' } } } }))
            .toEqual({ kind: 'agent', accountId: 'original-author', sessionId: 'origin-session' });
        expect(artifactSavedByFromActionContextV1(base)).toBeUndefined();
    });
});

describe('Artifact write authority', () => {
    const activeMount = {
        surface: 'plugin',
        authority: 'account_automation',
        actionCaller: { kind: 'plugin', pluginId: 'design', originSurface: 'ui' },
        mountedHostedUiEffect: true,
    } as const satisfies ActionExecutorContext;

    it('uses the person’s credential for active mounted content updates only', () => {
        expect(artifactWriteAuthorityCeilingFromActionContextV1(activeMount, true)).toBeUndefined();
        expect(artifactWriteAuthorityCeilingFromActionContextV1(activeMount)).toBe('account_automation');
        expect(artifactWriteAttributionFromActionContextV1({ ...activeMount, runtimeAccountId: 'account-one' }, true))
            .toEqual({ savedBy: { kind: 'person', accountId: 'account-one' } });
    });

    it('keeps an Agent’s content save attributed to its originating Session', () => {
        expect(artifactWriteAttributionFromActionContextV1({ ...activeMount, runtimeAccountId: 'account-one',
            actionCaller: { ...activeMount.actionCaller, originSurface: 'agent',
                initiatingCaller: { kind: 'session', sessionId: 'agent-session' } },
            defaultSessionId: 'agent-session',
        }, true)).toEqual({ authorityCeiling: 'account_automation',
            savedBy: { kind: 'agent', accountId: 'account-one', sessionId: 'agent-session' } });
    });

    it('retains the automation ceiling outside the active person’s own mounted effect', () => {
        const restricted: ActionExecutorContext[] = [
            { ...activeMount, mountedHostedUiEffect: undefined },
            { ...activeMount, callerSurface: 'foreign_session_html' },
            { ...activeMount, actionCaller: { ...activeMount.actionCaller,
                initiatingCaller: { kind: 'session', sessionId: 'agent-session' } } },
            { ...activeMount, approvedActionReplay: { artifactId: 'approved-save',
                origin: { surface: 'ui', accountId: 'requester', caller: { kind: 'host' } } } },
        ];
        for (const context of restricted) {
            expect(artifactWriteAttributionFromActionContextV1({ ...context, runtimeAccountId: 'account-one' }, true))
                .toMatchObject({ authorityCeiling: 'account_automation', savedBy: { kind: 'agent' } });
        }
    });
});

describe('Artifact body envelope read and write admission', () => {
    it('opens only the display attribution in a Team body and keeps it out of the trusted author check', () => {
        const author = { kind: 'agent', accountId: 'agent-account', sessionId: 'private-session' } as const;
        const team = { kind: 'team', teamId: 'team-one' } as const;
        const envelope = createArtifactBodyEnvelopeV1('Design', team, author);
        const savedBy = { kind: 'agent', accountId: author.accountId };
        expect(envelope).toStrictEqual({ body: 'Design', savedBy });
        expect(ArtifactBodyEnvelopeV1Schema.parse(envelope)).toStrictEqual(envelope);
        expect(ArtifactBodyEnvelopeV1StoredSchema.parse(envelope)).toStrictEqual(envelope);
        expect(ArtifactBodyEnvelopeV1Schema.safeParse({ ...envelope, savedBy: author }).success).toBe(false);
        expect(ArtifactBodyEnvelopeV1StoredSchema.parse({ ...envelope, savedBy: { ...author, path: '/private' } })).toStrictEqual(envelope);
        expect(createArtifactBodyEnvelopeV1('Design', { kind: 'account', accountId: author.accountId }, author)).toStrictEqual({ body: 'Design' });
        const forged = { bodySavedBy: envelope.savedBy, bodyWrittenBy: author.accountId, authoredBy: 'account' as const };
        expect(readArtifactRevisionDisplayAuthorV1(forged)).toEqual(savedBy);
        expect(readArtifactRevisionDisplayAuthorV1({ ...forged, provenance: { savedBy: author } })).toEqual(author);
        expect(readArtifactSavedByV1(forged, { accountId: author.accountId, accountMode: 'e2ee' })).toBeUndefined();
    });

    it('projects retained envelope and blob extensions without weakening canonical writes or known fields', () => {
        const reference = { blobId: '00000000-0000-4000-8000-000000000001', mime: 'image/png', sizeBytes: 4, sha256: 'a'.repeat(64) };
        const provenance = { savedBy: { kind: 'person', accountId: 'untrusted-actor' } };
        for (const body of ['Retained Board content', null, reference]) {
            const stored = { body: typeof body === 'object' && body !== null ? { ...body, extension: true } : body, provenance };
            const opened = ArtifactBodyEnvelopeV1StoredSchema.parse(stored);
            expect(opened).toEqual({ body });
            expect(ArtifactBodyEnvelopeV1Schema.safeParse(stored).success).toBe(false);
            expect(ArtifactBodyEnvelopeV1Schema.parse(opened)).toEqual({ body });
        }
        expect(ArtifactBodyEnvelopeV1Schema.safeParse({ body: { ...reference, extension: true } }).success).toBe(false);
        expect(ArtifactBodyEnvelopeV1StoredSchema.safeParse({ provenance }).success).toBe(false);
        expect(ArtifactBodyEnvelopeV1StoredSchema.safeParse({ body: { ...reference, sizeBytes: -1 }, provenance }).success).toBe(false);
    });
});

describe('Artifact upload destination identity', () => {
    it('admits a negotiated coarse kind on content writes while keeping conversion metadata closed', () => {
        const identity = { artifactId: '00000000-0000-4000-8000-000000000002',
            blobId: '00000000-0000-4000-8000-000000000001', t: 'plain', sizeBytes: 1 };
        for (const destination of [
            { kind: 'create', ...identity, header: 'header', body: 'body', dataEncryptionKey: 'key' },
            { kind: 'update', ...identity, header: 'header', expectedHeaderVersion: 1, body: 'body', expectedBodyVersion: 1 },
        ]) {
            expect(ArtifactBlobUploadInitV1Schema.parse({ ...destination, artifactKind: 'other' }))
                .toMatchObject({ artifactKind: 'other' });
            expect(ArtifactBlobUploadInitV1Schema.safeParse({ ...destination, artifactKind: 'unbounded-kind' }).success).toBe(false);
            expect(ArtifactBlobUploadInitV1Schema.safeParse({ ...destination, artifactKind: 'other', unknown: true }).success).toBe(false);
        }
        expect(ArtifactBlobUploadInitV1Schema.safeParse({ kind: 'encryption-conversion', ...identity, artifactKind: 'other' }).success).toBe(false);
    });

    it('uses the signed conversion UUID identity while preserving legacy update addresses', () => {
        const identity = { artifactId: 'legacy:document', blobId: '00000000-0000-4000-8000-000000000001', t: 'plain', sizeBytes: 1 };
        expect(ArtifactBlobUploadInitV1Schema.safeParse({ kind: 'encryption-conversion', ...identity }).success).toBe(false);
        expect(ArtifactBlobUploadInitV1Schema.safeParse({ kind: 'encryption-conversion', ...identity,
            artifactId: '00000000-0000-4000-8000-000000000002' }).success).toBe(true);
        expect(ArtifactBlobUploadInitV1Schema.safeParse({ kind: 'update', ...identity, body: 'body', expectedBodyVersion: 1 }).success).toBe(true);
        expect(ArtifactBlobUploadInitV1Schema.safeParse({ kind: 'update', ...identity, body: 'body', expectedBodyVersion: 1,
            provenance: 'private-metadata', provenanceDataEncryptionKey: null }).success).toBe(true);
    });
});

describe('Artifact binary upload content', () => {
    it('admits a full-sized Design Work package without exhausting the validator stack', () => {
        const c = Buffer.alloc(4_018_165, 0xa5).toString('base64');
        const received = ArtifactBlobStoredContentV1Schema.parse({ t: 'encrypted', c });
        expect(received).toEqual({ t: 'encrypted', c });
        expect(ArtifactBlobStoredContentV1Schema.safeParse({ t: 'encrypted', c: `${c.slice(0, -4)}=AA=` }).success).toBe(false);
    });

    it('retains the structural padded Base64 grammar for plain content', () => {
        expect(ArtifactBlobStoredContentV1Schema.parse({ t: 'plain', v: '' })).toEqual({ t: 'plain', v: '' });
        expect(ArtifactBlobStoredContentV1Schema.parse({ t: 'plain', v: 'AB==' })).toEqual({ t: 'plain', v: 'AB==' });
        expect(ArtifactBlobStoredContentV1Schema.safeParse({ t: 'plain', v: 'AAAA\n' }).success).toBe(false);
    });
});
