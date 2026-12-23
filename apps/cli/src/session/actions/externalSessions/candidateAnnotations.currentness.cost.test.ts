import { describe, expect, it, vi } from 'vitest';
import { annotateExternalSessionCandidates } from './candidateAnnotations';

describe('annotateExternalSessionCandidates currentness reuse', () => {
    it('reuses caller-supplied accountEncryptionCurrentness instead of fetching /v1/account/encryption/currentness', async () => {
        const getAccountEncryptionCurrentness = vi.fn(async () => ({ mode: 'plain' as const, updatedAt: 1 }));
        const lookupByTags = vi.fn(async () => ({
            state: 'ok' as const,
            sessions: [{
                id: 'sess-1',
                tag: 'ext-tag-1',
                seq: 1,
                createdAt: 1,
                updatedAt: 1,
                metadata: '{}',
                metadataVersion: 1,
                agentState: null,
                agentStateVersion: 0,
                dataEncryptionKey: null,
                active: false,
                activeAt: 1,
            }],
            externalIdentities: [],
        }));
        const decryptMetadata = vi.fn(() => ({
            externalSessionLinkV1: {
                v: 1,
                agent: 'codex',
                machineId: 'machine-1',
                sourceKey: 'source-key-1',
                remoteSessionId: 'remote-1',
            },
        }));

        const result = await annotateExternalSessionCandidates({
            credentials: { token: 'tok', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
            machineId: 'machine-1',
            agentId: 'codex',
            source: { kind: 'codexHome', home: 'user' },
            candidates: [{
                remoteSessionId: 'remote-1',
                updatedAtMs: 1,
                activity: 'idle',
            }],
            sourceKeyOwner: {
                sourceKey: 'source-key-1',
                resolveSourceKey: () => 'source-key-1',
            },
            accountEncryptionCurrentness: { mode: 'plain', updatedAt: 1 } as never,
        }, {
            lookupByTags: lookupByTags as never,
            decryptMetadata: decryptMetadata as never,
            getAccountEncryptionCurrentness: getAccountEncryptionCurrentness as never,
        });

        expect(result.candidates[0]).toMatchObject({ remoteSessionId: 'remote-1' });
        expect(lookupByTags).toHaveBeenCalledTimes(1);
        expect(decryptMetadata).toHaveBeenCalledTimes(1);
        expect(getAccountEncryptionCurrentness).toHaveBeenCalledTimes(0);
    });
});
