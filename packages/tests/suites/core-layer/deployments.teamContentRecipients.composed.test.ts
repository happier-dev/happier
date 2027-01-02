import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactAccessRecipientCensusResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import {
  DeploymentEnvironmentCreateIntentInputV1Schema,
  DeploymentEnvironmentCreateResultV1Schema,
  DeploymentEnvironmentGetResultV1Schema,
  DeploymentEnvironmentUpdateResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import {
  ProjectSourcesReadOutputV1Schema,
  ProjectSourcesUpdateOutputV1Schema,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/registries';
import { TeamCreationResultV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { startDatabaseWorkbenchFixture } from '../../src/testkit/databaseWorkbench';
import { fetchJson } from '../../src/testkit/http';
import { repoRootDir } from '../../src/testkit/paths';
import { addFriend, setUsername } from '../../src/testkit/socialFriends';

// Signed-in App and CLI Actions → real server on PostgreSQL → enrolled daemon. Nothing internal is mocked.
// A Source audience reads the Source's E2EE deployment content once the keyholder has delivered
// recipient envelopes (docs/deployment.md "effective Source audience"). Exercise delivery on
// Environment Permissions Save, a Source audience edit, and creation in an already shared Project.
it.each(['Team audience', 'direct Can use grant'] as const)('E2EE deployment recipients for a %s', async scenario => {
  const started = Date.now();
  const step = (label: string) =>
    console.info(
      `TEAM-RECIPIENTS +${Math.round((Date.now() - started) / 1000)}s ${label}`,
    );
  const testDir = await mkdtemp(join(tmpdir(), 'happier-team-recipients-'));
  const fixture = await startDatabaseWorkbenchFixture({ testDir });
  try {
    const owner = await fixture.createAccount('recipients-owner');
    const outsider = await fixture.createAccount('recipients-outsider');
    await fixture.claimHomeOwner(owner);
    const machine = await fixture.enrollDaemon(owner, {
      cliLaunchSpec: {
        command: process.execPath,
        args: [
          '--import',
          resolve(
            repoRootDir(),
            'packages/cli-common/registerSourceRuntime.mjs',
          ),
          resolve(repoRootDir(), 'apps/cli/src/index.ts'),
        ],
        cwd: repoRootDir(),
      },
    });
    step('enrolled');
    const installation = MachineInstallationIdentityV1Schema.parse(
      JSON.parse(
        await readFile(
          join(machine.homeDir, 'installation-identity.json'),
          'utf8',
        ),
      ),
    );
    const ownerAccountId = readAccountIdFromToken(owner.credentials.token);
    const outsiderId = readAccountIdFromToken(outsider.credentials.token);
    if (!ownerAccountId || !outsiderId) throw new Error('Expected owner and unshared Account IDs');
    async function invoke(
      account: typeof owner,
      actionId: ActionId,
      input: unknown,
    ) {
      const result = await account.execute(actionId, input, {
        presentUserConfirmation: { actionId },
      });
      if (!result.ok)
        throw new Error(`setup ${actionId} refused (${result.errorCode})`);
      return result.result;
    }
    async function asPerson(
      account: typeof owner,
      actionId: ActionId,
      input: unknown,
    ) {
      const result = await account.executeAsPerson(actionId, input);
      if (!result.ok)
        throw new Error(`setup ${actionId} refused (${result.errorCode})`);
      return result.result;
    }
    // A daemon that has just started lists the shipped app catalog once its plugins have loaded.
    let listed;
    let catalog;
    for (const until = Date.now() + 60_000; !catalog && Date.now() < until;) {
      listed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.sources.list'].parse(
        await asPerson(owner, 'registries.sources.list', { kind: 'app' }),
      );
      catalog = listed.sources.find(
        (source) =>
          'packageContent' in source &&
          source.origin.pluginId === 'happier.deployment.templates',
      );
      if (!catalog) await delay(1_000);
    }
    if (!catalog)
      throw new Error(`setup daemon omitted the shipped app catalog (${JSON.stringify(listed)})`);
    const item = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[
      'registries.items.read'
    ].parse(
      await asPerson(owner, 'registries.items.read', {
        kind: 'app',
        sourceId: catalog.id,
        itemId: 'postgresql',
      }),
    ).item;
    if (
      item.payload.kind !== 'app' ||
      item.payload.state !== 'ready' ||
      !item.summary.version
    ) {
      throw new Error('setup PostgreSQL app is unavailable');
    }
    const templateRef = {
      sourceId: catalog.id,
      itemId: 'postgresql',
      version: item.summary.version,
      ref: item.payload.ref,
    };
    const creationClient = scenario === 'direct Can use grant' ? await owner.actionsFromEnrolledCli(machine) : owner;
    async function createEnvironment(name: string, project: { projectSourceId: string } | {
      newProject: { name: string; requestKey: string; owner: { kind: 'account'; accountId: string } };
    }) {
      const created = await creationClient.executeReviewed(
        'deployments.environments.create',
        DeploymentEnvironmentCreateIntentInputV1Schema.parse({
          serverId: fixture.serverId,
          name,
          requestKey: randomUUID(),
          ...project,
          definition: {
            from: 'catalogApp',
            templateRef,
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
        {
          externalActionTarget: {
            kind: 'machine',
            machineId: machine.target.machineId,
          },
          presentUserConfirmation: {
            actionId: 'deployments.environments.create',
          },
        },
      );
      if (!created.ok)
        throw new Error(
          `setup Environment creation refused (${created.errorCode})`,
        );
      const environmentResult = DeploymentEnvironmentCreateResultV1Schema.parse(
        created.result,
      );
      if (!environmentResult.ok)
        throw new Error(
          `setup Environment creation failed (${environmentResult.error})`,
        );
      return { serverId: fixture.serverId, environmentId: environmentResult.environmentId };
    }
    const address = await createEnvironment('Team recipients', {
      newProject: {
        name: 'Team recipients',
        requestKey: randomUUID(),
        owner: { kind: 'account', accountId: ownerAccountId },
      },
    });
    async function read(account: typeof owner, requestedEnvironment = address) {
      const result = await account.execute(
        'deployments.environments.get',
        requestedEnvironment,
      );
      if (!result.ok)
        return { ok: false as const, errorCode: result.errorCode };
      return DeploymentEnvironmentGetResultV1Schema.parse(result.result);
    }
    const initial = await read(owner);
    if (!initial.ok || !('environment' in initial))
      throw new Error('setup Environment read failed');
    if (!initial.targetLinks.length)
      throw new Error('setup Environment omitted its own-server target link');
    function requireContentArtifactId(contentArtifactId: string | null, kind: string): string {
      if (contentArtifactId === null)
        throw new Error(`setup ${kind} omitted its content Artifact`);
      return contentArtifactId;
    }
    const environmentArtifactId = requireContentArtifactId(initial.environment.contentArtifactId, 'Environment');
    const contentArtifactIds = [
      environmentArtifactId,
      ...initial.targetLinks.map(link => requireContentArtifactId(link.contentArtifactId, 'target link')),
    ];
    step('environment created');

    async function census(artifactId: string) {
      const response = await fetchJson(
        `${fixture.server.baseUrl}/v1/artifacts/${encodeURIComponent(artifactId)}/access/recipients`,
        { headers: { authorization: `Bearer ${owner.auth.token}` } },
      );
      expect(response.status, JSON.stringify(response.data)).toBe(200);
      return ArtifactAccessRecipientCensusResponseV1Schema.parse(response.data)
        .recipients;
    }
    async function enveloped(accountId: string, artifactIds = contentArtifactIds) {
      return Promise.all(
        artifactIds.map(async (artifactId) =>
          (await census(artifactId)).some(
            (row) =>
              row.recipientAccountId === accountId &&
              row.encryptedDataKey !== null,
          ),
        ),
      );
    }
    async function createTeam(name: string) {
      return TeamCreationResultV1Schema.parse(
        await invoke(owner, 'teams.create', {
          v: 1,
          name,
          initialOwnerAccountId: ownerAccountId,
          requestKey: randomUUID(),
        }),
      );
    }
    async function addTeamMember(teamId: string, accountId: string) {
      await invoke(owner, 'teams.members.add', {
        v: 1,
        teamId,
        accountId,
        role: 'member',
        historyAccess: 'all_existing',
      });
    }
    const sourceAddress = {
      serverId: fixture.serverId,
      sourceId: initial.environment.projectSourceId,
    };
    const readSource = async () => {
      const source = ProjectSourcesReadOutputV1Schema.parse(
        await invoke(owner, 'projects.sources.read', sourceAddress),
      );
      if (!source.ok)
        throw new Error(`setup Project read failed (${source.error})`);
      return source.source;
    };

    if (scenario === 'direct Can use grant') {
      const guest = await fixture.createAccount('recipients-guest');
      const guestId = readAccountIdFromToken(guest.credentials.token);
      if (!guestId) throw new Error('Expected guest Account ID');
      expect(await read(guest)).toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });
      await setUsername(fixture.server.baseUrl, owner.credentials.token, 'recipient_owner');
      await setUsername(fixture.server.baseUrl, guest.credentials.token, 'recipient_guest');
      await addFriend(fixture.server.baseUrl, owner.credentials.token, guestId);
      await addFriend(fixture.server.baseUrl, guest.credentials.token, ownerAccountId);
      const current = await readSource();
      const shared = ProjectSourcesUpdateOutputV1Schema.parse(
        await asPerson(owner, 'projects.sources.update', {
          ...sourceAddress,
          expectedRevision: current.revision,
          patch: { audience: [{ principal: { kind: 'account', accountId: guestId }, level: 'view' }] },
        }),
      );
      if (!shared.ok) throw new Error(`setup Project share failed (${shared.error})`);
      expect(await enveloped(guestId)).toEqual(contentArtifactIds.map(() => true));
      expect(await read(guest)).toMatchObject({ ok: true, environment: { capabilities: { deploy: false } } });
      step('guest opened Environment made before sharing');

      const after = await createEnvironment('After sharing', { projectSourceId: sourceAddress.sourceId });
      const afterOwner = await read(owner, after);
      if (!afterOwner.ok || !('environment' in afterOwner) || afterOwner.targetLinks.length === 0)
        throw new Error('Expected the new Environment and its initial link');
      expect(await read(guest, after)).toMatchObject({ ok: true, environment: { capabilities: { deploy: false } } });
      const newHeads = [
        requireContentArtifactId(afterOwner.environment.contentArtifactId, 'Environment'),
        ...afterOwner.targetLinks.map(link => requireContentArtifactId(link.contentArtifactId, 'target link')),
      ];
      expect(await enveloped(guestId, newHeads)).toEqual(newHeads.map(() => true));
      expect(await read(outsider, after)).toMatchObject({ ok: false, errorCode: 'deployment_unavailable' });
      return;
    }

    const member = await fixture.createAccount('recipients-member');
    const viewer = await fixture.createAccount('recipients-viewer');
    const memberId = readAccountIdFromToken(member.credentials.token);
    const viewerId = readAccountIdFromToken(viewer.credentials.token);
    if (!memberId || !viewerId) throw new Error('Expected Team member Account IDs');
    // Record the owner's Project audience before the member joins, so the App's share
    // delivers to the current Team without already provisioning the new member.
    const deployers = await createTeam('Deployers');
    const deployerRef = { kind: 'team' as const, teamId: deployers.id };
    const before = await readSource();
    const shared = ProjectSourcesUpdateOutputV1Schema.parse(
      await asPerson(owner, 'projects.sources.update', {
        ...sourceAddress,
        expectedRevision: before.revision,
        patch: { audience: [{ principal: deployerRef, level: 'view' }] },
      }),
    );
    expect(shared).toMatchObject({ ok: true });
    await addTeamMember(deployers.id, memberId);
    expect(await read(member)).toMatchObject({
      ok: false,
      errorCode: 'deployment_content_unavailable',
    });
    expect(await enveloped(memberId)).toEqual(
      contentArtifactIds.map(() => false),
    );
    step('pre-existing audience without envelopes');

    // Trigger 2: Environment Permissions Save, as the keyholding owner.
    const saved = DeploymentEnvironmentUpdateResultV1Schema.parse(
      await asPerson(owner, 'deployments.environments.update', {
        ...address,
        contentArtifactId: environmentArtifactId,
        contentHeaderVersion: initial.environment.contentHeaderVersion,
        contentBodyVersion: initial.environment.contentBodyVersion,
        expectedRevision: initial.environment.revision,
        patch: {
          deployerMode: 'chosen',
          deployerPrincipals: [deployerRef],
          dataEditorMode: 'chosen',
          dataEditors: [deployerRef],
        },
      }),
    );
    expect(saved).toMatchObject({ ok: true });
    step('permissions saved');
    expect(await enveloped(memberId)).toEqual(
      contentArtifactIds.map(() => true),
    );
    const memberView = await read(member);
    expect(memberView, JSON.stringify(memberView)).toMatchObject({
      ok: true,
      environment: {
        deployerMode: 'chosen',
        capabilities: { deploy: true, editData: true },
      },
    });

    // Trigger 1: a Source audience edit through the client Action delivers to the new audience.
    const readers = await createTeam('Readers');
    await addTeamMember(readers.id, viewerId);
    const current = await readSource();
    const updated = ProjectSourcesUpdateOutputV1Schema.parse(
      await asPerson(owner, 'projects.sources.update', {
        ...sourceAddress,
        expectedRevision: current.revision,
        patch: {
          audience: [
            { principal: deployerRef, level: 'view' },
            { principal: { kind: 'team', teamId: readers.id }, level: 'view' },
          ],
        },
      }),
    );
    expect(updated).toMatchObject({ ok: true });
    step('source audience edited');
    expect(await enveloped(viewerId)).toEqual(
      contentArtifactIds.map(() => true),
    );
    expect(await read(viewer)).toMatchObject({
      ok: true,
      environment: { capabilities: { deploy: false } },
    });

    // Outsiders stay refused and the census never names anyone outside the admitted audience.
    expect(await read(outsider)).toMatchObject({
      ok: false,
      errorCode: 'deployment_unavailable',
    });
    expect(await enveloped(outsiderId)).toEqual(
      contentArtifactIds.map(() => false),
    );
    const admitted = new Set([
      ownerAccountId,
      memberId,
      viewerId,
    ]);
    for (const artifactId of contentArtifactIds) {
      for (const row of await census(artifactId))
        expect(
          admitted.has(row.recipientAccountId),
          row.recipientAccountId,
        ).toBe(true);
    }
    const direct = await fetchJson(
      `${fixture.server.baseUrl}/v1/artifacts/${encodeURIComponent(environmentArtifactId)}`,
      { headers: { authorization: `Bearer ${outsider.auth.token}` } },
    );
    expect(direct.status).not.toBe(200);
  } finally {
    await fixture.stop();
  }
}, 1_200_000);
