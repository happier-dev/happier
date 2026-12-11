import { describe, expect, it, vi } from 'vitest';
import {
    type AccountEncryptionCurrentnessResponse,
    resolveExternalSessionsSourceKey,
} from '@happier-dev/protocol';
import { SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2 } from '@happier-dev/protocol/sessions/control/contract';

import { resolveExternalSessionTagLookupCandidates } from '@/api/session/external/linking/externalSessionTagLookupCandidates';
import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { resolveExternalSessionCandidateIdentityKey } from './candidateQuery';
import { annotateExternalSessionCandidateGroups } from './candidateAnnotations';

const plainCurrentness = createAccountEncryptionCurrentnessFixture({
    mode: 'plain',
    version: 1,
    updatedAt: 1,
}) satisfies AccountEncryptionCurrentnessResponse;

describe('W88 CLI External Session Candidate Annotations parallel tag pagination cost contract (W8)', () => {
    it('overlaps multi-page lookupByTags HTTP requests concurrently while preserving exact per-candidate annotations', async () => {
        const source = { kind: 'codexHome', home: 'user' } as const;
        const sourceKey = resolveExternalSessionsSourceKey(source)!;
        const machineId = 'machine-w88-1';
        const agentId = 'codex' as const;

        // Create enough candidates to span 6 lookupByTags pages
        const pageSize = SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2;
        const candidateCount = pageSize * 5 + 10;
        const candidates = Array.from({ length: candidateCount }, (_, idx) => ({
            remoteSessionId: `remote-session-${String(idx).padStart(4, '0')}`,
            updatedAtMs: 1_000 + idx,
        }));

        // Pick one linked candidate on each page
        const expectedLinkedByTag = new Map<string, string>();
        for (let page = 0; page < 6; page += 1) {
            const candidate = candidates[page * pageSize]!;
            const tag = resolveExternalSessionTagLookupCandidates({
                machineId,
                agentId,
                remoteSessionId: candidate.remoteSessionId,
                source,
                releasedPersistedSource: source,
                sourceKey,
                releasedSourceKeys: [sourceKey],
            })[0]!.tag;
            expectedLinkedByTag.set(tag, `linked-sess-page-${page}`);
        }

        let inFlight = 0;
        let peakInFlight = 0;
        let callCount = 0;
        const lookupByTags = vi.fn(async ({ tags }: { tags: readonly string[] }) => {
            callCount += 1;
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 15));
            inFlight -= 1;

            const sessions: ReturnType<typeof createSessionRecordFixture>[] = [];
            const externalIdentities: Array<{ sessionId: string; externalIdentityTag: string | null; tagMatched: boolean }> = [];
            for (const tag of tags) {
                const sessionId = expectedLinkedByTag.get(tag);
                if (sessionId) {
                    sessions.push(createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', metadata: '{}' }));
                    externalIdentities.push({ sessionId, externalIdentityTag: tag, tagMatched: true });
                }
            }
            return { state: 'available' as const, tags, sessions, externalIdentities };
        });

        const getCurrentness = vi.fn(async () => plainCurrentness);
        const result = await annotateExternalSessionCandidateGroups(
            {
                credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                machineId,
                groups: [
                    {
                        agentId,
                        source,
                        candidates,
                        sourceKeyOwner: { sourceKey, resolveSourceKey: resolveExternalSessionsSourceKey },
                    },
                ],
            },
            {
                decryptMetadata: tryDecryptSessionOwnerMetadataView,
                getAccountEncryptionCurrentness: getCurrentness,
                lookupByTags,
            },
        );

        expect(callCount).toBeGreaterThanOrEqual(6);
        expect(peakInFlight, `W8 peakInFlight=${peakInFlight} across ${callCount} tag pages`).toBeGreaterThanOrEqual(4);
        expect(getCurrentness).toHaveBeenCalledTimes(1);
        expect(result.annotationsIncomplete).toBe(false);
        expect(result.annotations[0]!.size).toBe(6);
        for (let page = 0; page < 6; page += 1) {
            const candidate = candidates[page * pageSize]!;
            const annotated = result.annotations[0]!.get(resolveExternalSessionCandidateIdentityKey(candidate));
            expect(annotated?.linkedSessionId).toBe(`linked-sess-page-${page}`);
        }
    });

    it('marks annotationsIncomplete when any concurrent tag page returns unavailable and preserves completed annotations', async () => {
        const source = { kind: 'codexHome', home: 'user' } as const;
        const sourceKey = resolveExternalSessionsSourceKey(source)!;
        const machineId = 'machine-w88-2';
        const agentId = 'codex' as const;
        const pageSize = SESSION_LOOKUP_BY_TAGS_MAX_EXTERNAL_IDENTITY_TAGS_V2;
        const candidates = Array.from({ length: pageSize * 3 + 5 }, (_, idx) => ({
            remoteSessionId: `remote-unavail-${idx}`,
            updatedAtMs: 1_000 + idx,
        }));

        let pageIdx = 0;
        const lookupByTags = vi.fn(async ({ tags }: { tags: readonly string[] }) => {
            const current = pageIdx++;
            await new Promise((resolve) => setTimeout(resolve, 10));
            if (current === 1) {
                return { state: 'unavailable' as const };
            }
            return { state: 'available' as const, tags, sessions: [], externalIdentities: [] };
        });

        const result = await annotateExternalSessionCandidateGroups(
            {
                credentials: { token: 'token', encryption: { type: 'legacy', secret: new Uint8Array(32) } },
                machineId,
                groups: [
                    {
                        agentId,
                        source,
                        candidates,
                        sourceKeyOwner: { sourceKey, resolveSourceKey: resolveExternalSessionsSourceKey },
                    },
                ],
            },
            {
                decryptMetadata: tryDecryptSessionOwnerMetadataView,
                getAccountEncryptionCurrentness: async () => plainCurrentness,
                lookupByTags,
            },
        );

        expect(result.annotationsIncomplete).toBe(true);
    });
});
