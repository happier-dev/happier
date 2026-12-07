import { describe, expect, it } from 'vitest';
import tweetnacl from 'tweetnacl';
import { encodeBase64 } from '../../crypto/base64.js';
import { computeManagedNativeResourceIdentityCommitmentV1 as commit,
  ManagedNativeResourceIdentityCommitmentV1Schema } from './nativeResourceIdentityCommitmentV1.js';

describe('managed native resource identity commitment', () => {
  it('reveals only keyed same-installation equality with provider separation', () => {
    const first = tweetnacl.sign.keyPair().secretKey;
    const second = tweetnacl.sign.keyPair().secretKey;
    const provider = { pluginId: 'machine.cloud', localId: 'sandbox' };
    const input = { privateKey: first, provider, nativeId: 'guessable-sandbox-1' };
    const fingerprint = commit(input);
    expect(ManagedNativeResourceIdentityCommitmentV1Schema.parse(fingerprint)).toBe(fingerprint);
    expect(fingerprint).not.toContain('guessable-sandbox-1');
    expect(commit(input)).toBe(fingerprint);
    expect(commit({ ...input, privateKey: encodeBase64(first, 'base64url') })).toBe(fingerprint);
    expect(commit({ ...input, privateKey: second })).not.toBe(fingerprint);
    expect(commit({ ...input, provider: { ...provider, localId: 'other' } })).not.toBe(fingerprint);
    expect(commit({ ...input, nativeId: 'guessable-sandbox-2' })).not.toBe(fingerprint);
  });
});
