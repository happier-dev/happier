import tweetnacl from 'tweetnacl';
import { describe, expect, it } from 'vitest';

import { encodeBase64 } from '../crypto/base64.js';
import { createXWingDraft11Recipient } from '../crypto/xWingDraft11.js';
import type { RunnerClaimPayloadV1 } from './endpoint.js';
import { openRunnerPacketV1, sealRunnerPacketV1 } from './sealedPacketV1.js';

describe('Runner sealed packets', () => {
  it('opens a packet only on the installation, for the claim and in the step it was sealed for', async () => {
    const recipient = await createXWingDraft11Recipient(new Uint8Array(32).fill(1));
    const other = await createXWingDraft11Recipient(new Uint8Array(32).fill(2));
    const claimOf = (activationId: string) => ({ binding: { activationId }, installation: {
      installationXWingPublicKey: encodeBase64(recipient.publicKey, 'base64url') } }) as unknown as RunnerClaimPayloadV1;
    const claim = claimOf('activation-a');
    const value = { key: 'session-key' };
    const sealed = await sealRunnerPacketV1({ packet: 'runtime-bootstrap', claim, value, randomBytes: tweetnacl.randomBytes });
    const open = { packet: 'runtime-bootstrap' as const, claim, sealed, recipient };

    expect(await openRunnerPacketV1(open)).toEqual(value);
    expect(await openRunnerPacketV1({ ...open, recipient: other })).toBeNull();
    expect(await openRunnerPacketV1({ ...open, claim: claimOf('activation-b') })).toBeNull();
    expect(await openRunnerPacketV1({ ...open, packet: 'launch-manifest' })).toBeNull();
    expect(await openRunnerPacketV1({ ...open, sealed: 'not a packet' })).toBeNull();
  });
});
