import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readEncryptedDataKeyEnvelopeV1Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import tweetnacl from 'tweetnacl';

import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { enrollAccountFromRecoverySecretV1, type AccountPqEnrollmentV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { isPrivateLabelOfTeamV1, projectPrivateLabelForRecipientV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';

import { bindStoredCredentialRecoveryHistory } from '@/api/client/storedCredentialRecoveryHistory';
import { openResourceDataKey } from '@/api/encryption/resourceDataKey';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createCliPrivateLabelActionOpener, openCliMachinePoolPrivateViews, openCliMachinePoolPrivateView, openCliPrivateLabel, prepareCliPrivateLabel } from './privateLabels';

const binding = { entity: 'account_api_token', field: 'label', id: 'token-1' } as const;
const accountId = 'account-1';
const accountKey = new Uint8Array(32).fill(8);
const publicKey = tweetnacl.box.keyPair.fromSecretKey(accountKey).publicKey;
const accountRecipientCensusPath = '/v1/account/private-labels/recipient-census';

describe('CLI private label Account boundary', () => {
  let app: FastifyInstance;
  let restore: () => void;
  beforeEach(() => {
    app = fastify();
    restore = installAxiosFastifyAdapter({ app, origin: 'https://home.example' });
  });
  afterEach(async () => { restore(); await app.close(); });

  it.skip('seals to the server-selected recipient and opens only the bound field', async () => {
    const requests: unknown[] = [];
    app.post(accountRecipientCensusPath, async (request: FastifyRequest) => {
      requests.push(request.body);
      return {
        contentEncryptionMode: 'e2ee',
        recipients: [{
          account: { kind: 'account', accountId, firstName: null, lastName: null, username: null, avatarUrl: null },
          readiness: { status: 'available', contentPublicKey: encodeBase64(publicKey),
            contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) },
          envelopeStatus: 'missing',
        }],
      };
    });
    const label = await prepareCliPrivateLabel({
      endpoint: 'https://home.example', token: 'signed-in-token', accountId, binding, value: 'Production deploy',
      accountMode: 'e2ee', recipientCensusPath: accountRecipientCensusPath,
    });
    expect(requests).toEqual([{ owner: { kind: 'account', accountId } }]);
    expect(JSON.stringify(label)).not.toContain('Production deploy');
    const read = projectPrivateLabelForRecipientV1({ stored: label, recipientAccountId: accountId });
    expect(openCliPrivateLabel({ label: read, binding, accountKey,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } })).toBe('Production deploy');
    const actionOpen = createCliPrivateLabelActionOpener({ encryption: { type: 'dataKey', machineKey: accountKey, publicKey } });
    await expect(actionOpen({ binding, label: read, readPolicy: { kind: 'team-resource' } }, { surface: 'cli' }))
      .resolves.toBe('Production deploy');
    // Retiring the opener's independent key copy must not corrupt retained Account credentials.
    expect(accountKey).toEqual(new Uint8Array(32).fill(8));
    await expect(actionOpen({ binding: { ...binding, id: 'wrong-resource' }, label: read,
      readPolicy: { kind: 'team-resource' } }, { surface: 'cli' })).resolves.toBeNull();
    const signal = AbortSignal.abort(new Error('cancelled'));
    await expect(actionOpen({ binding, label: read, readPolicy: { kind: 'team-resource' } }, { signal }))
      .rejects.toThrow('cancelled');

    expect(openCliPrivateLabel({ label: read, binding: { ...binding, id: 'different-token' }, accountKey,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } })).toBeNull();
    expect(openCliPrivateLabel({ label: read, binding,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } })).toBeNull();
  });

  it('opens an ordinary Home label with its rotated Account material', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const recoverySecret = new Uint8Array(32).fill(17);
    const enrolledRow = async (id: string, secret: Uint8Array) => {
      const ed25519Pk = encodeBase64(tweetnacl.sign.keyPair.fromSeed(secret).publicKey, 'base64url');
      const facts = { homeId, accountId: id, ed25519Pk, predecessorInstallations: [] };
      const proof: { value?: AccountPqEnrollmentV1 } = {};
      await enrollAccountFromRecoverySecretV1({ ...facts, recoverySecret: secret, randomBytes: n => new Uint8Array(n).fill(31),
        credentialIsCurrent: async () => true,
        mutate: async request => {
          if (request.operation === 'prepare_pq_enrollment') return { status: 'ready', ...facts };
          const { mlDsa65Pk, xWingDraft11Pk, incumbentSignature, possessionSignature } = request;
          proof.value = { binding: { v: 1, ...facts, mlDsa65Pk, xWingDraft11Pk }, incumbentSignature, possessionSignature };
          return { status: 'enrolled', enrollment: proof.value };
        },
      });
      return {
        account: { kind: 'account', accountId: id, firstName: null, lastName: null, username: null, avatarUrl: null },
        readiness: { status: 'unavailable', reason: 'encryption_setup_required' },
        envelopeStatus: 'missing', signedXWingRecipient: proof.value, recipientEd25519Pk: ed25519Pk,
      };
    };
    const recipients = [await enrolledRow(accountId, recoverySecret)];
    app.post(accountRecipientCensusPath, async () => ({ contentEncryptionMode: 'e2ee', recipients }));
    const input = {
      endpoint: 'https://home.example', token: 'signed-in-token', homeId, accountId, binding, value: 'Rotated label',
      readXWingPublicKey: async () => {
        const { deriveAccountXWingDraft11PublicKey } = await import('@happier-dev/protocol/crypto/xWingDraft11');
        return deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret));
      },
      accountMode: 'e2ee' as const, recipientCensusPath: accountRecipientCensusPath,
    };
    const stored = await prepareCliPrivateLabel(input);
    const label = projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId });
    expect(readEncryptedDataKeyEnvelopeV1Tag(decodeBase64(label.recipientEnvelope?.encryptedDataKey ?? '')))
      .toBe(ENCRYPTED_DATA_KEY_OTHER_TAG);
    const actionOpen = createCliPrivateLabelActionOpener({ encryption: { type: 'rotatedContent',
      contentRoot: deriveAccountContentRootV2(recoverySecret), recoveryLocator: new Uint8Array(32).fill(20) } });
    await expect(actionOpen({ binding, label, readPolicy: { kind: 'team-resource' } }, { surface: 'cli' }))
      .resolves.toBe(input.value);
    const replacement = {
      token: 'replacement-credential',
      encryption: {
        type: 'rotatedContent' as const,
        contentRoot: deriveAccountContentRootV2(new Uint8Array(32).fill(23)),
        recoveryLocator: new Uint8Array(32).fill(20),
      },
    };
    bindStoredCredentialRecoveryHistory(replacement, async () => input.endpoint, async () => ({
      legacyContentKey: accountKey.slice(),
      predecessorContentRoots: [deriveAccountContentRootV2(recoverySecret)],
    }));
    const openAfterReplacement = createCliPrivateLabelActionOpener(replacement);
    await expect(openAfterReplacement({ binding, label, readPolicy: { kind: 'team-resource' } }, { surface: 'cli' }))
      .resolves.toBe(input.value);
    await expect(createCliPrivateLabelActionOpener({ ...replacement })(
      { binding, label, readPolicy: { kind: 'team-resource' } }, { surface: 'cli' },
    )).resolves.toBeNull();
    await expect(prepareCliPrivateLabel({ ...input, homeId: 'srv_00000000000000000000000000000000' }))
      .rejects.toMatchObject({ code: 'recipient_key_unavailable', reason: 'encryption_inconsistent' });

    // Somebody else on the Home's list gets the key of a Team's label only, and that label names its Team.
    recipients.push(await enrolledRow('somebody-else', new Uint8Array(32).fill(18)));
    await expect(prepareCliPrivateLabel(input)).rejects.toMatchObject({ code: 'private_label_unavailable' });
    const teamLabel = await prepareCliPrivateLabel({ ...input, owner: { kind: 'team', teamId: 'chosen-team' } });
    expect(teamLabel.recipients.map(row => row.accountId)).toEqual([accountId, 'somebody-else']);
    const { dataKey } = await openResourceDataKey({ mode: 'e2ee', purpose: 'private-label',
      dataEncryptionKey: teamLabel.recipients[0]!.envelope.encryptedDataKey,
      credentials: { encryption: { type: 'rotatedContent', contentRoot: deriveAccountContentRootV2(recoverySecret), recoveryLocator: new Uint8Array(32).fill(20) } } });
    expect(isPrivateLabelOfTeamV1({ binding, content: teamLabel.content, dataKey: dataKey!, teamId: 'chosen-team' })).toBe(true);
  });

  it('forwards the owner-established policy: stale Account Plain is unavailable while Team Plain remains readable', async () => {
    const plain = { content: { t: 'plain' as const, v: 'Team builders' }, recipientEnvelope: null };

    expect(openCliPrivateLabel({ label: plain, binding,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } })).toBeNull();
    expect(openCliPrivateLabel({ label: plain, binding, readPolicy: { kind: 'team-resource' } })).toBe('Team builders');
    expect(openCliPrivateLabel({ label: { ...plain, legacyPlaintext: true }, binding,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'e2ee' } })).toBe('Team builders');
  });

  it('keeps Plain labels keyless and refuses unavailable E2EE recipient material', async () => {
    let mode = 'plain';
    app.post(accountRecipientCensusPath, async () => ({ contentEncryptionMode: mode, recipients: [] }));
    const plain = await prepareCliPrivateLabel({ endpoint: 'https://home.example', token: 'token', accountId,
      binding, value: 'Plain deployment', accountMode: 'plain', recipientCensusPath: accountRecipientCensusPath });
    expect(plain).toEqual({ content: { t: 'plain', v: 'Plain deployment' }, recipients: [] });
    expect(openCliPrivateLabel({
      label: { content: plain.content, recipientEnvelope: null },
      binding,
      readPolicy: { kind: 'account-owned', contentEncryptionMode: 'plain' },
    }))
      .toBe('Plain deployment');
    mode = 'e2ee';
    await expect(prepareCliPrivateLabel({ endpoint: 'https://home.example', token: 'token', accountId,
      binding, value: 'Refuse plaintext fallback', accountMode: 'e2ee', recipientCensusPath: accountRecipientCensusPath }))
      .rejects.toMatchObject({ code: 'private_label_unavailable' });
  });

  it('refuses a Plain census for a caller-admitted E2EE author before it can emit plaintext', async () => {
    app.post(accountRecipientCensusPath, async () => ({ contentEncryptionMode: 'plain', recipients: [] }));

    await expect(prepareCliPrivateLabel({
      endpoint: 'https://home.example', token: 'token', accountId, binding,
      value: 'Never emit this plaintext', accountMode: 'e2ee', recipientCensusPath: accountRecipientCensusPath,
    })).rejects.toMatchObject({ code: 'private_label_unavailable' });
  });

  it('opens Pool labels into a display view only when every visible label is available', async () => {
    const view = {
      pool: {
        id: '12345678-1234-4234-8234-123456789abc',
        name: { kind: 'available' as const, label: { content: { t: 'plain' as const, v: 'Build fleet' }, recipientEnvelope: null } },
        description: { kind: 'available' as const, label: { content: { t: 'plain' as const, v: 'Linux builders' }, recipientEnvelope: null } },
        revision: 2,
        createdAt: 1,
        updatedAt: 2,
        members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true, state: 'connected' as const }],
      },
      availability: { state: 'known' as const, connectedCount: 1, enabledCount: 1 },
    };
    expect(await openCliMachinePoolPrivateView({ view, accountContentEncryptionMode: 'plain' })).toMatchObject({
      pool: { id: view.pool.id, name: 'Build fleet', description: 'Linux builders' },
    });
    expect(await openCliMachinePoolPrivateView({ view: {
      ...view,
      pool: { ...view.pool, name: { kind: 'unavailable' as const } },
    }, accountContentEncryptionMode: 'plain' })).toBeNull();

    expect(await openCliMachinePoolPrivateView({
      view,
      accountContentEncryptionMode: 'e2ee',
    })).toBeNull();
    expect(await openCliMachinePoolPrivateView({
      view: {
        ...view,
        pool: { ...view.pool, audience: { kind: 'team' as const, teamId: 'team-1' } },
      },
      accountContentEncryptionMode: 'e2ee',
    })).toMatchObject({ pool: { name: 'Build fleet' } });
  });

  it('does not pass a partially unopened Pool list to reference consumers', async () => {
    const available = {
      pool: {
        id: '12345678-1234-4234-8234-123456789abc',
        name: { kind: 'available' as const, label: { content: { t: 'plain' as const, v: 'Build fleet' }, recipientEnvelope: null } },
        description: null,
        revision: 2,
        createdAt: 1,
        updatedAt: 2,
        members: [{ machineId: 'machine-1', priorityTier: 0, enabled: true, state: 'connected' as const }],
      },
      availability: { state: 'known' as const, connectedCount: 1, enabledCount: 1 },
    };
    expect(await openCliMachinePoolPrivateViews({ views: [available], accountContentEncryptionMode: 'plain' })).toMatchObject({
      pools: [{ pool: { name: 'Build fleet' } }],
    });
    expect(await openCliMachinePoolPrivateViews({ views: [available, {
      ...available,
      pool: { ...available.pool, id: '22345678-1234-4234-8234-123456789abc', name: { kind: 'unavailable' as const } },
    }], accountContentEncryptionMode: 'plain' })).toBeNull();
  });
});
