import { expect, it } from 'vitest';
import { createPluginHttpFixture } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as entry from '../../../../../../packages/plugins/deploy-vercel/src/index';
import { activateAccount } from '../../../../../../packages/plugins/deploy-vercel/src/account';
import { createVercelPluginTestkit } from '../../../../../../packages/plugins/deploy-vercel/src/platform/fixtures/connectedTeam';
import { patchHappierActionInputPath } from '@happier-dev/plugin-ui/presentation';
import type { PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { applyPlatformFieldPatch, buildPlatformTargetDraft, buildPlatformTargetLinkInput, readDeploymentPlatformTargets, readPlatformInspectOutcome }
  from './platformTargetLink';

it('gives plan facts in the reader\u2019s words', () => {
  const [platform] = readDeploymentPlatformTargets([{ manifest: entry.manifest as unknown as PluginPortableReleaseManifestV1 }],
    (_pluginId, value) => value !== null && typeof value === 'object' && 'fallback' in value ? `DE ${String(value.fallback)}` : String(value));
  expect(platform?.plans?.[0]).toMatchObject({ title: 'Hobby', facts: expect.arrayContaining([{ label: 'DE Seats', value: 'DE 1 developer' }]),
    included: expect.arrayContaining(['DE Automatic HTTPS']) });
});

it.each(['daemon-root', 'portable-account'] as const)('admits pre-Save sheet choices without a caller-normalized identity through %s', async target => {
  const project = { id: 'prj_Uyy9CT3gK5T1FkB9QCZZu5ZXoxUj',
    accountId: 'team_IfWoDydKwqFwMDLSXA80FDAW', name: 'happier-qa-deploy' };
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(project)) };
  } });
  const kit = await createVercelPluginTestkit({ manifest: entry.manifest,
    module: target === 'daemon-root' ? entry : { ...entry, activateAccount }, services: { http } }, project.accountId);
  try {
    // The UI consumes this same plugin declaration through its portable projection.
    const [platform] = readDeploymentPlatformTargets([{ manifest: entry.manifest as unknown as PluginPortableReleaseManifestV1 }]);
    if (!platform) throw new Error('Missing Vercel platform');
    if (!platform.create) throw new Error('Missing Vercel create');
    const github = { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/triage-qa-sandbox' } as const;
    const create = (repository: typeof github | null, values: Record<string, unknown> = {}) => buildPlatformTargetDraft({
      target: { ...platform, ...platform.create!, inspectLocalId: platform.create!.localId },
      ownerAccountId: 'owner', serverId: 'home', environment: {},
      account: { service: platform.create!.service, accountId: 'selected-pat' }, repository, values,
    });
    expect.soft(create(github)).toMatchObject({ sourceMethod: 'gitIntegration',
      providerEnvironment: { kind: 'native', selection: { kind: 'production' } } });
    expect.soft(create(github, { sourceMethod: 'upload' })).toMatchObject({ sourceMethod: 'upload' });
    expect.soft(create(null)).toMatchObject({ sourceMethod: 'upload' });
    const choices = [project.accountId, project.id];
    let values: Record<string, unknown> = {};
    platform.fields.slice(0, choices.length).forEach((field, index) => {
      values = applyPlatformFieldPatch(platform.fields, values,
        patchHappierActionInputPath(values, field.path, choices[index])).values;
    });
    const draft = buildPlatformTargetDraft({ target: platform, ownerAccountId: 'owner', serverId: 'home',
      environment: {},
      account: { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'selected-pat' },
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'happier-dev/triage-qa-sandbox' }, values });
    expect(draft.providerEnvironment).toEqual({ kind: 'native', selection: { kind: 'production' } });
    // The unsaved form supplies account, project and native environment; Inspect owns the comparison tuple.
    const result = await kit.invokeAction('targets-inspect-v1', draft as JsonValue);
    expect(result).toMatchObject({ providerIdentity: { providerAccountId: project.accountId,
      providerResourceId: project.id, providerEnvironment: 'production' }, repositoryAccess: { status: 'needsGitAccess' } });
    expect(readPlatformInspectOutcome({ ok: true, value: result })).toMatchObject({ kind: 'needsGitAccess' });
    const uploadDraft = { ...draft, sourceMethod: 'upload' };
    const uploadResult = await kit.invokeAction('targets-inspect-v1', uploadDraft as JsonValue);
    const inspected = readPlatformInspectOutcome({ ok: true, value: uploadResult });
    expect(inspected).toMatchObject({ kind: 'ready', provider: { sourceMethod: 'upload' } });
    if (inspected.kind !== 'ready') throw new Error('Expected the reviewed Upload target');
    expect(buildPlatformTargetLinkInput({ target: platform, environment: { id: 'environment', revision: 1 },
      provider: inspected.provider })).toMatchObject({ provider: { sourceMethod: 'upload' } });
    expect(requests.map(request => new URL(request.url).pathname)).toEqual([`/v9/projects/${project.id}`, `/v9/projects/${project.id}`]);
  } finally { await kit.dispose(); }
});

