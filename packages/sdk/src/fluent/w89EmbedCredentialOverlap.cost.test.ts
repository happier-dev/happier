import { describe, expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createEmbed } from './embed.js';

describe('W89 SDK embed credential overlap cost contract', () => {
  it('W5: createEmbed.createCredential overlaps readSession and getAccountMaterial concurrently on E2EE sessions and settles before revoking on refusal', async () => {
    const accountKey = new Uint8Array(32).fill(11);
    const frameKey = new Uint8Array(32).fill(12);
    const dataKey = new Uint8Array(32).fill(13);
    const sessionEnvelope = encodeBase64(sealEncryptedDataKeyEnvelopeV1({
      purpose: 'session',
      suite: 'legacy',
      dataKey,
      recipientPublicKey: deriveBoxPublicKeyFromSeed(accountKey),
      randomBytes: (n) => new Uint8Array(n).fill(14),
    }), 'base64');

    let inFlight = 0;
    let peakInFlight = 0;

    const embed = createEmbed({
      apiTokens: {
        self: async () => ({
          tokenId: 'tok-parent',
          label: 'Embed',
          createdAt: 1,
          expiresAt: null,
          revokedAt: null,
          lastUsedAt: null,
          accountEncryptionMode: 'e2ee',
          grant: {
            v: 1,
            actions: { families: ['session_transcripts'], ids: [] },
            targets: { sessions: [], machines: [] },
            approve: false,
            create: null,
            models: null,
          },
          embedConfig: {
            v: 1,
            organization: { folderId: 'folder-1', tagIds: [] },
            newChat: { enabled: false },
          },
        }),
        createChild: async () => ({
          token: 'hap_child_tok',
          apiToken: { tokenId: 'tok-child', expiresAt: '2030-01-01T00:00:00.000Z' },
        }),
        revokeChild: async () => ({ revoked: true }),
      } as unknown as Parameters<typeof createEmbed>[0]['apiTokens'],
      machineSessions: () => { throw new Error('unexpected'); },
      sessions: {} as unknown as Parameters<typeof createEmbed>[0]['sessions'],
      requireSessionId: (id) => id,
      readSession: async (sessionId) => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        return {
          session: {
            id: sessionId,
            seq: 1,
            createdAt: 1,
            updatedAt: 1,
            active: true,
            activeAt: 1,
            archivedAt: null,
            metadata: '{}',
            metadataVersion: 1,
            metadataLayoutVersion: 0,
            agentState: null,
            agentStateVersion: 0,
            pendingCount: 0,
            pendingVersion: 0,
            encryptionMode: 'e2ee',
            dataEncryptionKey: sessionEnvelope,
            share: null,
          },
        };
      },
      getAccountMaterial: async () => {
        inFlight += 1;
        peakInFlight = Math.max(peakInFlight, inFlight);
        await new Promise((r) => setTimeout(r, 25));
        inFlight -= 1;
        return { type: 'dataKey', machineKey: accountKey };
      },
    });

    const issued = await embed.createCredential({
      sessionId: 'sess-w89-1',
      expiresInSeconds: 600,
      embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameKey), 'base64url'),
    });

    expect(issued.tokenId).toBe('tok-child');
    expect(typeof issued.sessionKey).toBe('string');
    // Unmodified sequential awaits yield peakInFlight === 1.
    expect(peakInFlight).toBe(2);

    // Verify settle-before-reject: if readSession fails while getAccountMaterial is still in flight,
    // revokeChild runs only after getAccountMaterial has settled.
    let materialSettled = false;
    let revokedWhileMaterialInFlight = false;
    const refusingEmbed = createEmbed({
      apiTokens: {
        self: async () => ({
          tokenId: 'tok-parent', label: 'Embed', createdAt: 1, expiresAt: null, revokedAt: null, lastUsedAt: null,
          accountEncryptionMode: 'e2ee',
          grant: { v: 1, actions: { families: ['session_transcripts'], ids: [] }, targets: { sessions: [], machines: [] }, approve: false, create: null, models: null },
          embedConfig: { v: 1, organization: { folderId: 'folder-1', tagIds: [] }, newChat: { enabled: false } },
        }),
        createChild: async () => ({ token: 'hap_child_tok', apiToken: { tokenId: 'tok-child-2', expiresAt: '2030-01-01T00:00:00.000Z' } }),
        revokeChild: async () => {
          if (!materialSettled) revokedWhileMaterialInFlight = true;
          return { revoked: true };
        },
      } as unknown as Parameters<typeof createEmbed>[0]['apiTokens'],
      machineSessions: () => { throw new Error('unexpected'); },
      sessions: {} as unknown as Parameters<typeof createEmbed>[0]['sessions'],
      requireSessionId: (id) => id,
      readSession: async () => {
        await new Promise((r) => setTimeout(r, 5));
        throw new Error('session_read_failed');
      },
      getAccountMaterial: async () => {
        await new Promise((r) => setTimeout(r, 25));
        materialSettled = true;
        return { type: 'dataKey', machineKey: accountKey };
      },
    });
    await expect(refusingEmbed.createCredential({
      sessionId: 'sess-w89-2',
      expiresInSeconds: 600,
      embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(frameKey), 'base64url'),
    })).rejects.toThrow('session_read_failed');
    expect(materialSettled).toBe(true);
    expect(revokedWhileMaterialInFlight).toBe(false);
  }, 30_000);
});
