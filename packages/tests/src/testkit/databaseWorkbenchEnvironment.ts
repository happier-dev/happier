import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { DeploymentContentV1Schema } from '@happier-dev/deployments/contracts/v1';
import { type ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
  DeploymentEnvironmentCreateIntentInputV1Schema,
  DeploymentEnvironmentCreateResultV1Schema,
  DeploymentEnvironmentGetResultV1Schema,
  DeploymentReceiptGetResultV1Schema,
  DeploymentReceiptResultV1Schema,
  DeploymentBindingsSetResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import {
  sealSavedSecretResourceRecipientEnvelopeV1,
  sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';

import { createCredentialedAccountArtifactStore } from '../../../../apps/cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import type { startDatabaseWorkbenchFixture } from './databaseWorkbench';
import type { trackDatabaseWorkbenchDeployments } from './databaseWorkbenchDeployments';


const run = promisify(execFile);

type Fixture = Awaited<ReturnType<typeof startDatabaseWorkbenchFixture>>;
type Owner = Awaited<ReturnType<Fixture['createAccount']>>;
type Machine = Awaited<ReturnType<Fixture['enrollDaemon']>>;

/** Deploy a real catalog PostgreSQL Environment and expose its fixture-owned admin connection. */
export async function provisionDatabaseWorkbenchEnvironment(
  fixture: Fixture, owner: Owner, machine: Machine, deployments: ReturnType<typeof trackDatabaseWorkbenchDeployments>, name: string,
) {
  const ownerCli = await owner.actionsFromEnrolledCli(machine);
  const installation = MachineInstallationIdentityV1Schema.parse(
    JSON.parse(
      await readFile(
        join(machine.homeDir, 'installation-identity.json'),
        'utf8',
      ),
    ),
  );
  const onMachine = (actionId: ActionId) => ({
    externalActionTarget: {
      kind: 'machine' as const,
      machineId: machine.target.machineId,
    },
    presentUserConfirmation: { actionId },
  });
  async function reviewed(
    actionId: ActionId,
    input: unknown,
    machineTarget = false,
  ) {
    const result = await (machineTarget ? ownerCli : owner).executeReviewed(
      actionId,
      input,
      machineTarget
        ? onMachine(actionId)
        : { presentUserConfirmation: { actionId } },
    );
    if (!result.ok) {
      const cause = result.failureCause;
      if (cause) console.info('DBW deployment fixture Action failure', {
        phase: cause.phase, errorCode: cause.errorCode,
        nativeErrorCode: 'nativeErrorCode' in cause ? cause.nativeErrorCode : undefined,
        nativeErrorReason: 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined,
      });
      throw new Error(`DBW deployment fixture ${actionId} refused (${result.errorCode})`);
    }
    return result.result;
  }
  async function asPerson(actionId: ActionId, input: unknown) {
    const result = await owner.executeAsPerson(actionId, input);
    if (!result.ok)
      throw new Error(`DBW deployment fixture ${actionId} refused (${result.errorCode})`);
    return result.result;
  }
  const catalog = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list']
    .parse(await asPerson('registries.sources.list', { kind: 'app' }))
    .sources.find(
      (source) =>
        'packageContent' in source &&
        source.origin.pluginId === 'happier.deployment.templates',
    );
  if (!catalog)
    throw new Error('DBW deployment fixture daemon omitted the shipped app catalog');
  const item = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[
    'registries.items.read'
  ].parse(
    await asPerson('registries.items.read', {
      kind: 'app',
      sourceId: catalog.id,
      itemId: 'postgresql',
    }),
  ).item;
  if (
    item.payload.kind !== 'app' ||
    item.payload.state !== 'ready' ||
    !item.summary.version
  )
    throw new Error('DBW deployment fixture PostgreSQL app is unavailable');
  const created = DeploymentEnvironmentCreateResultV1Schema.parse(
    await reviewed(
      'deployments.environments.create',
      DeploymentEnvironmentCreateIntentInputV1Schema.parse({
        serverId: fixture.serverId,
        name,
        requestKey: randomUUID(),
        newProject: {
          name,
          requestKey: randomUUID(),
          owner: {
            kind: 'account',
            accountId: readAccountIdFromToken(owner.credentials.token),
          },
        },
        definition: {
          from: 'catalogApp',
          templateRef: {
            sourceId: catalog.id,
            itemId: 'postgresql',
            version: item.summary.version,
            ref: item.payload.ref,
          },
        },
        protection: 'nonProduction',
        purpose: 'standard',
        deployerMode: 'managers',
        controllerMachineId: machine.target.machineId,
        buildMachineId: machine.target.machineId,
        firstTargetLink: {
          machines: [
            {
              machineId: machine.target.machineId,
              installationId: installation.installationId,
            },
          ],
        },
      }),
      true,
    ),
  );
  if (!created.ok)
    throw new Error(
      `DBW deployment fixture Environment creation failed (${created.error})`,
    );
  const address = {
    serverId: fixture.serverId,
    environmentId: created.environmentId,
  };
  async function environment() {
    const read = DeploymentEnvironmentGetResultV1Schema.parse(
      await reviewed('deployments.environments.get', address),
    );
    if (!read.ok)
      throw new Error(`DBW fixture Environment read failed (${read.error})`);
    return read.environment;
  }
  const initial = await environment();
  const targetLinkId = initial.runtimeTargetLinkId;
  if (!targetLinkId)
    throw new Error('DBW deployment fixture Environment omitted its runtime target');
  const recordedProject = await deployments.recordInitialDeploy(owner, machine, { environmentId: address.environmentId, targetLinkId });
  const deployed = DeploymentReceiptResultV1Schema.parse(
    await reviewed('deployments.deploy', { ...address, targetLinkId }, true),
  );
  if (!deployed.ok || !('deploymentId' in deployed))
    throw new Error('DBW deployment fixture native deployment did not settle');
  const record = DeploymentReceiptGetResultV1Schema.parse(
    await reviewed('deployments.receipts.get', {
      ...address,
      deploymentId: deployed.deploymentId,
    }),
  );
  if (!record.ok)
    throw new Error(`DBW deployment fixture receipt read failed (${record.error})`);
  const { contentArtifactId } = record.deployment;
  if (!contentArtifactId)
    throw new Error('DBW deployment fixture receipt omitted its content Artifact');
  const artifact = await runWithServerHttpBaseUrl(
    fixture.server.baseUrl,
    () =>
      createCredentialedAccountArtifactStore(owner.credentials).read(
        contentArtifactId,
      ),
  );
  if (!artifact || typeof artifact.body !== 'string')
    throw new Error('DBW deployment fixture receipt content is unavailable');
  const project = DeploymentContentV1Schema.parse(JSON.parse(artifact.body))
    .ownServer?.approvedInputBasis.physicalProjectName;
  if (!project)
    throw new Error('DBW deployment fixture receipt omitted its native project');
  if (project !== recordedProject)
    throw new Error('DBW deployment fixture receipt names a different native project');
  const container = (
    await run('docker', [
      'ps',
      '--quiet',
      '--filter',
      `label=com.docker.compose.project=${project}`,
      '--filter',
      'label=com.docker.compose.service=database',
    ])
  ).stdout.trim();
  if (!container || /\s/u.test(container))
    throw new Error('DBW deployment fixture must identify exactly one database container');
  const admin = (sql: string) =>
    run('docker', [
      'exec',
      container,
      'psql',
      '-X',
      '-A',
      '-t',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'happier',
      '-d',
      'app',
      '-c',
      sql,
    ]);
  async function password(name: string) {
    const resourceId = randomUUID();
    const resourceDataKey = Uint8Array.from(randomBytes(32));
    try {
      await reviewed('secrets.shared.create', {
        resourceId,
        displayName: name,
        kind: 'password',
        encryptionMode: 'e2ee',
        storedContent: sealSavedSecretResourceStoredContentV1({
          resourceId,
          mode: 'e2ee',
          resourceDataKey,
          randomBytes,
          content: { v: 1, name, kind: 'password', value: randomUUID() },
        }),
        keyEnvelopes: [
          {
            recipientAccountId: readAccountIdFromToken(
              owner.credentials.token,
            ),
            ...sealSavedSecretResourceRecipientEnvelopeV1({
              resourceDataKey,
              recipientContentPublicKey:
                owner.credentials.encryption.publicKey,
              randomBytes,
            }),
          },
        ],
      });
    } finally {
      resourceDataKey.fill(0);
    }
    return {
      kind: 'secret' as const,
      ref: formatSharedSavedSecretRefV1(resourceId),
      resourceRevision: 1,
    };
  }
  async function bind(set: unknown[], remove: unknown[] = []) {
    const result = DeploymentBindingsSetResultV1Schema.parse(
      await reviewed(
        'deployments.bindings.set',
        {
          ...address,
          expectedRevision: (await environment()).revision,
          set,
          remove,
        },
        true,
      ),
    );
    if (!result.ok)
      throw new Error(`DBW fixture bindings.set failed (${result.error})`);
  }
  async function update(patch: unknown) {
    const current = await environment();
    await reviewed('deployments.environments.update', {
      ...address,
      expectedRevision: current.revision,
      contentArtifactId: current.contentArtifactId,
      contentHeaderVersion: current.contentHeaderVersion,
      contentBodyVersion: current.contentBodyVersion,
      patch,
    });
  }
  const writeRole = {
    purpose: 'dataRole',
    service: 'database',
    role: 'write',
  };
  const target = {
    kind: 'deployment_service' as const,
    environment: { ...address, projectSourceId: initial.projectSourceId },
    deploymentId: deployed.deploymentId,
    targetLinkId,
    serviceId: 'database',
    database: 'app',
  };
  return { reviewed, asPerson, ownerCli, onMachine, address, environment, initial, targetLinkId, deployed, target,
    admin, password, bind, update, writeRole };
}
