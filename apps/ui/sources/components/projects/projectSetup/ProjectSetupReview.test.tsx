import { describe, expect, it, vi } from 'vitest';
import type { ProjectManifestV1 } from '@happier-dev/protocol/workspaces/projectSetup/projectManifestV1';

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});
vi.mock('@/text', async () => {
  const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
  return createTextModuleMock();
});
import { listProjectSetupEffect } from './ProjectSetupReview';
import { readProjectSetupReviewPresentation } from './projectSetupEffectPresentation';

describe('producer-backed Project Setup review model', () => {
  const command = (value: string) => ({ kind: 'command' as const, command: value });
  const manifest: ProjectManifestV1 = {
    version: 1,
    workspace: { setup: [command('pnpm install')], teardown: [command('docker compose down')] },
    services: {
      web: { source: command('pnpm dev'), runtime: { autostart: true } },
      docs: { source: command('pnpm docs') },
    },
  };
  const effect = {
    purpose: 'setup', commands: [command('pnpm install')],
    lifecycle: { setup: [command('pnpm install')], teardown: [command('docker compose down')] },
    autostart: [{ name: 'web', commands: [command('pnpm dev')] }],
  };

  it.each([
    ['the reviewed effect of one file', undefined, undefined],
    ['a review with layers', undefined, { layerOf: (path: readonly string[]) => path.join('.') }],
    ['an approval that reads no file', { version: 1 } as ProjectManifestV1, undefined],
  ] as const)('names setup, the services it starts and cleanup apart, each once: %s', (_case, file, options) => {
    expect(listProjectSetupEffect(file ?? manifest, effect, options)).toMatchObject([
      { key: 'step:0', label: 'projects.scripts.setup.step', value: 'pnpm install', ...(options ? { origin: 'workspace.setup' } : {}) },
      { key: 'service:web', label: 'projects.scripts.setup.service', value: 'web', note: 'pnpm dev', ...(options ? { origin: 'services.web' } : {}) },
      { key: 'teardown:0', label: 'projects.scripts.sharedUpdate.teardownStep', value: 'docker compose down', ...(options ? { origin: 'workspace.teardown' } : {}) },
    ].map(line => ({ ...line, label: expect.stringContaining(line.label) })));
  });

  it('names the same three from the file until the computer has answered with what it reviewed', () => {
    expect(listProjectSetupEffect(manifest).map(line => [line.key, line.value])).toEqual([
      ['step:0', 'pnpm install'], ['service:web', 'web'], ['teardown:0', 'docker compose down'],
    ]);
  });

  it('keeps one selected command a plain step', () => {
    expect(listProjectSetupEffect({ version: 1 }, { commands: [command('docker compose down')] }))
      .toMatchObject([{ key: 'step:0', value: 'docker compose down' }]);
  });

  it('uses producer binding labels and identities instead of declared variable names and carries exact SCM provenance', () => {
    const manifest: ProjectManifestV1 = { version: 1, environmentVariables: [{ name: 'DECLARED', kind: 'secret', required: true }] };
    const bindings = [
      { name: 'TOKEN', ref: 'saved-secret:deployment', revision: 7, source: 'personal', displayName: 'Deployment account' },
      { name: 'SHARED', ref: 'shared-resource:build', revision: 2, source: 'shared_resource', displayName: null },
    ];
    const provenance = { file: '.happier/project.json', kind: 'repository', headCommit: 'abc123', branch: 'feature', fileState: 'modified' };
    const reviewedEffect = { presentation: { bindings, provenance }, configEnvironment: { TOKEN: 'private-secret' } };
    const model = { effect: listProjectSetupEffect(manifest, reviewedEffect), presentation: readProjectSetupReviewPresentation(reviewedEffect) };
    expect(model.presentation).toEqual({ bindings, provenance });
    expect(model.effect.filter(line => line.binding)).toMatchObject([
      { key: 'binding:TOKEN', value: 'Deployment account', binding: bindings[0] },
      { key: 'binding:SHARED', value: 'SHARED', binding: bindings[1] },
    ]);
    expect(model.effect.some(line => line.key === 'values')).toBe(false);
    expect(JSON.stringify(model)).not.toContain('private-secret');
    expect(JSON.stringify(model)).not.toContain('DECLARED');
  });

  it('preserves declared variable names only when no valid producer presentation exists', () => {
    const manifest: ProjectManifestV1 = { version: 1, environmentVariables: [{ name: 'DECLARED', kind: 'secret', required: true }] };
    const model = { effect: listProjectSetupEffect(manifest), presentation: readProjectSetupReviewPresentation(undefined) };
    expect(model.presentation).toBeNull();
    expect(model.effect).toMatchObject([{ key: 'values', value: 'DECLARED' }]);
  });
});
