import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';

import type { StoredCredentials } from '@/persistence';
import { createAccountArtifactStore } from './accountArtifactStore';

afterEach(() => vi.restoreAllMocks());

const token = `header.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.signature`;
const notice = {
  accountId: 'owner',
  source: { kind: 'plugin', pluginId: 'happier.triage', itemId: 'item-1' },
  title: 'Service recovered',
  type: 'decision',
  resolved: true,
} as const;
const unexpectedRequest = Object.assign(new Error('request sent'), { code: 'test_request_sent' });

/** The notice's first request names its private source id; stop there. */
function captureFirstRequestUrls() {
  const urls: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async (url: string) => { urls.push(url); throw unexpectedRequest; });
  vi.spyOn(axios, 'post').mockImplementation(async (url: string) => { urls.push(url); throw unexpectedRequest; });
  return urls;
}

function writeNotice(encryption: NonNullable<StoredCredentials['encryption']>) {
  return createAccountArtifactStore({
    credentials: { token, encryption },
    getAccountEncryptionMode: async () => 'e2ee',
  }).writeNotice(notice);
}

/** Requester-scoped content has no sign-in of its own to read the Home history with. */
function writeRequesterNotice(encryption: NonNullable<StoredCredentials['encryption']>) {
  return createAccountArtifactStore({
    accountContent: { accountId: 'owner', encryption },
    getAccountEncryptionMode: async () => 'e2ee',
  }).writeNotice(notice);
}

describe('accountArtifactStore private source ids after a recovery-key replacement', () => {
  it('refuses a requester notice with typed unavailable material when its custody holds only the current content root', async () => {
    const urls = captureFirstRequestUrls();
    await expect(writeRequesterNotice({
      type: 'rotatedContent', contentRoot: new Uint8Array(32).fill(3), recoveryLocator: new Uint8Array(32).fill(4),
    })).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    expect(urls).toEqual([]);
  });

  it('refuses rather than keying a requester id with the replacement recovery key when the original content key is absent', async () => {
    const urls = captureFirstRequestUrls();
    await expect(writeRequesterNotice({
      type: 'legacy', secret: new Uint8Array(32).fill(5), recoveryLocator: new Uint8Array(32).fill(4),
    })).rejects.toMatchObject({ code: 'artifact_encryption_material_unavailable' });
    expect(urls).toEqual([]);
  });

  it('keeps the id derived from the original content key when replaced custody retains that key', async () => {
    const original = new Uint8Array(32).fill(7);
    const originalContentKey = resolveAccountContentSecretKey({ type: 'legacy', secret: original });
    const urls = captureFirstRequestUrls();
    await expect(writeNotice({ type: 'legacy', secret: original })).rejects.toBe(unexpectedRequest);
    await expect(writeNotice({
      type: 'legacy', secret: new Uint8Array(32).fill(5), recoveryLocator: new Uint8Array(32).fill(4), legacyContentKey: originalContentKey,
    })).rejects.toBe(unexpectedRequest);
    expect(urls).toHaveLength(2);
    expect(urls[1]).toBe(urls[0]);
  });
});
