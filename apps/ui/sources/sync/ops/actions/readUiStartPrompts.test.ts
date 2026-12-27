import { afterEach, expect, it } from 'vitest';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, type ProjectAccountWorkspaceRefV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PROMPT_LIBRARY_ROWS_ROUTE_V1 } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ArtifactStoredBodyRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBlobReadResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { prepareRestrictedStartPromptsV1 } from '@happier-dev/protocol/sessions/creation/restrictedStartPromptsV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { decodeBase64 } from '@/encryption/base64';
import { hashArtifactBinaryContent, sealArtifactBinaryContent } from '@/sync/domains/artifacts/artifactBinaryContent';
import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../../../../../../packages/plugins/design/src/artifacts/designPackageV1';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('./actionAccountContext');
const { createUiStartPromptPorts } = await import('./readUiStartPrompts');
afterEach(() => homes.reset());

it.each([
  { competingSources: false, packaged: false },
  { competingSources: true, packaged: false },
  { competingSources: false, packaged: true },
])("reads the selected Project's prompts on another person's Machine ($competingSources competing Sources, packaged: $packaged)", async ({ competingSources, packaged }) => {
  const serverId = await homes.addHome({ name: 'Prompts', serverUrl: 'https://start-prompts.test', serverIdentityId: 'srv_start_prompts', accountId: 'guest', currentAccount: true });
  const entry = (id: string, artifactId: string) => ({ id, ref: { kind: 'doc' as const, artifactId }, enabled: true, placement: 'system_append' as const });
  homes.answer(serverId, '/v2/account/settings', { body: { version: 0, content: { t: 'plain', v: {} } } });
  homes.answer(serverId, PROMPT_LIBRARY_ROWS_ROUTE_V1, { body: { status: 'listed', rows: [{ key: 'coding', revision: 1,
    content: { t: 'plain', v: { key: 'coding', value: { v: 1, scope: { kind: 'coding' }, entries: [entry('always', 'style')] } } } }] } });
  for (const [id, markdown] of [['style', 'Answer briefly.'], ['task', 'Fix the login.']]) {
    const seeded = await homes.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
      header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: id }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown, createdAtMs: 1, updatedAtMs: 1 }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
    expect(seeded?.status).toBe(200);
  }
  const homeId = 'srv_start_prompts';
  // One folder is a Project of a Team, whose documents and design system are the Team's; the other one is the person's own.
  const design = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Buttons are square.', tokenModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-surface': '#fff' } }], provenance: [], specimens: [], assets: [] };
  for (const [id, kind, body] of [['handbook', 'prompt_doc.v2', { v: 1, markdown: 'Team: ship behind a flag.', createdAtMs: 1, updatedAtMs: 1 }],
    ['notes', 'prompt_doc.v2', { v: 1, markdown: 'Own: use the staging shop.', createdAtMs: 1, updatedAtMs: 1 }], ['design', DESIGN_SYSTEM_ARTIFACT_KIND_V1, design]] as const) {
    const seeded = await homes.artifacts(serverId).handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({ id,
      header: encodePlainArtifactStoredContent({ v: 1, kind, title: id }), body: encodePlainArtifactStoredContent({ body: JSON.stringify(body) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }) });
    expect(seeded?.status).toBe(200);
  }
  // The Team owns the two; the person who made them has no Account any more.
  for (const id of ['handbook', 'design']) {
    const { ownerAccountId: _creator, ...row } = homes.artifacts(serverId).read(id)!;
    homes.artifacts(serverId).replaceStoredRow({ ...row, owner: { kind: 'team', teamId: 'team' }, access: 'view', canManageGrants: false, canDelete: false });
    homes.artifacts(serverId).seedAccountGrant(id, 'guest', 'view');
  }
  if (packaged) {
    const bytes = encodeDesignPackageV1({ snapshot: JSON.stringify(design), assets: [], fontFaces: [] });
    const blobId = 'f3d86e48-5552-4b66-af88-709c083bd131';
    const reference = { blobId, mime: DESIGN_PACKAGE_MIME_V1, sizeBytes: bytes.length, sha256: hashArtifactBinaryContent(bytes) };
    const pinnedBody = encodePlainArtifactStoredContent({ body: reference });
    homes.answer(serverId, '/v1/artifacts/design/revisions/1', { body: ArtifactStoredBodyRevisionV1Schema.parse({
      bodyVersion: 1, body: pinnedBody, createdAt: 1, sizeBytes: decodeBase64(pinnedBody).byteLength,
    }) });
    homes.answer(serverId, `/v1/artifacts/design/blobs/${blobId}`, { body: ArtifactBlobReadResponseV1Schema.parse({
      blobId, content: await sealArtifactBinaryContent(bytes, 'plain', null),
    }) });
    const headBody = encodePlainArtifactStoredContent({ body: JSON.stringify({ ...design, designMarkdown: 'Buttons are round.' }) });
    const head = homes.artifacts(serverId).read('design')!;
    homes.artifacts(serverId).replaceStoredRow({ ...head, body: headBody, bodyVersion: 2 });
  }
  const folder = (id: string, source?: ProjectAccountWorkspaceRefV1['source']): ProjectAccountWorkspaceRefV1 => ({ id, serverId: homeId, machineId: 'other-machine', rootPath: `/work/${id}`, projectKey: id, createdAtMs: 1, ...(source ? { source } : {}) });
  homes.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: createPlainProjectAccountRowListFixture({
    workspaceRefs: [folder('shop', { sourceId: 'team-shop', revision: 1 }),
      { ...folder('shop-worktree'), projectKey: 'shop' }, folder('own'),
      ...(competingSources ? [{ ...folder('other-team', { sourceId: 'other-shop', revision: 1 }), projectKey: 'shop' }] : [])],
    organizations: ['own', 'shop'].map(projectKey => ({ key: { kind: 'project-organization', serverId: homeId, projectKey },
      revision: 1, value: { promptStack: [entry('own.notes', 'notes')] } })) }) });
  const source = { ok: true, canManage: false, source: { id: 'team-shop', revision: 1, name: 'Shop', owner: { kind: 'team', teamId: 'team' }, createdByAccountId: null,
    audience: [], attachments: [{ purpose: 'context', entry: entry('team.handbook', 'handbook') },
      { purpose: 'design_system', ref: { kind: 'design_system', artifactId: 'design' }, revision: { kind: 'pinned', bodyVersion: 1 } }] } };
  homes.answer(serverId, '/v1/projects/sources/team-shop', { body: source });
  const account = await captureLazyActionAccountContext(serverId);
  const start = (path?: string) => prepareRestrictedStartPromptsV1({ ...createUiStartPromptPorts(account), promptStack: [entry('session.instructions', 'task')],
    ...(path ? { projectFolder: { machineId: 'other-machine', path } } : {}) });
  try {
    await expect(start()).resolves.toEqual({ inheritedBlocks: ['Answer briefly.'], sessionBlocks: ['Fix the login.'] });
    await expect(start('/work/own')).resolves.toEqual({ inheritedBlocks: ['Answer briefly.', 'Own: use the staging shop.'], sessionBlocks: ['Fix the login.'] });
    const teamStart = { inheritedBlocks: ['Answer briefly.', 'Team: ship behind a flag.'],
      sessionBlocks: ['Fix the login.', expect.stringContaining('Buttons are square.')] };
    if (competingSources) {
      await expect.soft(start('/work/shop')).resolves.toEqual(teamStart);
      await expect(start('/work/shop-worktree')).resolves.toEqual({
        inheritedBlocks: ['Answer briefly.', 'Own: use the staging shop.'], sessionBlocks: ['Fix the login.'],
      });
      return;
    }
    await expect(start('/work/shop')).resolves.toEqual(teamStart);
    await expect(start('/work/shop-worktree')).resolves.toEqual(teamStart);
    if (packaged) {
      homes.artifacts(serverId).requireTeamSignIn('design', 'team');
      await expect(start('/work/shop')).rejects.toMatchObject({ code: 'preparation_pending', reason: 'unavailable' });
    }
    // The Team took it away: the Session starts and says that something is missing.
    homes.answer(serverId, '/v1/projects/sources/team-shop', { status: 404, body: { ok: false, errorCode: 'not_found', error: 'not_found' } });
    await expect(start('/work/shop-worktree')).resolves.toEqual({ inheritedBlocks: ['Answer briefly.'], sessionBlocks: ['Fix the login.'], incomplete: true });
  } finally { account.dispose(); }
});
