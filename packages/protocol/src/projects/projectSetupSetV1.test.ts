import { describe, expect, it } from 'vitest';
import { readProjectSetupSetChildRpcEffectV1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_DEFINITION_ACTION_RPC_METHODS_V1 } from '../actions/projectDefinitionActionIdsV1.js';
import { ProjectAccountOrganizationV1Schema } from './projectAccountRowsV1.js';
import { isProjectSetupSetChildInputV1, setProjectSetupV1, type ProjectSetupSetInputV1 } from './projectSetupSetV1.js';

describe('Project setup child purposes', () => {
  const workspace = { serverId: 'home', machineId: 'machine', workspaceId: 'checkout', rootPath: '/repo' };
  const root: ProjectSetupSetInputV1 = { projectRef: { serverId: 'home', projectKey: 'project' }, workspace,
    expectedRevision: 'absent', intent: { kind: 'accept', sourceId: 'selected-source' } };
  it('admits only repository inspection as a setup decision RPC child', () => {
    expect(readProjectSetupSetChildRpcEffectV1('projects.setup.set', PROJECT_DEFINITION_ACTION_RPC_METHODS_V1['projects.inspect'])).toBe('projects.inspect');
    expect(readProjectSetupSetChildRpcEffectV1('projects.setup.set', PROJECT_DEFINITION_ACTION_RPC_METHODS_V1['projects.manifest.update'])).toBeNull();
    expect(readProjectSetupSetChildRpcEffectV1('projects.inspect', PROJECT_DEFINITION_ACTION_RPC_METHODS_V1['projects.inspect'])).toBeNull();
  });
  it('binds publication and repository reads to the exact setup decision', () => {
    expect(isProjectSetupSetChildInputV1(root, 'projects.sources.read', { serverId: 'home', sourceId: 'selected-source' })).toBe(true);
    expect(isProjectSetupSetChildInputV1(root, 'projects.sources.read', { serverId: 'home', sourceId: 'other' })).toBe(false);
    expect(isProjectSetupSetChildInputV1(root, 'projects.sources.read', { serverId: 'canonical-home', sourceId: 'selected-source' }, 'canonical-home')).toBe(true);
    expect(isProjectSetupSetChildInputV1(root, 'artifact.get', { artifactId: 'publication', projectSourceId: 'selected-source' })).toBe(true);
    expect(isProjectSetupSetChildInputV1(root, 'artifact.get', { artifactId: 'publication', projectSourceId: 'other' })).toBe(false);
    expect(isProjectSetupSetChildInputV1(root, 'projects.inspect', { workspace, read: { kind: 'editor' } })).toBe(true);
    expect(isProjectSetupSetChildInputV1(root, 'projects.inspect', { workspace: { ...workspace, rootPath: '/other' }, read: { kind: 'editor' } })).toBe(false);
    expect(isProjectSetupSetChildInputV1(root, 'projects.inspect', { workspace, read: { kind: 'execution' } })).toBe(false);
  });
  it('permits only a protected accepted detail creation and retains ordinary Artifact access checks', () => {
    expect(isProjectSetupSetChildInputV1(root, 'artifact.get', { artifactId: 'own-accepted-detail' })).toBe(true);
    expect(isProjectSetupSetChildInputV1(root, 'artifact.create', { header: { kind: 'project_setup.v1' },
      body: JSON.stringify({ kind: 'project_setup.v1', setupOverrides: { version: 1 } }) })).toBe(true);
    expect(isProjectSetupSetChildInputV1(root, 'artifact.create', { header: { kind: 'doc' }, body: 'unrelated' })).toBe(false);
    expect(isProjectSetupSetChildInputV1(root, 'artifact.update', { artifactId: 'incumbent' })).toBe(false);
    expect(isProjectSetupSetChildInputV1({ ...root, intent: { kind: 'detach' } }, 'projects.sources.read',
      { serverId: 'home', sourceId: 'selected-source' })).toBe(false);
  });
  it('saves nothing when a person accepts the shared setup they already accepted', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const documents = new Map([['publication', { header: { kind: 'project_setup.v1' }, body: JSON.stringify({ kind: 'project_setup.v1',
      manifest: { version: 1, workspace: { setup: [{ kind: 'command', command: 'pnpm install' }] } } }) }]]);
    const source = { id: 'selected-source', revision: 1, name: 'Shared', owner: { kind: 'account', accountId: 'publisher' },
      createdByAccountId: 'publisher', audience: [],
      attachments: [{ purpose: 'setup', ref: { kind: 'doc', artifactId: 'publication' }, contentRevision: revision }] };
    let organization = ProjectAccountOrganizationV1Schema.parse({});
    // The Account row and the child Actions are the process boundaries; both setup readers and the writer stay real.
    const accept = () => setProjectSetupV1({
      execute: async (actionId, input) => {
        const request = input as { artifactId?: string; header?: { kind: string }; body?: string };
        if (actionId === 'projects.sources.read') return { ok: true, result: { ok: true, source, canManage: false } };
        if (actionId === 'projects.inspect') return { ok: true, result: { definition: { basis: { kind: 'absent' }, document: null },
          detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [] } };
        if (actionId === 'artifact.create' && request.header && request.body) {
          const artifactId = `accepted-${documents.size}`;
          documents.set(artifactId, { header: request.header, body: request.body });
          return { ok: true, result: { artifactId, revision } };
        }
        const document = documents.get(request.artifactId ?? '');
        return { ok: true, result: { artifact: document ? { artifactId: request.artifactId, ...document, revision, ownerAccountId: 'owner',
          access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 } : null } };
      },
      mutateOrganization: async mutation => {
        organization = await mutation.mutate(organization);
        return { status: 'updated', revision: 1, value: organization };
      },
    }, root);
    const first = await accept();
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, row: { setupContent: { artifactId: 'accepted-1' } } });
    expect(await accept()).toMatchObject({ ok: true, row: { setupContent: { artifactId: 'accepted-1' } } });
    expect(documents.size).toBe(2);
  });
});
