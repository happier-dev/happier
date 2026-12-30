import { expect, it, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { createEmbed } from './embed.js';

it('revokes the minted child on Session refusal without requesting the Embed Session recipient', async () => {
  const refusal = new Error('session_read_failed');
  const getEmbedSessionRecipient = vi.fn(async () => null);
  const revokeChild = vi.fn(async (_tokenId: string) => ({ revoked: true }));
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
      revokeChild,
    } as unknown as Parameters<typeof createEmbed>[0]['apiTokens'],
    createChildToken: async () => ({
      token: 'hap_child_tok',
      apiToken: { tokenId: 'tok-child', expiresAt: '2030-01-01T00:00:00.000Z' },
    }) as unknown as Awaited<ReturnType<Parameters<typeof createEmbed>[0]['createChildToken']>>,
    machineSessions: () => { throw new Error('unexpected'); },
    sessions: {} as Parameters<typeof createEmbed>[0]['sessions'],
    requireSessionId: (id) => id,
    readSessionPage: async () => { throw new Error("unexpected list"); },
    readSession: async () => { throw refusal; },
    getEmbedSessionRecipient,
  });
  await expect(embed.createCredential({
    sessionId: 'sess-w89-1',
    expiresInSeconds: 600,
    embedPublicKey: encodeBase64(new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES), 'base64url'),
  })).rejects.toBe(refusal);

  expect(revokeChild).toHaveBeenCalledExactlyOnceWith('tok-child');
  expect(getEmbedSessionRecipient).not.toHaveBeenCalled();
}, 30_000);
