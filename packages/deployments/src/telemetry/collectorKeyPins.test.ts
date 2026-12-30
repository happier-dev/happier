import { describe, expect, it } from 'vitest';
import { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { prepareRuntimeLinkCollectorPinHeaderV1 } from './collectorKeyPins.js';
import { readDeploymentTargetLinkArtifactV1 } from '@happier-dev/protocol/deployments/deploymentTargetLinkContentV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealMachineInstallationKeySelfBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { computeMachineInstallationKeyFingerprintV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import { XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import tweetnacl from 'tweetnacl';
import { prepareSourceTelemetryCollectorGrantV1, readSavedHealthWatcherKeyPinV1, readTelemetryCollectorKeyPinsV1 } from './export.js';

// The Home header read and the Account Artifact opener are the reader's genuine boundaries.
function environment(
  id: string,
  telemetryCollector?: {
    machineId: string;
    installationKeyFingerprint: string;
  },
  savedHealthWatcherPins?: { machineId: string; installationId: string; installationKeyFingerprint: string }[],
) {
  const detail = createDeploymentEnvironmentDetailV1();
  const header = {
    ...detail.environment,
    id,
    contentArtifactId: `${id}-content`,
  };
  const artifact = ArtifactDocumentV1Schema.parse({
    artifactId: header.contentArtifactId,
    ownerAccountId: 'owner',
    access: 'owner',
    publicAudience: 'none',
    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: id },
    body: JSON.stringify({
      ...detail.content,
      ...(telemetryCollector ? { telemetryCollector } : {}),
      ...(savedHealthWatcherPins ? { savedHealthWatcherPins } : {}),
    }),
    revision: {
      headerVersion: header.contentHeaderVersion,
      bodyVersion: header.contentBodyVersion,
    },
    seq: 1,
    createdAt: 1,
    updatedAt: 1,
  });
  return { header, artifact };
}
const pin = {
  machineId: 'collector',
  installationKeyFingerprint: 'f'.repeat(43),
};

describe('Environment collector key pins', () => {
  it('opens the saved watcher installation pin independently of the collector and a prior watcher installation', async () => {
    const watcher = { machineId: 'watcher', installationId: 'current', installationKeyFingerprint: 'a'.repeat(43) };
    const row = environment('pinned', pin, [watcher]);
    const ports = {
      listEnvironments: async () => [row.header],
      readArtifacts: async () => [row.artifact],
    };
    await expect(readSavedHealthWatcherKeyPinV1({ environmentId: 'pinned', ...watcher }, ports))
      .resolves.toEqual({ environmentId: 'pinned', watcher });
    await expect(readSavedHealthWatcherKeyPinV1({ environmentId: 'pinned', ...watcher, installationId: 'old' }, ports))
      .resolves.toBeUndefined();
    await expect(readSavedHealthWatcherKeyPinV1({ environmentId: 'pinned', machineId: pin.machineId, installationId: 'current' }, ports))
      .resolves.toBeUndefined();
  });

  it("names the Project's owner in the pins that a manager of somebody else's Project shares", async () => {
    const row = environment('pinned', pin);
    const header = { ...row.header, telemetryMachineId: pin.machineId };
    const headers: unknown[] = [];
    const share = (accountId: string) => prepareSourceTelemetryCollectorGrantV1(
      { serverId: 'home', sourceId: header.projectSourceId, expectedRevision: 1, patch: { audience: [] } }, { surface: 'ui' }, {
        accountId, deploymentAction: async () => ({ ok: true, items: [header], coverage: 'complete', nextCursor: null }), readArtifacts: async () => [row.artifact],
        createArtifact: async request => { headers.push(request.header.projectSource); return { artifactId: 'pins', revision: { headerVersion: 1, bodyVersion: 1 } }; },
        prepareRecipients: async () => true,
      });
    const { owner } = header;
    if (owner.kind !== 'account') throw new Error('Expected a personal Project');
    await share('manager');
    await share(owner.accountId);
    expect(headers).toEqual([{ id: header.projectSourceId, owner }, { id: header.projectSourceId }]);
  });

  it('opens the Source grant for a different Account without opening the Environment', async () => {
    const row = environment('pinned', pin);
    const sourceId = row.header.projectSourceId;
    const reference = { contentArtifactId: 'source-pins', contentHeaderVersion: 1, contentBodyVersion: 1 };
    const grant = {
      ...row.artifact, artifactId: reference.contentArtifactId, ownerAccountId: 'granter',
      access: 'read' as const, revision: { headerVersion: 1, bodyVersion: 1 },
      header: { kind: SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1, title: 'Telemetry collector pins' },
      body: JSON.stringify({ projectSourceId: sourceId, pins: [{ environmentId: row.header.id, collector: pin }] }),
    };
    const readFor = (requester: string) => readTelemetryCollectorKeyPinsV1([row.header.id], {
      listEnvironments: async () => [{ ...row.header, telemetryCollectorGrant: reference }],
      readArtifacts: async ids => ids.map(() => null),
      readSourceGrantArtifact: async (id: string, projectSourceId: string) =>
        id === grant.artifactId && projectSourceId === sourceId && requester === 'recipient' ? grant : null,
    });
    await expect(readFor('recipient')).resolves.toEqual([{ environmentId: row.header.id, collector: pin }]);
    await expect(readFor('outsider').catch(parseActionExecuteFailure)).resolves.toMatchObject({
      ok: false, errorCode: 'deployment_content_unavailable',
    });
  });

  it.each(['pinned', 'unpinned', 'missing-key', 'plain', 'invalid-plain'] as const)('reads a redacted Environment runtime Link (%s)', async mode => {
    const present = mode === 'pinned' || mode === 'missing-key';
    const plain = mode === 'plain' || mode === 'invalid-plain';
    const row = environment('shared');
    const link = createDeploymentTargetLinkHeaderV1({ environmentId: row.header.id });
    const runtimeLinkPin = { ...pin, installationId: 'collector-installation' };
    const artifact = {
      ...row.artifact, artifactId: link.contentArtifactId, access: 'read' as const,
      revision: { headerVersion: link.contentHeaderVersion, bodyVersion: link.contentBodyVersion },
      encryptionMode: plain ? 'plain' as const : 'e2ee' as const,
      dataKey: plain || mode === 'missing-key' ? null : new Uint8Array(32),
      header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Runtime',
        ...(present ? { telemetryCollectorPin: { environmentId: row.header.id, collector: runtimeLinkPin } } : {}) },
      body: mode === 'invalid-plain' ? 'unreadable content' : '{}',
    };
    const result = await readTelemetryCollectorKeyPinsV1([row.header.id], {
      listEnvironments: async () => [{ ...row.header, contentRedacted: true as const, contentArtifactId: null,
        runtimeTargetLinkId: link.id }],
      readArtifacts: async () => { throw new Error('A redacted Environment has no content to open'); },
      readRuntimeLink: async () => link,
      readArtifactWithKey: async (id: string) => id === link.contentArtifactId ? artifact : null,
    }).catch(parseActionExecuteFailure);
    if (mode === 'plain') {
      expect(result).toEqual([{ environmentId: row.header.id, runtimeLinkPin: 'plain' }]);
      return;
    }
    if (mode === 'invalid-plain') {
      expect(result).toMatchObject({ ok: false, errorCode: 'deployment_content_unavailable' });
      return;
    }
    expect(result).toEqual(mode === 'pinned' ? [{ environmentId: row.header.id, runtimeLinkPin }] : expect.objectContaining({
      errorCode: 'telemetry_collector_owner_open_required', details: { environmentIds: [row.header.id], recovery: 'owner_open_environment' },
    }));
  });

  it('replaces an old pin with the current installation verified by the owner device', () => {
    const row = environment('shared');
    const link = createDeploymentTargetLinkHeaderV1({ environmentId: row.header.id });
    const recipient = tweetnacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(9));
    const contentRoot = new Uint8Array(32).fill(7);
    const xWing = new Uint8Array(XWING_DRAFT11_PUBLIC_KEY_BYTES).fill(8);
    const identity = { homeId: 'home', accountId: 'owner', machineId: 'current-machine', installationId: 'current-installation' };
    const machine = {
      id: identity.machineId, installationId: identity.installationId,
      installationPublicKey: encodeBase64(recipient.publicKey),
      installationXWingPublicKey: encodeBase64(xWing, 'base64url'),
      installationKeySelfBindingV1: sealMachineInstallationKeySelfBindingV1({
        contentRoot, target: { ...identity, installationPublicKey: recipient.publicKey, installationXWingPublicKey: xWing },
        randomBytes: tweetnacl.randomBytes,
      }),
    };
    const artifact = {
      ...row.artifact, artifactId: link.contentArtifactId,
      revision: { headerVersion: link.contentHeaderVersion, bodyVersion: link.contentBodyVersion },
      header: { kind: DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, title: 'Runtime',
        telemetryCollectorPin: { environmentId: row.header.id, collector: { ...pin, installationId: 'previous' } } },
      body: '{}',
    };
    const options = { ...identity, contentRoot, environmentId: row.header.id, link, artifact, machine };
    const changed = prepareRuntimeLinkCollectorPinHeaderV1(options);
    expect(changed).toEqual({ ...artifact.header,
      telemetryCollectorPin: { environmentId: row.header.id, collector: {
        machineId: identity.machineId, installationId: identity.installationId,
        installationKeyFingerprint: computeMachineInstallationKeyFingerprintV1(recipient.publicKey),
      } } });
    expect(prepareRuntimeLinkCollectorPinHeaderV1({ ...options,
      machine: { ...machine, installationKeySelfBindingV1: undefined } })).toBeUndefined();
    if (!changed) throw new Error('Expected the verified pin to be published');
    const saved = { ...artifact, header: changed };
    expect(readDeploymentTargetLinkArtifactV1(link, saved)).toMatchObject({ ok: true, content: {} });
    expect(prepareRuntimeLinkCollectorPinHeaderV1({ ...options, artifact: saved })).toBeUndefined();
  });

  it('uses the admitted Artifact revision and carries only its key without listing Environments', async () => {
    const row = environment('pinned', pin);
    const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = row.header;
    const reference = { contentArtifactId, contentHeaderVersion, contentBodyVersion };
    const dataKey = new Uint8Array(32).fill(7);
    const ports = {
      listEnvironments: async () => { throw new Error('Unexpected Environment admission'); },
      readArtifacts: async () => { throw new Error('Unexpected unscoped Artifact read'); },
      readArtifactWithKey: async (id: string) => id === contentArtifactId
        ? { ...row.artifact, encryptionMode: 'e2ee' as const, dataKey }
        : null,
    };
    await expect(readTelemetryCollectorKeyPinsV1(['pinned'], ports, {
      environmentId: 'pinned', environmentContent: reference,
    })).resolves.toEqual([{ environmentId: 'pinned', collector: pin,
      environmentContent: { reference, contentKey: dataKey } }]);
    const refused = await readTelemetryCollectorKeyPinsV1(['pinned'], ports, {
      environmentId: 'pinned', environmentContent: { ...reference, contentBodyVersion: contentBodyVersion + 1 },
    }).catch(error => parseActionExecuteFailure(error));
    expect(refused).toMatchObject({
      ok: false,
      errorCode: 'deployment_content_unavailable',
      failureCause: { phase: 'deployment.artifact.revision' },
    });
  });

  it('reads each admitted Environment pin from its private content, and reports an unbound one as absent', async () => {
    const rows = [environment('pinned', pin), environment('unbound')];
    const opened = new Map(
      rows.map((row) => [row.artifact.artifactId, row.artifact]),
    );
    await expect(
      readTelemetryCollectorKeyPinsV1(['pinned', 'unbound'], {
        listEnvironments: async () => rows.map((row) => row.header),
        readArtifacts: async (ids) => ids.map((id) => opened.get(id) ?? null),
      }),
    ).resolves.toEqual([
      { environmentId: 'pinned', collector: pin },
      { environmentId: 'unbound' },
    ]);
  });

  it('refuses with a typed failure and phase when the reader cannot open an admitted Environment', async () => {
    const row = environment('pinned', pin);
    for (const [ports, expectedPhase] of [
      [
        {
          listEnvironments: async () => [],
          readArtifacts: async () => [row.artifact],
        },
        'deployment.telemetry.pin.list',
      ],
      [
        {
          listEnvironments: async () => [row.header],
          readArtifacts: async () => [null],
        },
        'deployment.artifact.missing',
      ],
    ] as const) {
      const refused = await readTelemetryCollectorKeyPinsV1(
        ['pinned'],
        ports,
      ).catch((error) => parseActionExecuteFailure(error));
      expect(refused).toMatchObject({
        ok: false,
        errorCode: 'deployment_content_unavailable',
        failureCause: { phase: expectedPhase },
      });
    }
  });
});
