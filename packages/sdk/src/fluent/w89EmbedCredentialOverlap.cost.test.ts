import { expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveBoxPublicKeyFromSeed } from '@happier-dev/protocol/crypto/boxBundle';
import { createEmbed } from './embed.js';

it('revokes the minted child on Session refusal without requesting Account key material', async () => {
  const events: string[] = [];
  const refusal = new Error('session_read_failed');
  let settleMaterial!: (value: { type: 'dataKey'; machineKey: Uint8Array }) => void;
  const material = new Promise<{ type: 'dataKey'; machineKey: Uint8Array }>((resolve) => {
    settleMaterial = resolve;
  });
  let settleFirstEffect!: (value: 'key requested' | 'child revoked') => void;
  const firstEffect = new Promise<'key requested' | 'child revoked'>((resolve) => {
    settleFirstEffect = resolve;
  });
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
      revokeChild: async (tokenId: string) => {
        events.push(`revoked ${tokenId}`);
        settleFirstEffect('child revoked');
        return { revoked: true };
      },
    } as unknown as Parameters<typeof createEmbed>[0]['apiTokens'],
    createChildToken: async () => ({
      token: 'hap_child_tok',
      apiToken: { tokenId: 'tok-child', expiresAt: '2030-01-01T00:00:00.000Z' },
    }) as unknown as Awaited<ReturnType<Parameters<typeof createEmbed>[0]['createChildToken']>>,
    machineSessions: () => { throw new Error('unexpected'); },
    sessions: {} as Parameters<typeof createEmbed>[0]['sessions'],
    requireSessionId: (id) => id,
    readSession: async () => { throw refusal; },
    getAccountMaterial: () => {
      events.push('key requested');
      settleFirstEffect('key requested');
      return material;
    },
  });
  const result = embed.createCredential({
    sessionId: 'sess-w89-1',
    expiresInSeconds: 600,
    embedPublicKey: encodeBase64(deriveBoxPublicKeyFromSeed(new Uint8Array(32).fill(12)), 'base64url'),
  }).catch((error: unknown) => error);

  try {
    expect(await Promise.race([firstEffect, result])).toBe('child revoked');
    expect(await result).toBe(refusal);
    expect(events).toEqual(['revoked tok-child']);
  } finally {
    settleMaterial({ type: 'dataKey', machineKey: new Uint8Array(32) });
    await result;
  }
}, 30_000);
