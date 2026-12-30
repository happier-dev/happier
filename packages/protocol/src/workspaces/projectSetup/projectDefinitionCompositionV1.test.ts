import { describe, expect, it } from 'vitest';
import { ProjectEffectiveDefinitionV1Schema, projectSharedSetupChangeRowsV1, resolveProjectDefinitionV1 } from './projectDefinitionCompositionV1.js';
import { ProjectManifestV1Schema, type ProjectManifestV1 } from './projectManifestV1.js';

const command = (command: string) => ({ kind: 'command' as const, command });
const sharedBasis = { sourceId: 'source', contentRevision: { headerVersion: 1, bodyVersion: 2 }, digest: 'a'.repeat(64) };

describe('effective Project definition', () => {
  it('uses ordered complete-entry replacement, preserves inherited fields and records overridden origins', () => {
    const repositoryManifest: ProjectManifestV1 = { version: 1, toolchain: { kind: 'host' },
      workspace: { setup: [command('repo')], teardown: [command('cleanup')], setupInputs: ['repo.sh'] },
      environmentVariables: [{ name: 'TOKEN', kind: 'secret', required: true }, { name: 'REGION', kind: 'config', required: false }],
      scripts: { build: { source: command('repo build'), execution: 'portable' }, test: { source: command('test') } },
      services: { web: { source: command('repo web'), port: 3000 }, worker: { source: command('worker') } } };
    const shared: ProjectManifestV1 = { version: 1, workspace: { setup: [command('shared')], setupInputs: [] },
      scripts: { build: { source: command('shared build') } },
      services: { web: { source: command('shared web') } },
      environmentVariables: [{ name: 'TOKEN', kind: 'config', required: false }] };
    const result = resolveProjectDefinitionV1({ repositoryManifest,
      acceptedSharedSetup: { ...sharedBasis, manifest: shared },
      setupOverrides: { version: 1, workspace: { setup: [] }, scripts: { personal: { source: command('personal') } } } });
    expect(result.effectiveManifest).toEqual({ version: 1, toolchain: { kind: 'host' },
      workspace: { setup: [], teardown: [command('cleanup')], setupInputs: [] },
      environmentVariables: [{ name: 'TOKEN', kind: 'config', required: false }, { name: 'REGION', kind: 'config', required: false }],
      scripts: { build: { source: command('shared build') }, test: { source: command('test') }, personal: { source: command('personal') } },
      services: { web: { source: command('shared web') }, worker: { source: command('worker') } } });
    expect(result.sharedBasis).toEqual(sharedBasis);
    expect(result.origins).toContainEqual({ path: ['workspace', 'setup'], layer: 'repository', overridden: true });
    expect(result.origins).toContainEqual({ path: ['workspace', 'setup'], layer: 'personal', overridden: false });
  });

  it('supports a shared-only Project and explicitly clears keyed collections', () => {
    const acceptedSharedSetup = { ...sharedBasis, manifest: { version: 1 as const,
      scripts: { run: { source: command('shared run') } }, environmentVariables: [{ name: 'TOKEN', kind: 'secret' as const, required: true }] } };
    expect(resolveProjectDefinitionV1({ repositoryManifest: null, acceptedSharedSetup }).effectiveManifest)
      .toEqual(acceptedSharedSetup.manifest);
    expect(resolveProjectDefinitionV1({ repositoryManifest: null, acceptedSharedSetup,
      setupOverrides: { version: 1, scripts: {}, environmentVariables: [] } }).effectiveManifest)
      .toEqual({ version: 1, scripts: {}, environmentVariables: [] });
    expect(resolveProjectDefinitionV1({ repositoryManifest: null }).effectiveManifest).toBeNull();
  });

  it('refuses colliding effective service slots after all authored layers have composed', () => {
    const repositoryManifest = ProjectManifestV1Schema.parse({ version: 1, worktreePorts: { enabled: true, slots: 2 },
      services: { web: { source: command('web'), runtime: { primary: true } } } });
    const acceptedSharedSetup = { ...sharedBasis, manifest: ProjectManifestV1Schema.parse({ version: 1,
      services: { api: { source: command('api'), runtime: { portSlot: 0 } } } }) };
    const setupOverrides = ProjectManifestV1Schema.parse({ version: 1,
      services: { web: { source: command('web'), runtime: { portSlot: 1 } } } });
    const repaired = resolveProjectDefinitionV1({ repositoryManifest, acceptedSharedSetup, setupOverrides });
    expect(repaired.effectiveManifest?.services).toEqual({
      web: setupOverrides.services!.web, api: acceptedSharedSetup.manifest.services!.api,
    });
    expect(() => resolveProjectDefinitionV1({ repositoryManifest, acceptedSharedSetup }))
      .toThrow(expect.objectContaining({ code: 'invalid_manifest' }));
  });
  it('keeps the current definition and pending identity when only the prospective composition conflicts', () => {
    const repositoryManifest = ProjectManifestV1Schema.parse({ version: 1, worktreePorts: { enabled: true, slots: 2 },
      scripts: { test: { source: command('test') } },
      services: { web: { source: command('web'), runtime: { primary: true } } } });
    const manifest = ProjectManifestV1Schema.parse({ version: 1,
      services: { api: { source: command('api'), runtime: { portSlot: 0 } } } });
    const source = { id: 'source', name: 'Acme dev setup' };
    const acceptedSharedSetup = { ...sharedBasis, manifest: { version: 1 as const, scripts: { run: { source: command('run') } } } };
    expect(resolveProjectDefinitionV1({ repositoryManifest, acceptedSharedSetup,
      pendingSharedSetup: { source, setup: sharedBasis, manifest } })).toEqual({
      ...resolveProjectDefinitionV1({ repositoryManifest, acceptedSharedSetup }),
      pendingSharedSetup: { source, setup: sharedBasis, summary: [] },
    });
  });
  it('projects an unaccepted Source setup without exposing its authored values', () => {
    const result = resolveProjectDefinitionV1({ repositoryManifest: null,
      pendingSharedSetup: {
        source: { id: 'source', name: 'Acme dev setup' },
        setup: { ...sharedBasis },
        manifest: { version: 1, toolchain: { kind: 'toolchain', tool: 'mise', configPath: '.mise.toml' },
          environmentVariables: [{ name: 'PRIVATE_TOKEN', kind: 'secret', required: true }],
          scripts: { lint: { source: command('secret-value must not escape') } },
          services: { web: { source: command('web') } },
          workspace: { setup: [command('bootstrap')], teardown: [command('cleanup')], setupInputs: ['setup.sh'] },
        },
      },
    });
    expect(result.pendingSharedSetup).toEqual({
      source: { id: 'source', name: 'Acme dev setup' },
      setup: sharedBasis,
      summary: [
        { kind: 'toolchain', count: 1 },
        { kind: 'environmentVariables', count: 1 },
        { kind: 'workspaceSetup', count: 1 },
        { kind: 'workspaceTeardown', count: 1 },
        { kind: 'workspaceInputs', count: 1 },
        { kind: 'scripts', count: 1 },
        { kind: 'services', count: 1 },
      ],
    });
    expect(JSON.stringify(result.pendingSharedSetup)).not.toContain('secret-value');
    expect(JSON.stringify(result.pendingSharedSetup)).not.toContain('PRIVATE_TOKEN');
  });

});
  it('reviews workspace memory changes only when they change the effective demand', () => {
    const before = { bytes: 1024, basis: { kind: 'declared' as const } };
    const after = { bytes: 2048, basis: { kind: 'declared' as const } };
    const repositoryManifest: ProjectManifestV1 = { version: 1, workspace: { memoryDemand: before } };
    const manifest: ProjectManifestV1 = { version: 1, workspace: { memoryDemand: after } };
    const pendingSharedSetup = { source: { id: 'source', name: 'Acme dev setup' }, setup: sharedBasis, manifest };
    const pending = resolveProjectDefinitionV1({ repositoryManifest, pendingSharedSetup });
    const accepted = resolveProjectDefinitionV1({ repositoryManifest, acceptedSharedSetup: { ...sharedBasis, manifest } });
    expect(projectSharedSetupChangeRowsV1(pending, accepted)).toMatchObject([
      { entry: 'memory', op: 'changed', before: before.bytes, after: after.bytes, origin: {
        before: { layer: 'repository' }, after: { layer: 'shared' },
      } },
    ]);
    expect(ProjectEffectiveDefinitionV1Schema.parse(pending).pendingSharedSetup?.summary)
      .toEqual([{ kind: 'workspaceMemory', count: 1 }]);
    const setupOverrides: ProjectManifestV1 = { version: 1, workspace: { memoryDemand: before } };
    const overridden = resolveProjectDefinitionV1({ repositoryManifest, setupOverrides, pendingSharedSetup });
    const acceptedWithOverride = resolveProjectDefinitionV1({ repositoryManifest, setupOverrides,
      acceptedSharedSetup: { ...sharedBasis, manifest } });
    expect(projectSharedSetupChangeRowsV1(overridden, acceptedWithOverride)).toEqual([]);
    expect(overridden.pendingSharedSetup?.summary).toEqual([]);
  });
  it.each(['declared demand', 'another measurement'] as const)('omits equal memory bytes compared with %s', (priorBasis) => {
    const bytes = 4 * 1024 ** 3;
    const operation = { serverId: 'home', machineId: 'machine', operationId: 'second' };
    const repositoryManifest: ProjectManifestV1 = { version: 1, workspace: { memoryDemand: {
      bytes, basis: priorBasis === 'declared demand' ? { kind: 'declared' }
        : { kind: 'measured', operation: { ...operation, operationId: 'first' } },
    } } };
    const manifest: ProjectManifestV1 = { version: 1, workspace: { memoryDemand: {
      bytes, basis: { kind: 'measured', operation },
    } } };
    const pendingSharedSetup = { source: { id: 'source', name: 'Acme dev setup' }, setup: sharedBasis, manifest };
    const pending = resolveProjectDefinitionV1({ repositoryManifest, pendingSharedSetup });
    const accepted = resolveProjectDefinitionV1({ repositoryManifest, acceptedSharedSetup: { ...sharedBasis, manifest } });
    expect(projectSharedSetupChangeRowsV1(pending, accepted)).toEqual([]);
    expect(pending.pendingSharedSetup?.summary).toEqual([]);
  });
  it('counts what an unaccepted Source setup changes in the composed definition, as its review lists it', () => {
    // The repository already declares the variable and step the Source shares, and a personal change keeps the script.
    const repositoryManifest: ProjectManifestV1 = { version: 1, workspace: { setup: [command('pnpm install')] },
      environmentVariables: [{ name: 'DATABASE_URL', kind: 'config', required: true }] };
    const setupOverrides: ProjectManifestV1 = { version: 1, scripts: { lint: { source: command('mine') } } };
    const pending = (manifest: ProjectManifestV1) => resolveProjectDefinitionV1({ repositoryManifest, setupOverrides,
      pendingSharedSetup: { source: { id: 'source', name: 'Acme dev setup' }, setup: { ...sharedBasis }, manifest } });
    const same = pending({ version: 1, workspace: { setup: [command('pnpm install')] },
      environmentVariables: [{ name: 'DATABASE_URL', kind: 'config', required: true }],
      scripts: { lint: { source: command('shared lint') } } });
    expect(same.pendingSharedSetup?.summary).toEqual([]);
    const adds = pending({ version: 1, workspace: { setup: [command('pnpm install'), command('pnpm build')] },
      environmentVariables: [{ name: 'DATABASE_URL', kind: 'config', required: true }, { name: 'REGION', kind: 'config', required: false }] });
    expect(adds.pendingSharedSetup?.summary).toEqual([
      { kind: 'environmentVariables', count: 1 }, { kind: 'workspaceSetup', count: 1 },
    ]);
  });
