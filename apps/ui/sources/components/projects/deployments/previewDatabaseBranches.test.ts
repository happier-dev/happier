import { expect, it } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { PLUGIN_MANIFEST as neon } from '../../../../../../packages/plugins/deployment-neon/src/manifest';
import { PLUGIN_MANIFEST as supabase } from '../../../../../../packages/plugins/deployment-supabase/src/manifest';
import { branchListInput, inputSchema } from '../../../../../../packages/plugins/deployment-neon/src/data/schemas';
import { actionSchema } from '../../../../../../packages/plugins/deployment-supabase/src/data/schemas';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/jsonSchemaValidation';
import { PluginPortableReleaseManifestV1Schema } from '@happier-dev/protocol/plugins/availability';
import { buildPreviewBranchReadInput, placePreviewDataRow, previewBranchTargets, previewDataRow, readPreviewParent } from './previewDatabaseBranches';

function linked(pluginId: string, project: string, environment: string) {
  return { targetLink: createDeploymentTargetLinkHeaderV1({ role: 'data', targetKind: 'managed', machines: [], members: [], source: { kind: 'plugin',
    contribution: { pluginId, localId: 'database' } } }), content: {
    providerIdentity: { providerAccountId: 'organization', providerResourceId: project, providerEnvironment: environment },
    providerEnvironment: { kind: 'native' as const, selection: { branchId: environment } },
    credentialPrincipal: { kind: 'account' as const, accountId: 'owner',
      purpose: { consumer: { pluginId, localId: 'projects-link' }, purpose: 'deploy-manage' },
      target: { kind: 'account' as const, account: { service: { pluginId, localId: 'database' }, accountId: 'token' } } },
  } };
}

it('discovers branch reads from real Neon and Supabase contributions and preserves the recorded custody in each admitted input', () => {
  for (const [manifest, schema] of [[neon, inputSchema(branchListInput, true)], [supabase, actionSchema('branches-list')]] as const) {
    const row = linked(manifest.id, 'project', 'main');
    const detail = { ...createDeploymentEnvironmentDetailV1({ targetLinks: [row] }), runtimeTargetLink: null, memberVersions: {}, secretRevisions: [], builtInUrls: [] };
    const choices = previewBranchTargets([{ manifest: PluginPortableReleaseManifestV1Schema.parse(manifest) }], detail);
    expect(choices).toHaveLength(1);
    const choice = choices[0]!;
    expect(choice.actionId).toContain(manifest.id);
    const input = buildPreviewBranchReadInput(detail, choice);
    expect(input).toMatchObject({ targetLinkId: row.targetLink.id, expectedTargetLinkRevision: row.targetLink.revision,
      credentialPrincipal: row.content.credentialPrincipal, credentialRef: row.content.credentialPrincipal.target.account,
      providerIdentity: row.content.providerIdentity, providerEnvironment: row.content.providerEnvironment });
    expect(compilePluginJsonSchema(schema)({ ...input, previewChoices: true })).toBe(true);
  }
});

it('reads the provider-neutral linked parent with its database and role names, and nothing else', () => {
  const parentBranchRef = { providerProjectId: 'project', branchId: 'main' };
  expect(readPreviewParent({ branches: [], previewParent: { parentBranchRef, title: 'Production', databases: ['app', 'analytics'], roles: ['app_owner'] } }))
    .toEqual({ parentBranchRef, title: 'Production', databases: ['app', 'analytics'], roles: ['app_owner'] });
  // Supabase names no roles.
  expect(readPreviewParent({ previewParent: { parentBranchRef, title: 'Production', databases: ['postgres'] } }))
    .toEqual({ parentBranchRef, title: 'Production', databases: ['postgres'] });
  expect(readPreviewParent({ branches: [{ providerProjectId: 'project', branchId: 'main', name: 'Production' }] })).toBeNull();
});

it('preserves explicit choices and leaves the sole option to provider Save', () => {
  const parent = { parentBranchRef: { providerProjectId: 'project', branchId: 'main' }, title: 'Production', databases: ['app', 'analytics'], roles: ['app_owner'] };
  const base = { targetLinkId: 'data-link', ownership: 'happierManaged' as const };
  expect(previewDataRow(parent, base)).toEqual({ kind: 'managed', dataTargetLinkId: 'data-link', ownership: 'happierManaged',
    parentBranchRef: { providerProjectId: 'project', branchId: 'main', displayName: 'Production' } });
  expect(previewDataRow({ ...parent, roles: ['app_owner', 'analytics_reader'] },
    { ...base, database: 'analytics', role: 'analytics_reader' })).toMatchObject({ database: 'analytics', role: 'analytics_reader' });
  const implicit = previewDataRow({ ...parent, databases: ['postgres'], roles: undefined }, { ...base, database: 'postgres', role: 'gone' });
  expect(implicit).not.toHaveProperty('database');
  expect(implicit).not.toHaveProperty('role');
});

it('changes one parent without dropping the template’s other data rows', () => {
  const template = { kind: 'template' as const,
    templateRef: { sourceId: 'catalog', itemId: 'postgres', version: '17', ref: { kind: 'version' as const, version: '17' } },
    dataExportNames: ['DATABASE_URL'] };
  const before = { kind: 'managed' as const, dataTargetLinkId: 'neon', ownership: 'happierManaged' as const,
    parentBranchRef: { providerProjectId: 'project', branchId: 'main' } };
  const next = { ...before, dataTargetLinkId: 'supabase', parentBranchRef: { providerProjectId: 'ref', branchId: 'uuid' } };
  expect(placePreviewDataRow([before, template], before, next)).toEqual([next, template]);
  expect(placePreviewDataRow([template], undefined, next)).toEqual([template, next]);
  expect(placePreviewDataRow([template, before], before, { ...before, database: 'app' })).toEqual([template, { ...before, database: 'app' }]);
});
