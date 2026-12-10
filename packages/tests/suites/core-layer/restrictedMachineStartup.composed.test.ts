import { randomBytes, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';

import {
  encodeRestrictedMachineStartupFixtureContent,
  withRestrictedMachineStartupClient,
} from '../../../../apps/cli/src/daemon/testkit/restrictedMachineStartup.testkit';
import { withRestrictedMachineStartupHome } from '../../../../apps/server/sources/testkit/restrictedMachineStartupHarness.mjs';

it('opens its own Restricted Machine during CLI startup, refuses a sibling and registers daemon control', async () => {
  await withRestrictedMachineStartupHome('srv_restricted_startup', async home => {
    await withRestrictedMachineStartupClient(async cli => {
      const { accountId, scope, signInId, token } = await home.createSignIn(cli.installationId);
      const { machineId } = scope;
      const expected = { ...scope, accountId,
        installationEd25519Pk: cli.installationEd25519Pk, installationXWingPk: cli.installationXWingPk };
      const recoverySecret = randomBytes(32);
      const accountMlDsa65PublicKey = await deriveAccountMlDsa65PublicKey(deriveAccountSigningSeedV2(recoverySecret));
      const accountMlDsa65Pk = encodeBase64(accountMlDsa65PublicKey, 'base64url');
      const binding = await signMachineInstallationBindingV1({ payload: expected, recoverySecret, accountMlDsa65Pk, randomBytes });
      if (!binding) throw new Error('Expected a signed installation binding');
      const dataKey = new Uint8Array(randomBytes(32));
      const envelope = await sealMachineInstallationDataKeyEnvelopeV1({
        dataKey, binding, expected, accountMlDsa65Pk, scope: { purpose: 'machine' }, randomBytes,
      });
      if (!envelope) throw new Error('Expected the installation key envelope');
      const metadata = { host: 'restricted-fixture', platform: 'linux', happyCliVersion: 'test',
        homeDir: '/home/fixture', happyHomeDir: '/home/fixture/.happier' };
      const daemonState = { status: 'running' as const };
      const siblingId = await home.publishMachine({
        binding, signInId, envelope,
        metadata: encodeRestrictedMachineStartupFixtureContent(dataKey, metadata),
        daemonState: encodeRestrictedMachineStartupFixtureContent(dataKey, daemonState),
      });
      await cli.install({ binding, token, accountMlDsa65PublicKey });
      const startup = await cli.connect(home.origin, token);
      const opened = await startup.register(machineId, metadata);
      expect(opened).toMatchObject({
        machineId, didRotateMachineId: false,
        machine: { metadata, daemonState, encryptionMode: 'e2ee', encryptionKey: dataKey },
      });
      await expect(startup.readMachine(siblingId)).rejects.toMatchObject({ code: 'machine_content_key_unavailable' });
      for (const suffix of ['', '/installation-data-key']) {
        const response = await fetch(`${home.origin}/v1/machines/${siblingId}${suffix}`, { headers: { Authorization: `Bearer ${token}` } });
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: 'present_user_required' });
      }
      await startup.registerControl(opened.machine);

      const sessionId = randomUUID();
      const sessionKey = new Uint8Array(randomBytes(32));
      const sessionEnvelope = await sealMachineInstallationDataKeyEnvelopeV1({
        dataKey: sessionKey, binding, expected, accountMlDsa65Pk, scope: { purpose: 'session', sessionId }, randomBytes,
      });
      if (!sessionEnvelope) throw new Error('Expected the Session installation envelope');
      const sessionMetadata = { flavor: 'codex', path: '/tmp/placed-session', codexSessionId: 'native-continuation' };
      const agentState = { controlledByUser: true };
      const published = {
        binding,
        metadata: encodeBase64(await sealSessionDataKeyBundleV0(sessionMetadata, sessionKey)),
        agentState: encodeBase64(await sealSessionDataKeyBundleV0(agentState, sessionKey)),
      };
      await home.publishPlacedSession({ ...published, sessionId, envelope: sessionEnvelope });
      const unregisteredSessionId = randomUUID();
      await home.publishPlacedSession({ ...published, sessionId: unregisteredSessionId, envelope: null, publisherGeneration: 0n });
      await expect(cli.attachSession(home.origin, token, unregisteredSessionId)).resolves.toEqual({
        ok: false, reason: 'credential_scope_denied',
      });
      const keylessSessionId = randomUUID();
      await home.publishPlacedSession({ ...published, sessionId: keylessSessionId, envelope: null });
      const foreignSessionId = randomUUID();
      await home.publishPlacedSession({
        ...published, sessionId: foreignSessionId, envelope: sessionEnvelope, placementMachineId: siblingId,
      });

      await expect(cli.attachSession(home.origin, token, sessionId)).resolves.toMatchObject({
        ok: true,
        vendorResumeId: sessionMetadata.codexSessionId,
        attachPayload: {
          encryptionVariant: 'dataKey', encryptionKeyBase64: encodeBase64(sessionKey),
          lastObservedMessageSeq: 42,
          snapshot: { metadata: sessionMetadata, metadataVersion: 7, agentState, agentStateVersion: 3 },
        },
      });
      await expect(cli.attachSession(home.origin, token, keylessSessionId)).resolves.toEqual({
        ok: false, reason: 'restricted_machine_session_requires_trusted_fork',
      });
      await expect(cli.attachSession(home.origin, token, foreignSessionId)).resolves.toEqual({
        ok: false, reason: 'credential_scope_denied',
      });
    });
  });
});
