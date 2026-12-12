import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import {
  ProjectSourcesMoveToTeamOutputV1Schema,
  ProjectSourcesReadOutputV1Schema,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { TeamSummaryV1Schema } from '@happier-dev/protocol/teams/projections';

import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'team-owned-project-source-erasure' });
type Account = Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
const ownershipPaths = ['created', 'moved'] as const;
const defaults = { permissionModeByAgentTargetKey: { 'agent:happier.agent.claude/claude': 'read-only' } };

function accountId(account: Account): string {
  const id = readAccountIdFromToken(account.credentials.token);
  if (!id) throw new Error('Signed fixture Account has no identity');
  return id;
}

async function invoke(account: Account, actionId: ActionId, input: unknown) {
  const response = await account.executeReviewed(actionId, input);
  if (!response.ok) throw new Error(`${actionId} refused: ${response.errorCode}`);
  return response.result;
}

describe('Project Source lifetime after a creator erases their Account', () => {
  let fixture: TeamSetupFFixture;
  let manager: Account;
  let teamId: string;
  let artifactId: string;
  const retiringManagers = new Map<(typeof ownershipPaths)[number], Account>();

  beforeAll(async () => {
    fixture = await startTeamSetupFFixture({
      testDir: run.testDir('team-project-source-erasure'),
      dbProvider: 'sqlite',
      observeActionRequests: true,
    });
    manager = await fixture.createAccount('surviving-manager');
    expect((await fixture.claimHomeOwner(manager)).result.status).toBe('claimed');
    teamId = TeamSummaryV1Schema.parse(await invoke(manager, 'teams.create', {
      v: 1, name: 'Release project owners', requestKey: randomUUID(), initialOwnerAccountId: accountId(manager),
    })).id;
    for (const variant of ownershipPaths) {
      const retiring = await fixture.createAccount(`team-source-${variant}`);
      await invoke(manager, 'teams.members.add', {
        v: 1, teamId, role: 'admin', accountId: accountId(retiring), historyAccess: 'all_existing',
      });
      retiringManagers.set(variant, retiring);
    }
    artifactId = ArtifactActionOutputSchemasV1['artifact.create'].parse(await invoke(manager, 'artifact.create', {
      header: { v: 1, kind: 'prompt_doc.v2', title: 'Release project context' },
      body: JSON.stringify({ v: 1, markdown: 'Ship the approved release.', createdAtMs: 1, updatedAtMs: 1 }),
    })).artifactId;
    await invoke(manager, 'artifact.access.grants.set', {
      artifactId, principal: { kind: 'team', teamId }, accessLevel: 'view',
    });
  });

  afterAll(async () => fixture?.stop());

  async function createSource(creator: Account, name: string, owner: { kind: 'team'; teamId: string } | { kind: 'account'; accountId: string }) {
    const result = ProjectSourcesReadOutputV1Schema.parse(await invoke(creator, 'projects.sources.create', {
      serverId: fixture.serverId, name, requestKey: randomUUID(), owner,
    }));
    if (!result.ok) throw new Error(`Source create refused: ${result.error}`);
    return result.source;
  }

  async function readSource(reader: Account, sourceId: string) {
    const result = ProjectSourcesReadOutputV1Schema.parse(await invoke(reader, 'projects.sources.read', {
      serverId: fixture.serverId, sourceId,
    }));
    if (!result.ok) throw new Error(`Source no longer readable: ${result.error}`);
    return result;
  }

  async function erase(account: Account) {
    expect(await manager.execute('home.accounts.delete', { accountId: accountId(account) }, {
      presentUserConfirmation: { actionId: 'home.accounts.delete' },
    })).toMatchObject({ ok: true, result: { status: 'deleted' } });
  }

  it('removes a disposable Account with a private Source and leaves another Account signed in', async () => {
    const retiring = await fixture.createAccount('personal-source-control');
    const source = await createSource(retiring, 'Private checkout', { kind: 'account', accountId: accountId(retiring) });
    expect((await readSource(retiring, source.id)).source.owner).toEqual({ kind: 'account', accountId: accountId(retiring) });
    await erase(retiring);
    // The erasing Account's credential is tested at the real Home transport.
    const response = await fetch(new URL('/v1/account/settings', fixture.server.baseUrl), {
      headers: { Authorization: `Bearer ${retiring.auth.token}` },
    });
    expect(response.status).toBe(401);
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(manager, 'artifact.get', { artifactId })))
      .toMatchObject({ artifact: { header: { title: 'Release project context' } } });
  });

  it.fails.each(ownershipPaths)('reopens a %s Team Source and its context after creator erasure (Team U2)', async variant => {
    const retiring = retiringManagers.get(variant);
    if (!retiring) throw new Error('The creator must be a Team admin before the context document is shared');
    expect(ArtifactActionOutputSchemasV1['artifact.get'].parse(await invoke(retiring, 'artifact.get', { artifactId })))
      .toMatchObject({ artifact: { header: { title: 'Release project context' } } });
    const owner = { kind: 'team', teamId } as const;
    const made = await createSource(retiring, `Team project ${variant}`,
      variant === 'created' ? owner : { kind: 'account', accountId: accountId(retiring) });
    const source = variant === 'moved'
      ? await retiring.withPersonActionClient(async execute => {
          const response = await execute('projects.sources.moveToTeam', {
            serverId: fixture.serverId, sourceId: made.id, expectedRevision: made.revision, teamId, requestKey: randomUUID(),
          }, { presentUserConfirmation: { actionId: 'projects.sources.moveToTeam' } });
          if (!response.ok) throw new Error(`Source Move refused: ${response.errorCode}`);
          const moved = ProjectSourcesMoveToTeamOutputV1Schema.parse(response.result);
          if (!('kind' in moved) || moved.kind !== 'completed') throw new Error('Source Move did not complete');
          return moved.source;
        })
      : made;
    const attachment = { purpose: 'context', entry: {
      id: 'release-context', ref: { kind: 'doc', artifactId }, enabled: true, placement: 'system_append',
    } };
    const updated = ProjectSourcesReadOutputV1Schema.parse(await invoke(retiring, 'projects.sources.update', {
      serverId: fixture.serverId, sourceId: source.id, expectedRevision: source.revision,
      patch: { attachment: { kind: 'attach', attachment }, sessionDefaults: { expectedRevision: 'absent', defaults } },
    }));
    if (!updated.ok) throw new Error(`Source context and defaults update refused: ${updated.error}`);
    const before = await readSource(manager, source.id);
    expect(before).toMatchObject({ source: { owner, attachments: [attachment] }, sessionDefaults: { defaults } });

    await erase(retiring);
    fixture.takeRequestObservations();
    const reopened = await readSource(manager, source.id);
    expect(reopened).toMatchObject({
      source: { id: source.id, owner, attachments: [attachment] },
      sessionDefaults: before.sessionDefaults,
    });
    expect(fixture.takeRequestObservations().filter(({ method }) => ['PUT', 'PATCH', 'DELETE'].includes(method))).toEqual([]);
  });
});
