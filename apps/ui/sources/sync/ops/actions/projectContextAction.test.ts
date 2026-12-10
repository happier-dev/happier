import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectContextUpdateInputV1Schema } from '@happier-dev/protocol/projects/projectContextV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowMutationRequestV1Schema, ProjectAccountRowReadRequestV1Schema,
  ProjectAccountRowReadResponseV1Schema, type ProjectAccountRowV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { PromptStackEntryV1Schema } from '@happier-dev/protocol/prompts/library/promptStacksV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { createPlainArtifactHomeFixture } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createPlainProjectAccountRowListFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { storage } from '@/sync/domains/state/storage';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import { captureLazyActionAccountContext } from './actionAccountContext';
import { createUiProjectContextAction } from './projectContextAction';

// Third-party Markdown rendering is outside this row/Artifact transport journey.
vi.mock('react-native-enriched-markdown/lib/module/web/streamingReveal.js', () => ({ splitStreamingRevealTextParts: () => { throw new Error('Unexpected rendering'); } }));

let fixture: Awaited<ReturnType<typeof createPlainArtifactHomeFixture>> | undefined;
let foreignHomeId: string | undefined;
afterEach(async () => { if (foreignHomeId) await removeServerProfile(foreignHomeId); foreignHomeId = undefined; await fixture?.dispose(); fixture = undefined; resetRuntimeFetch(); vi.restoreAllMocks(); });

describe('UI private Project context Action transport', () => {
  it('uses current Artifact reads and exact row CAS, preserves neighbors, and acknowledges repeat attaches without another write', async () => {
    let row: ProjectAccountRowV1 | undefined;
    let writes = 0;
    const foreignRequests: string[] = [];
    // Compose only the persisted Project rows; the Home fixture retains the real
    // Account/currentness and Artifact wire producers beneath the Action.
    const home = await createPlainArtifactHomeFixture('https://project-context.test', {
      handleRequest: async (path, init) => {
        if (!row) return null;
        if (path === `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/read`) {
          expect(ProjectAccountRowReadRequestV1Schema.parse(JSON.parse(String(init?.body))).key).toEqual(row.key);
          return Response.json(ProjectAccountRowReadResponseV1Schema.parse({ status: 'present', row }));
        }
        if (path.endsWith('/project-rows/list')) return Response.json({ status: 'listed', coverage: 'complete', rows: [row] });
        if (path.endsWith('/project-rows/mutate')) {
          const request = ProjectAccountRowMutationRequestV1Schema.parse(JSON.parse(String(init?.body)));
          const mutation = request.mutations[0]!;
          if (mutation.expectedRevision !== row.revision) return Response.json({ status: 'conflict', key: row.key, revision: row.revision });
          writes++;
          row = { key: row.key, revision: row.revision + 1, content: mutation.content };
          return Response.json({ status: 'updated', rows: [row], cursor: writes });
        }
        return null;
      },
      handleExternalRequest: async url => { foreignRequests.push(url); throw new Error('Wrong Home'); },
    });
    fixture = home;
    const foreignHome = await upsertServerProfile({ serverUrl: 'https://foreign-project-context.test', name: 'Foreign Context Home' });
    foreignHomeId = foreignHome.id;
    await home.boundary.handle('/v1/artifacts', { method: 'POST', body: JSON.stringify({
      id: 'doc', header: encodePlainArtifactStoredContent({ v: 1, kind: 'prompt_doc.v2', title: 'Instructions' }),
      body: encodePlainArtifactStoredContent({ body: JSON.stringify({ v: 1, markdown: 'Current instructions', createdAtMs: 0, updatedAtMs: 0 }) }),
      dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
    }) });
    const retained = PromptStackEntryV1Schema.parse({ id: 'retained', ref: { kind: 'doc', artifactId: 'other' }, placement: 'provider_asset' });
    const { setServerProfileIdentityForUrl } = await import('@/sync/domains/server/serverProfiles');
    await setServerProfileIdentityForUrl('https://project-context.test', 'srv_project-context-owner');
    const account = await captureLazyActionAccountContext(home.home.id);
    const key = { kind: 'project-organization' as const, serverId: home.home.id, projectKey: 'anchor' };
    row = createPlainProjectAccountRowListFixture({ organizations: [{ key, revision: 4,
      value: { hidden: true, pinned: true, promptStack: [retained] } }] }).rows.find(candidate => candidate.key.kind === 'project-organization');
    if (!row) throw new Error('Expected the canonical Project organization row');
    storage.getState().activateProjectAccountRowsScope({ serverId: account.serverId, accountId: account.accountId });
    try {
      const action = createUiProjectContextAction(account);
      const input = ProjectContextUpdateInputV1Schema.parse({ target: { serverId: home.home.id, projectKey: 'anchor' }, expectedRevision: 4,
        intent: { kind: 'attach', entry: { id: 'new', ref: { kind: 'doc', artifactId: 'doc', serverId: home.home.id }, required: true } } });
      const context = { surface: 'ui' as const, authority: 'present_user' as const, serverId: home.home.id, runtimeAccountId: account.accountId };
      const foreignInput = { ...input, intent: { kind: 'attach' as const, entry: { id: 'new', enabled: true, placement: 'system_append' as const,
        ref: { kind: 'doc' as const, artifactId: 'doc', serverId: foreignHome.id } } } };
      expect(await action(foreignInput, { ...context, externalActionCredential: { accountId: account.accountId, principalId: 'principal',
        credentialId: 'credential', grant: API_TOKEN_FULL_GRANT_V1 } })).toEqual({ ok: false, errorCode: 'artifact_unavailable' });
      expect(await action(foreignInput, { ...context, externalActionExecutionAuthorization: { v: 1, token: 'signed-request', binding: {
        accountId: account.accountId, custodianAccountId: account.accountId, principalId: 'principal', credentialId: 'credential',
        grant: API_TOKEN_FULL_GRANT_V1, serverIdentityId: 'home-identity', machineId: 'machine', installationId: 'installation',
        actionId: 'projects.context.update', requestId: 'request', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId: 'machine' },
      } } })).toEqual({ ok: false, errorCode: 'artifact_unavailable' });
      expect(await action(input, context)).toMatchObject({ ok: true, revision: 5, row: { hidden: true, pinned: true, promptStack: [retained, { id: 'new', required: true }] } });
      expect(await action({ ...input, expectedRevision: 5 }, context)).toMatchObject({ ok: true, revision: 5 });
      expect(await action(input, context)).toEqual({ ok: false, errorCode: 'project_context_conflict', currentRevision: 5 });
      home.boundary.clear();
      expect(await action({ ...input, expectedRevision: 5 }, context)).toEqual({ ok: false, errorCode: 'artifact_unavailable' });
      expect(await action({ ...input, target: { ...input.target, serverId: 'foreign' } }, context)).toEqual({ ok: false, errorCode: 'project_context_access_denied' });
      expect(await action(input, { ...context, runtimeAccountId: 'other' })).toEqual({ ok: false, errorCode: 'project_context_access_denied' });
      expect(await action(input, { ...context, serverId: 'foreign' })).toEqual({ ok: false, errorCode: 'project_context_access_denied' });
      expect(writes).toBe(1);
      expect(foreignRequests).toEqual([]);
      expect(storage.getState().projectAccountRows?.organizations[0]?.value).toMatchObject({ hidden: true, pinned: true, promptStack: [retained, { id: 'new' }] });
    } finally { account.dispose(); }
  });
});
