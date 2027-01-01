import { describe, expect, it } from 'vitest';
import { readProjectSetupSetChildRpcEffectV1 } from '../actions/projectActionIdsV1.js';
import { PROJECT_DEFINITION_ACTION_RPC_METHODS_V1 } from '../actions/projectDefinitionActionIdsV1.js';
import { ProjectAccountOrganizationV1Schema } from './projectAccountRowsV1.js';
import { isProjectSetupSetChildInputV1, ProjectSetupSetInputV1Schema, setProjectSetupV1, type ProjectSetupSetInputV1 } from './projectSetupSetV1.js';
import { ProjectManifestV1Schema, type ProjectManifestV1 } from '../workspaces/projectSetup/projectManifestV1.js';
import { readAcceptedProjectSetupV1 } from './projectSetupV1.js';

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
  function setupFixture() {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const documents = new Map([['publication', { header: { kind: 'project_setup.v1' }, body: JSON.stringify({ kind: 'project_setup.v1',
      manifest: { version: 1, workspace: { setup: [{ kind: 'command', command: 'pnpm install' }] } } }) }]]);
    const source = { id: 'selected-source', revision: 1, name: 'Shared', owner: { kind: 'account', accountId: 'publisher' },
      createdByAccountId: 'publisher', audience: [],
      attachments: [{ purpose: 'setup', ref: { kind: 'doc', artifactId: 'publication' }, contentRevision: revision }] };
    let organization = ProjectAccountOrganizationV1Schema.parse({});
    // The Account row and the child Actions are the process boundaries; both setup readers and the writer stay real.
    let revisionNumber = -1;
    let repository: 'absent' | 'invalid' | 'unreadable' | ProjectManifestV1 = 'absent';
    const artifact = (artifactId: string) => {
      const document = documents.get(artifactId);
      return document ? { artifactId, ...document, revision, ownerAccountId: 'owner',
        access: 'owner' as const, publicAudience: 'none' as const, seq: 1, createdAt: 1, updatedAt: 1 } : null;
    };
    const set = (intent: ProjectSetupSetInputV1['intent'], expectedRevision: ProjectSetupSetInputV1['expectedRevision'] = revisionNumber < 0 ? 'absent' : revisionNumber) => setProjectSetupV1({
      execute: async (actionId, input) => {
        const request = input as { artifactId?: string; header?: { kind: string }; body?: string };
        if (actionId === 'projects.sources.read') return { ok: true, result: { ok: true, source, canManage: false } };
        if (actionId === 'projects.inspect') {
          if (repository === 'unreadable') return { ok: false, errorCode: 'EACCES', error: 'EACCES' };
          const definition = repository === 'invalid' ? { basis: { kind: 'present', hash: 'a'.repeat(64) },
            document: { status: 'invalid', diagnostics: [] } } : repository === 'absent'
              ? { basis: { kind: 'absent' }, document: null }
              : { basis: { kind: 'present', hash: 'a'.repeat(64) },
                document: { status: 'valid', manifest: repository, diagnostics: [] } };
          return { ok: true, result: { definition,
            detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] }, importCandidates: [] } };
        }
        if (actionId === 'artifact.create' && request.header && request.body) {
          const artifactId = `accepted-${documents.size}`;
          documents.set(artifactId, { header: request.header, body: request.body });
          return { ok: true, result: { artifactId, revision } };
        }
        return { ok: true, result: { artifact: artifact(request.artifactId ?? '') } };
      },
      mutateOrganization: async mutation => {
        if (mutation.expectedRevision !== (revisionNumber < 0 ? 'absent' : revisionNumber)) return { status: 'conflict', revision: revisionNumber };
        organization = await mutation.mutate(organization);
        return { status: 'updated', revision: ++revisionNumber, value: organization };
      },
    }, { ...root, intent, expectedRevision });
    return { documents, accept: () => set(root.intent), set,
      setRepository: (status: typeof repository) => { repository = status; },
      reopen: () => readAcceptedProjectSetupV1({ ...organization, readArtifact: async id => artifact(id) }) };
  }
  const addNames = (...names: string[]): ProjectSetupSetInputV1['intent'] => ({ kind: 'addVariableNames', names });

  it('adds a secret name and reopens the existing private and accepted shared setup intact', async () => {
    const f = setupFixture();
    await f.accept();
    const setupOverrides = {
      version: 1,
      environmentVariables: [{ name: 'EXISTING', kind: 'config', required: false }],
      workspace: { setup: [{ kind: 'command', command: 'echo setup' }] },
      scripts: { build: { source: { kind: 'command', command: 'echo build' } } },
      services: { web: { source: { kind: 'command', command: 'echo serve' } } },
      toolchain: { kind: 'toolchain', tool: 'mise' },
    } as const;
    await f.set({ kind: 'personal', setupOverrides: ProjectManifestV1Schema.parse(setupOverrides) });
    const before = await f.reopen();
    const newRequirement = { name: 'BUILD_KEY', kind: 'secret', required: false };
    expect(await f.set(addNames('BUILD_KEY', 'EXISTING', 'BUILD_KEY'))).toEqual({
      ok: true, revision: 2, addedNames: ['BUILD_KEY'], alreadyPresentNames: ['EXISTING'],
    });
    expect(await f.reopen()).toEqual({ ...before, setupOverrides: {
      ...setupOverrides, environmentVariables: [...setupOverrides.environmentVariables, newRequirement],
    } });
    const count = f.documents.size;
    expect(await f.set(addNames('EXISTING'))).toMatchObject({ ok: true, alreadyPresentNames: ['EXISTING'] });
    expect(f.documents.size).toBe(count);
  });

  it('creates a private setup when none was saved', async () => {
    const f = setupFixture();
    expect(await f.set(addNames('FIRST_KEY'))).toMatchObject({ ok: true, alreadyPresentNames: [] });
    expect(await f.reopen()).toMatchObject({
      setupOverrides: { version: 1, environmentVariables: [{ name: 'FIRST_KEY', kind: 'secret', required: false }] },
    });
  });

  it('copies the repository declaration intact into the private layer for other checkouts', async () => {
    const f = setupFixture();
    const inherited = { name: 'REPO_CONFIG', kind: 'config', required: true } as const;
    f.setRepository({ version: 1, environmentVariables: [inherited] });
    expect(await f.set(addNames(inherited.name))).toMatchObject({
      ok: true, addedNames: [inherited.name], alreadyPresentNames: [],
    });
    f.setRepository('absent');
    expect(await f.reopen()).toMatchObject({ setupOverrides: { environmentVariables: [inherited] } });
  });

  it('uses the accepted Shared declaration when adding to an explicitly cleared private list', async () => {
    const f = setupFixture();
    const inherited = { name: 'SHARED_CONFIG', kind: 'config', required: false } as const;
    const other = { name: 'REPO_CONFIG', kind: 'config', required: false } as const;
    f.documents.set('publication', { header: { kind: 'project_setup.v1' }, body: JSON.stringify({
      kind: 'project_setup.v1', manifest: { version: 1, environmentVariables: [inherited] },
    }) });
    f.setRepository({ version: 1, environmentVariables: [{ name: inherited.name, kind: 'secret', required: true }, other] });
    await f.accept();
    expect(await f.set({ kind: 'personal', setupOverrides: { version: 1, environmentVariables: [] } })).toMatchObject({
      ok: true, effectiveDefinition: { effectiveManifest: { environmentVariables: [] } },
    });
    expect(await f.set(addNames(inherited.name))).toMatchObject({
      ok: true, addedNames: [inherited.name], alreadyPresentNames: [],
    });
    expect(await f.reopen()).toMatchObject({ setupOverrides: { environmentVariables: [inherited] } });
  });

  it('preserves the saved setup when the repository inspection is refused', async () => {
    const f = setupFixture();
    await f.set({ kind: 'personal', setupOverrides: { version: 1, environmentVariables: [] } });
    const before = await f.reopen();
    const count = f.documents.size;
    f.setRepository('unreadable');
    expect(await f.set(addNames('BUILD_KEY'))).toMatchObject({ ok: false, errorCode: 'EACCES' });
    expect(await f.reopen()).toEqual(before);
    expect(f.documents.size).toBe(count);
  });

  it('returns the row conflict when setup changed since the requested revision', async () => {
    const f = setupFixture();
    const setupOverrides = { version: 1 } as const;
    await f.set({ kind: 'personal', setupOverrides });
    expect(await f.set(addNames('BUILD_KEY'), 'absent')).toEqual({
      ok: false, errorCode: 'project_setup_conflict', currentRevision: 0,
    });
    expect(await f.reopen()).toMatchObject({ setupOverrides });
  });

  it('refuses variable values, invalid names and an empty name list in the add intent', () => {
    const input = { ...root, intent: { kind: 'addVariableNames', names: ['BUILD_KEY'] } };
    expect(ProjectSetupSetInputV1Schema.safeParse(input).success).toBe(true);
    for (const intent of [
      { ...input.intent, value: 'sample' }, { ...input.intent, names: [{ name: 'BUILD_KEY', value: 'sample' }] },
      { ...input.intent, names: ['INVALID-NAME'] }, { ...input.intent, names: [] },
    ]) {
      expect(ProjectSetupSetInputV1Schema.safeParse({ ...input, intent }).success).toBe(false);
    }
  });

  it('saves nothing when a person accepts the shared setup they already accepted', async () => {
    const { accept, documents } = setupFixture();
    const first = await accept();
    expect(first, JSON.stringify(first)).toMatchObject({ ok: true, row: { setupContent: { artifactId: 'accepted-1' } } });
    expect(await accept()).toMatchObject({ ok: true, row: { setupContent: { artifactId: 'accepted-1' } } });
    expect(documents.size).toBe(2);
    expect(first).toMatchObject({ ok: true, effectiveDefinition: { effectiveManifest: { version: 1 } } });
  });
  it.each([['invalid', 'invalid_manifest'], ['unreadable', 'EACCES']] as const)(
    'saves and detaches private setup while the repository is %s', async (repository, code) => {
      const f = setupFixture();
      const setupOverrides = { version: 1 } as const;
      expect(await f.accept()).toMatchObject({ ok: true });
      f.setRepository(repository);
      const unavailable = { ok: true, effectiveDefinition: null, compositionUnavailable: { code } };
      expect(await f.set({ kind: 'personal', setupOverrides })).toMatchObject(unavailable);
      expect(await f.reopen()).toMatchObject({ setupOverrides, acceptedSharedSetup: { sourceId: 'selected-source' } });
      expect(await f.set({ kind: 'detach' }, 0)).toMatchObject({ ok: false, errorCode: 'project_setup_conflict' });
      expect(await f.set({ kind: 'detach' })).toMatchObject(unavailable);
      const detached = await f.reopen();
      expect(detached).toMatchObject({ setupOverrides });
      expect(detached).not.toHaveProperty('acceptedSharedSetup');
      expect(await f.set({ kind: 'personal', setupOverrides: null })).toMatchObject(unavailable);
      expect(await f.reopen()).not.toHaveProperty('setupOverrides');
      expect(await f.accept()).toMatchObject({ ok: false, errorCode: code });
    });
});
