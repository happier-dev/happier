import { describe, expect, it } from 'vitest';
import { ArtifactDocumentV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SOURCE_TELEMETRY_COLLECTOR_PINS_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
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
