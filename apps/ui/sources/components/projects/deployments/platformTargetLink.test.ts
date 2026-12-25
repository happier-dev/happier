import { readIndexedBundledDeclarationManifest } from '../../../../../cli/src/plugins/projection/registry/builtIn/declarationAssetFormat.mjs';
import { describe, expect, it } from 'vitest';
import { resolve } from 'node:path';
import { PluginPortableReleaseManifestV1Schema, type PluginPortableReleaseManifestV1 } from '@happier-dev/protocol/plugins/availability';
import { resolveEffectiveActionInputFields, type EffectiveActionInputField } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { listDeploymentTargetsFromManifestsV1, projectDeploymentSuggestionTargetsV1 } from '@happier-dev/deployments';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { DeploySuggestionCatalogV1Schema } from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import { holdsConnectedAccountForService } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import {
  buildPlatformTargetDraft,
  buildPlatformTargetLinkInput,
  readDeploymentPlatformTargets,
  readPlatformInspectOutcome,
  disclosePlatformFields,
  applyPlatformFieldPatch,
  drawPlatformFields,
  readWaitingPlatformFields,
  readPreparedPlatformHostedCredential,
} from './platformTargetLink';
import { DeploymentHostedTargetLinkInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';

const service = {
  pluginId: 'happier.machine.vercel',
  localId: 'vercel-account',
};
const manifest = {
  id: 'happier.deploy.vercel',
  version: '1.0.0',
  hostAccess: {
    required: [
      {
        id: 'deploy.manage',
        capability: 'connectedAccounts',
        reason: 'Use it.',
        scope: {
          serviceRefs: [service],
          operations: ['use'],
          materializationKinds: ['httpHeaders'],
        },
      },
    ],
    optional: [],
  },
  contributes: {
    actions: [
      {
        id: 'targets-inspect-v1',
        title: 'Inspect',
        hostAccess: ['deploy.manage'],
        connectedAccountPurposeBindings: [
          { path: 'credentialRef', purpose: 'deploy.manage' },
        ],
        inputHints: {
          fields: [
            {
              path: 'providerIdentity.providerAccountId',
              title: 'Vercel account or Team',
              widget: 'select',
              required: true,
              optionsSourceId: 'provider-accounts',
            },
          ],
        },
      },
    ],
    deploymentTargets: [
      {
        id: 'runtime',
        role: 'runtime',
        title: 'Vercel',
        targetKind: 'vercel',
        accepts: ['static'],
        needs: ['repository'],
        icon: 'server-outline',
        targetSchema: { type: 'object', properties: {}, additionalProperties: false },
        linkSchema: { type: 'object', properties: {}, additionalProperties: false },
        nativeSelectorSchema: { type: 'object', properties: { kind: { type: 'string', const: 'production' } },
          required: ['kind'], additionalProperties: false },
        actions: {
          inspect: 'targets-inspect-v1',
          link: 'project-link',
          deploy: 'deploy',
          observe: 'observe',
        },
      },
      {
        id: 'data',
        role: 'data',
        title: 'Not a runtime',
        targetKind: 'vercel-data',
        icon: 'server-outline',
        targetSchema: { type: 'object', properties: {}, additionalProperties: false },
        linkSchema: { type: 'object', properties: {}, additionalProperties: false },
        nativeSelectorSchema: { type: 'object', properties: { kind: { type: 'string', const: 'production' } },
          required: ['kind'], additionalProperties: false },
      },
    ],
  },
} as unknown as PluginPortableReleaseManifestV1;
const repository = {
  kind: 'github' as const,
  deployment: 'https://github.com',
  repository: 'acme/site',
};

describe('platform target link model', () => {
  it('offers the same runtime target identities as the registered suggestions catalog Action', async () => {
    const declarations = [{ manifest }];
    const read = await createActionExecutor({
      // Registry, Account and Machine inventory reads terminate at their transport ports.
      registryActionExecute: async () => ({ pages: [] }),
      machinesList: async () => ({ items: [] }),
      connectedServiceAction: async () => ({ accounts: [], pools: [], healthBasis: 'credentials', source: { completeness: 'complete', observedAtMs: 1 } }),
      deploymentSuggestionTargets: async () => projectDeploymentSuggestionTargetsV1(listDeploymentTargetsFromManifestsV1(declarations)),
    }).execute('deployments.suggestions.catalog', {}, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' });
    expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
    if (!read.ok) throw new Error(read.errorCode);
    const catalog = DeploySuggestionCatalogV1Schema.parse(read.result);
    expect(catalog.targets.filter(target => target.targetClass === 'platform').map(target => ({
      id: target.id, title: target.title, accepts: target.accepts, needs: target.needs,
    }))).toEqual(readDeploymentPlatformTargets(declarations).map(target => ({
      id: target.key, title: target.title, accepts: target.accepts, needs: target.needs,
    })));
  });
  it('marks a platform the Account has no account for as needing a connection, never as unavailable (PLAN connection state)', async () => {
    const declarations = [{ manifest }];
    const connected = (health: 'healthy' | 'error') => ({ account: { ref: { service, accountId: 'owner' }, status: 'connected',
      authenticationModeId: 'manual', revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuv',
      configurationReady: true, configurationRevision: null, scopes: [] }, health });
    const availability = async (accounts: unknown) => {
      const read = await createActionExecutor({
        registryActionExecute: async () => ({ pages: [] }),
        machinesList: async () => ({ items: [] }),
        connectedServiceAction: async () => {
          if (accounts === 'refused') throw Object.assign(new Error('offline'), { code: 'server_unreachable' });
          return { accounts, pools: [], healthBasis: 'credentials', source: { completeness: 'complete', observedAtMs: 1 } };
        },
        deploymentSuggestionTargets: async () => projectDeploymentSuggestionTargetsV1(listDeploymentTargetsFromManifestsV1(declarations), declarations),
      }).execute('deployments.suggestions.catalog', {}, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home' });
      if (!read.ok) throw new Error(read.errorCode);
      return Object.fromEntries(DeploySuggestionCatalogV1Schema.parse(read.result).targets.map(target => [target.id, target.availability]));
    };
    expect(await availability([])).toEqual({ 'own-server': 'available', 'happier.deploy.vercel/runtime': 'needs_connection' });
    // A broken account needs a reconnect, not a second connection: the catalog and Where's Connect decide it by the
    // same rule (REVIEW-DELTA6 F1).
    expect(holdsConnectedAccountForService([connected('error').account], service)).toBe(true);
    expect(await availability([connected('error')])).toEqual({ 'own-server': 'available', 'happier.deploy.vercel/runtime': 'available' });
    expect(await availability([connected('healthy')])).toEqual({ 'own-server': 'available', 'happier.deploy.vercel/runtime': 'available' });
    // An Account read that failed says nothing about the connection.
    expect(await availability('refused')).toEqual({ 'own-server': 'available', 'happier.deploy.vercel/runtime': 'unknown' });
  });
  it('offers teardown only when the runtime target declares it', () => {
    const runtime = manifest.contributes.deploymentTargets![0]!;
    if (runtime.role !== 'runtime') throw new Error('Expected the runtime target descriptor');
    const withTeardown = { ...manifest, contributes: { ...manifest.contributes,
      deploymentTargets: [{ ...runtime, actions: { ...runtime.actions, teardown: 'teardown' } }],
    } } as PluginPortableReleaseManifestV1;
    expect(readDeploymentPlatformTargets([{ manifest: withTeardown }])[0]).toHaveProperty('teardown', true);
    expect(readDeploymentPlatformTargets([{ manifest }])[0]).not.toHaveProperty('teardown');
  });
  it("names the form's questions in the App's language, never by their path or as an unread label", () => {
    const [inspect, ...rest] = manifest.contributes.actions!;
    const label = (key: string, fallback: string) => ({ key, fallback });
    const localized = { ...manifest, contributes: { ...manifest.contributes, actions: [{ ...inspect!, inputHints: { fields: [
      { path: 'providerIdentity.providerAccountId', title: label('text.account', 'Vercel account or Team'), widget: 'select',
        options: [{ value: 'one', label: label('text.one', 'One') }] },
    ] } }, ...rest] } } as unknown as PluginPortableReleaseManifestV1;
    const french: Record<string, string> = { 'text.account': 'Compte ou équipe Vercel', 'text.one': 'Un' };
    const target = readDeploymentPlatformTargets([{ manifest: localized }], (pluginId, value) =>
      pluginId === manifest.id && typeof value === 'object' && value && 'key' in value ? french[String(value.key)]! : String(value))[0]!;
    expect(target.fields[0]).toMatchObject({ title: 'Compte ou équipe Vercel', options: [{ value: 'one', label: 'Un' }] });
    // Where only a platform's name is read, the author's own words stand in.
    expect(readDeploymentPlatformTargets([{ manifest: localized }])[0]!.fields[0]).toMatchObject({ title: 'Vercel account or Team' });
  });
  it('offers runtime logs only when the runtime target declares that canonical role', () => {
    const runtime = manifest.contributes.deploymentTargets![0]!;
    if (runtime.role !== 'runtime') throw new Error('Expected the runtime target descriptor');
    const withLogs = { ...manifest, contributes: { ...manifest.contributes,
      deploymentTargets: [{ ...runtime, actions: { ...runtime.actions, logs: { runtime: 'runtime-logs-read' } } }],
    } } as PluginPortableReleaseManifestV1;
    expect(readDeploymentPlatformTargets([{ manifest: withLogs }])[0]).toHaveProperty('runtimeLogs', true);
    expect(readDeploymentPlatformTargets([{ manifest }])[0]).not.toHaveProperty('runtimeLogs');
  });
  it('offers creation fields and credential purpose only from an implemented create Action', () => {
    const runtime = manifest.contributes.deploymentTargets![0]!;
    if (runtime.role !== 'runtime') throw new Error('Expected the runtime target descriptor');
    const create = { ...manifest.contributes.actions![0]!, id: 'create-project',
      hostAccess: ['create.manage'], connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'create.manage' }],
      inputHints: { fields: [{ path: 'resourceName', title: 'Project name', widget: 'text' as const, required: true }] } };
    const withCreation = { ...manifest,
      hostAccess: { ...manifest.hostAccess, required: [...manifest.hostAccess!.required,
        { ...manifest.hostAccess!.required[0]!, id: 'create.manage' }] },
      contributes: { ...manifest.contributes, actions: [...manifest.contributes.actions!, create],
        deploymentTargets: [{ ...runtime, actions: { ...runtime.actions, create: 'create-project' } }] },
    } as PluginPortableReleaseManifestV1;
    expect(readDeploymentPlatformTargets([{ manifest: withCreation }])[0]).toMatchObject({ create: {
      localId: 'create-project', actionId: 'happier.deploy.vercel/actions/create-project', purpose: 'create.manage', service,
      fields: [{ path: 'resourceName', required: true }],
    } });
    expect(readDeploymentPlatformTargets([{ manifest }])[0]).not.toHaveProperty('create');
    const missingAction = { ...withCreation, contributes: { ...withCreation.contributes, actions: manifest.contributes.actions } };
    expect(readDeploymentPlatformTargets([{ manifest: missingAction }])[0]).not.toHaveProperty('create');
  });
  it('derives each runtime platform target from its descriptor, inspect Action and credential purpose', () => {
    const [target, ...rest] = readDeploymentPlatformTargets([{ manifest }]);
    expect(rest).toEqual([]);
    expect(target).toMatchObject({
      pluginId: 'happier.deploy.vercel',
      targetId: 'runtime',
      title: 'Vercel',
      targetKind: 'vercel',
      inspectActionId: 'happier.deploy.vercel/actions/targets-inspect-v1',
      purpose: 'deploy.manage',
      service,
    });
    expect(target?.fields.map((field) => field.path)).toEqual([
      'providerIdentity.providerAccountId',
    ]);
  });

  it('carries the recorded credential and current Environment revision in the partial draft', () => {
    const [target] = readDeploymentPlatformTargets([{ manifest }]);
    const account = { service, accountId: 'e200efeb' };
    const draft = buildPlatformTargetDraft({
      target: target!,
      ownerAccountId: 'owner',
      serverId: 'home',
      environment: { id: 'env-1', revision: 4 },
      account,
      repository,
      values: { providerIdentity: { providerAccountId: 'team-1' } },
    });
    expect(draft).toEqual({
      v: 1,
      serverId: 'home',
      environmentId: 'env-1',
      expectedRevision: 4,
      credentialRef: account,
      credentialPrincipal: {
        kind: 'account',
        accountId: 'owner',
        purpose: {
          consumer: {
            pluginId: 'happier.deploy.vercel',
            localId: 'targets-inspect-v1',
          },
          purpose: 'deploy.manage',
        },
        target: { kind: 'account', account },
      },
      repository,
      providerIdentity: { providerAccountId: 'team-1' },
    });
  });

  it('links the exact inspected provider content to the descriptor target', () => {
    const [target] = readDeploymentPlatformTargets([{ manifest }]);
    const provider = {
      credentialPrincipal: {
        kind: 'account' as const,
        accountId: 'owner',
        purpose: {
          consumer: {
            pluginId: 'happier.deploy.vercel',
            localId: 'targets-inspect-v1',
          },
          purpose: 'deploy.manage',
        },
        target: {
          kind: 'account' as const,
          account: { service, accountId: 'e200efeb' },
        },
      },
      providerIdentity: {
        providerAccountId: 'team-1',
        providerResourceId: 'prj-1',
        providerEnvironment: 'production',
      },
      providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } },
      repositoryAccess: { status: 'ready' as const, repository },
      preparedNative: { projectName: 'site' },
    };
    expect(buildPlatformTargetLinkInput({ target: target!, environment: { id: 'env-1', revision: 4 }, provider, role: 'data' }))
      .toMatchObject({ role: 'data', provider });
    expect(
      buildPlatformTargetLinkInput({
        target: target!,
        environment: { id: 'env-1', revision: 4 },
        provider,
      }),
    ).toEqual({
      environmentId: 'env-1',
      expectedRevision: 4,
      targetId: 'runtime',
      role: 'runtime',
      targetKind: 'vercel',
      machines: [],
      source: {
        kind: 'plugin',
        contribution: { pluginId: 'happier.deploy.vercel', localId: 'runtime' },
      },
      provider,
    });
  });

  it('reads ready, needs-Git-access and refused Inspect outcomes from the typed result', () => {
    const base = {
      credentialPrincipal: {
        kind: 'account',
        accountId: 'owner',
        purpose: {
          consumer: { pluginId: 'happier.deploy.vercel', localId: 'targets-inspect-v1' },
          purpose: 'deploy.manage',
        },
        target: { kind: 'account', account: { service, accountId: 'e200efeb' } },
      },
      providerIdentity: {
        providerAccountId: 'team-1',
        providerResourceId: 'prj-1',
        providerEnvironment: 'production',
      },
      providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
      preparedNative: { projectName: 'site' },
    };
    expect(
      readPlatformInspectOutcome({
        ok: true,
        value: { ...base, repositoryAccess: { status: 'ready', repository } },
      }).kind,
    ).toBe('ready');
    expect(
      readPlatformInspectOutcome({
        ok: true,
        value: {
          ...base,
          repositoryAccess: {
            status: 'needsGitAccess',
            repository,
            grantUrl: 'https://github.com/apps/vercel/installations/new',
          },
        },
      }),
    ).toMatchObject({
      kind: 'needsGitAccess',
      grantUrl: 'https://github.com/apps/vercel/installations/new',
    });
    expect(
      readPlatformInspectOutcome({
        ok: false,
        code: 'deployment_access_denied',
      }),
    ).toEqual({ kind: 'refused', reason: 'permission', code: 'deployment_access_denied' });
    // Every other refusal keeps its code and reads as one the person fixes by their choices, then checks again.
    expect(
      readPlatformInspectOutcome({ ok: false, code: 'server_scope_mismatch' }),
    ).toEqual({ kind: 'refused', reason: 'other', code: 'server_scope_mismatch' });
    expect(
      readPlatformInspectOutcome({
        ok: true,
        value: { providerIdentity: 'not content' },
      }),
    ).toEqual({ kind: 'refused', reason: 'other', code: 'provider_response_invalid' });
  });
});

describe('deployment platforms from bundled declarations', () => {
  const bundled = (name: string) => ({
    manifest: PluginPortableReleaseManifestV1Schema.parse(readIndexedBundledDeclarationManifest(resolve('../../apps/cli/assets/bundled-plugin-manifests', `${name}.json`))),
  });
  // Parsed per case: a manifest that stops parsing fails these cases, not the whole file.
  const readTargets = () => readDeploymentPlatformTargets([bundled('deploy-vercel'), bundled('deploy-cloudflare')]);

  it('offers each runtime contribution with its own identity', () => {
    const targets = readTargets();
    expect(targets.map((target) => target.key)).toEqual([
      'happier.deploy.vercel/runtime',
      'happier.deploy.cloudflare/workers',
      'happier.deploy.cloudflare/pages',
    ]);
    expect(targets.every((target) => target.title.length > 0)).toBe(true);
  });

  it('reads each bundled runtime target’s existing picker and replacement name field', () => {
    const targets = readDeploymentPlatformTargets([
      bundled('deploy-vercel'), bundled('deploy-cloudflare'), bundled('deploy-railway'),
    ]);
    expect(targets.map(target => [
      target.key,
      target.create?.resourceField?.label,
      target.fields.find(field => field.path === target.create?.resourceField?.existingPath)?.path,
      target.create?.fields.find(field => field.path === target.create?.resourceField?.namePath)?.path,
    ])).toEqual([
      ['happier.deploy.vercel/runtime', 'Project', 'projectId', 'resourceName'],
      ['happier.deploy.cloudflare/workers', 'Worker', 'providerEnvironment', 'resourceName'],
      ['happier.deploy.cloudflare/pages', 'Project', 'preparedNative.projectName', 'resourceName'],
      ['happier.deploy.railway/runtime', 'Service', 'providerEnvironment', 'resourceName'],
    ]);
  });

  it('projects the installed Vercel, Workers and Pages rollout Actions', async () => {
    const { manifest: vercelManifest } = await import('../../../../../../packages/plugins/deploy-vercel/src/manifest');
    const { manifest: cloudflareManifest } = await import('../../../../../../packages/plugins/deploy-cloudflare/src/manifest');
    const [vercel, workers, pages] = readDeploymentPlatformTargets([vercelManifest, cloudflareManifest]
      .map(value => ({ manifest: PluginPortableReleaseManifestV1Schema.parse(value) })));
    expect(vercel).toMatchObject({ promote: { consequence: expect.stringMatching(/production traffic.*Vercel/) }, rollback: true });
    expect(workers).toMatchObject({ promote: { consequence: expect.stringMatching(/all traffic.*Cloudflare Worker/) }, rollback: true });
    expect(pages).toMatchObject({ rollback: true });
    expect(pages).not.toHaveProperty('promote');
  });

  it('keeps an empty Account read visible with its reason for every bundled platform after Retry', () => {
    for (const target of readTargets()) {
      const fields = disclosePlatformFields(resolveEffectiveActionInputFields({ inputHints: { fields: [...target.fields] } }, {}), {});
      expect(fields.map(field => field.path), target.key).toEqual([target.fields[0]?.path]);
      expect(fields[0]?.required, target.key).toBe(true);
      expect(drawPlatformFields(fields, {}, () => ({ status: 'ready', options: [] }), () => false), target.key)
        .toMatchObject({ failure: { code: 'provider_options_empty' }, canCheck: false });
    }
  });

  it('keeps Cloudflare product as provider input for the independently selected target', () => {
    const pages = readTargets().find(target => target.key === 'happier.deploy.cloudflare/pages')!;
    const account = { service: pages.service, accountId: 'cloudflare-account' };
    const draft = buildPlatformTargetDraft({ target: pages, account, ownerAccountId: 'owner', serverId: 'home',
      environment: { id: 'environment', revision: 1 }, repository: null, values: { product: 'workers' } });
    expect(draft.product).toBe('workers');
    expect(buildPlatformTargetLinkInput({ target: pages, environment: { id: 'environment', revision: 1 },
      provider: { credentialPrincipal: { kind: 'account', accountId: 'owner',
        purpose: { consumer: { pluginId: pages.pluginId, localId: pages.inspectLocalId }, purpose: pages.purpose },
        target: { kind: 'account', account } },
        providerIdentity: { providerAccountId: 'account', providerResourceId: 'site', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native', selection: { kind: 'production' } } } })).toMatchObject({
      targetId: 'pages', targetKind: 'cloudflare-pages', source: { contribution: { localId: 'pages' } },
    });
  });

  it('links every bundled platform checked on the Home as disclosed plain provider content, never a Machine artifact', () => {
    const hostedCredential = { resourceId: 'deploy-token', resourceRevision: 2 };
    const targets = readDeploymentPlatformTargets([bundled('deploy-vercel'), bundled('deploy-railway'), bundled('deploy-cloudflare')]);
    expect(targets.map(target => target.pluginId)).toEqual(expect.arrayContaining(
      ['happier.deploy.vercel', 'happier.deploy.railway', 'happier.deploy.cloudflare']));
    for (const target of targets) {
      const draft = buildPlatformTargetDraft({ target, hostedCredential, ownerAccountId: 'owner', serverId: 'home',
        environment: {}, repository: null, values: {} });
      expect(draft.credentialRef, target.key).toBeUndefined();
      expect(draft.credentialPrincipal, target.key).toMatchObject({ kind: 'account', accountId: 'owner',
        target: { kind: 'hosted', hostedCredential } });
      const provider = { credentialPrincipal: draft.credentialPrincipal,
        providerIdentity: { providerAccountId: 'account', providerResourceId: 'resource', providerEnvironment: 'production' },
        providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } } };
      const prepared = { kind: 'existing' as const, provider, reviewNotice: null };
      expect(readPreparedPlatformHostedCredential(prepared), target.key).toEqual(hostedCredential);
      const link = buildPlatformTargetLinkInput({ target, environment: { id: 'env', revision: 1 }, provider, title: 'Web' });
      expect(link, target.key).toEqual({ environmentId: 'env', expectedRevision: 1, title: 'Web', targetId: target.targetId,
        role: 'runtime', targetKind: target.targetKind, machines: [],
        source: { kind: 'plugin', contribution: { pluginId: target.pluginId, localId: target.targetId } },
        hostedProvider: { t: 'plain', v: provider } });
      expect(DeploymentHostedTargetLinkInputV1Schema.safeParse({ ...link, serverId: 'home', requestKey: 'link' }).success, target.key).toBe(true);
      // The Home keeps a hosted runtime only; a data resource goes to its Machine's host.
      expect(buildPlatformTargetLinkInput({ target, environment: { id: 'env', revision: 1 }, provider, role: 'data' }), target.key)
        .toEqual({ ...link, title: undefined, role: 'data', hostedProvider: undefined, provider });
    }
    const machineProvider = { credentialPrincipal: { kind: 'account' as const, accountId: 'owner',
      purpose: { consumer: { pluginId: 'p', localId: 'l' }, purpose: 'deploy' },
      target: { kind: 'account' as const, account: { service, accountId: 'acct' } } },
      providerIdentity: { providerAccountId: 'a', providerResourceId: 'r', providerEnvironment: 'production' },
      providerEnvironment: { kind: 'native' as const, selection: { kind: 'production' } } };
    expect(readPreparedPlatformHostedCredential({ kind: 'existing', provider: machineProvider, reviewNotice: null })).toBeNull();
    expect(buildPlatformTargetLinkInput({ target: targets[0]!, environment: { id: 'env', revision: 1 }, provider: machineProvider }))
      .toMatchObject({ provider: machineProvider, machines: [] });
  });
});

describe('platform choice disclosure', () => {
  const field = (path: string, required = true): EffectiveActionInputField => ({ path, required, visible: true, disabled: false, widget: 'select', title: path });
  const fields = [field('account'), field('note', false), field('project'), field('environment')];

  it('says why a required choice is empty after Retry, while keeping paging and optional empty choices usable', () => {
    const account = [field('account')];
    const draw = (status: 'loading' | 'ready' | 'failed', options: readonly unknown[], paged = false) =>
      drawPlatformFields(account, {}, () => ({ status, options, errorCode: 'plugin_action_generation_retired' }), () => paged);
    expect(draw('failed', []).failure).toMatchObject({ code: 'plugin_action_generation_retired', field: { path: 'account' } });
    expect(draw('loading', []).failure).toBeNull();
    expect(draw('ready', [])).toMatchObject({ failure: { code: 'provider_options_empty' }, canCheck: false });
    expect(draw('ready', [], true).failure).toBeNull();
    expect(draw('ready', [{ value: 'account' }]).failure).toBeNull();
    expect(drawPlatformFields(account, {}, () => ({ status: 'ready', options: [], nextCursor: 'next' }), () => false).failure).toBeNull();
    expect(drawPlatformFields(account, { account: 'selected' }, () => ({ status: 'ready', options: [] }), () => false).failure).toBeNull();
    expect(drawPlatformFields([{ ...field('name'), widget: 'text' }], {}, () => ({ status: 'ready', options: [] }), () => false).failure).toBeNull();
    expect(drawPlatformFields([{ ...field('custom'), allowCustomValue: true }], {}, () => ({ status: 'ready', options: [] }), () => false).failure).toBeNull();
    expect(drawPlatformFields([field('optional', false)], {}, () => ({ status: 'ready', options: [] }), () => false).failure).toBeNull();
  });

  it('draws each choice once the required choice above it is made', () => {
    const paths = (values: Record<string, unknown>) => disclosePlatformFields(fields, values).map((entry: { path: string }) => entry.path);
    expect(paths({})).toEqual(['account']);
    // An optional choice never holds back the required one after it.
    expect(paths({ account: 'team-1' })).toEqual(['account', 'note', 'project']);
    expect(paths({ account: 'team-1', project: 'prj-1' })).toEqual(['account', 'note', 'project', 'environment']);
  });

  it('keeps the rows that wait on a choice above them, closed under it, so the card never grows as choices are made (R6 D6)', () => {
    const scope: EffectiveActionInputField = { ...field('team'), optionsDraftDependencies: [] };
    const more: EffectiveActionInputField = { ...field('protect', false), visibleWhenContextSlot: 'moreSettings' };
    const all = [scope, field('project'), field('environment'), more];
    const waiting = (values: Record<string, unknown>, accountChosen: boolean) => {
      const result = readWaitingPlatformFields(all, disclosePlatformFields(all, values), values, accountChosen);
      return result && { paths: result.fields.map((entry) => entry.path), waitsOn: result.waitsOn === 'account' ? 'account' : result.waitsOn.path };
    };
    // Several accounts and none chosen yet: the place's own rows wait on the account (the team is read from it).
    expect(waiting({}, false)).toEqual({ paths: ['project', 'environment'], waitsOn: 'account' });
    // The team is the connection's own scope, answered or read for the person: nothing waits on it by name.
    expect(waiting({}, true)).toBeNull();
    // The environment's choices read the project: it waits on the project, never under More settings.
    expect(waiting({ team: 't' }, true)).toEqual({ paths: ['environment'], waitsOn: 'project' });
    expect(waiting({ team: 't', project: 'p' }, true)).toBeNull();
    // A resource read from the connection alone (Vercel's Project has no draft dependency either) still waits: only a
    // choice above the place's resource is the connection's scope.
    const project: EffectiveActionInputField = { ...field('project'), optionsDraftDependencies: [] };
    const vercel = [scope, project, field('environment')];
    expect(readWaitingPlatformFields(vercel, disclosePlatformFields(vercel, {}), {}, false, 'project')?.fields.map((entry) => entry.path))
      .toEqual(['project', 'environment']);
  });

  it('keeps a first choice and clears the choices read for an old answer', () => {
    const first = applyPlatformFieldPatch(fields, {}, { account: 'team-1' });
    expect(first).toEqual({ values: { account: 'team-1' }, changedIndex: 0 });
    const full = { account: 'team-1', note: 'n', project: 'prj-1', environment: 'production' };
    expect(applyPlatformFieldPatch(fields, full, { account: 'team-2' })).toEqual({
      values: { account: 'team-2' },
      changedIndex: 0,
    });
    expect(applyPlatformFieldPatch(fields, full, { project: 'prj-2' })).toEqual({
      values: { account: 'team-1', note: 'n', project: 'prj-2' },
      changedIndex: 2,
    });
    expect(applyPlatformFieldPatch(fields, full, { project: 'prj-1' })).toEqual({ values: full, changedIndex: -1 });
  });

  it('seeds declared defaults for reset downstream fields while keeping the edited value authoritative', () => {
    const createFields: EffectiveActionInputField[] = [field('account'), field('project'),
      { ...field('sourceMethod'), defaultValue: 'upload' },
      { ...field('providerEnvironment'), widget: 'json', defaultValue: { kind: 'native', selection: { kind: 'production' } } }];
    const original = { account: 'team-1', project: 'old', sourceMethod: 'upload',
      providerEnvironment: { kind: 'native', selection: { kind: 'preview' } } };
    expect(applyPlatformFieldPatch(createFields, original, { account: 'team-2' }).values).toEqual({
      account: 'team-2', sourceMethod: 'upload', providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
    });
    expect(applyPlatformFieldPatch(createFields, original, { sourceMethod: undefined }).values).toEqual({
      account: 'team-1', project: 'old', providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
    });
  });

  it('says one failed read once, at the sheet, and draws no choice after it', () => {
    const states: Record<string, { status: 'loading' | 'ready' | 'failed'; options: readonly unknown[]; errorCode?: string }> = {
      account: { status: 'ready', options: [{ value: 'team-1' }, { value: 'team-2' }] },
      note: { status: 'failed', options: [], errorCode: 'provider_response_invalid' },
      project: { status: 'failed', options: [], errorCode: 'provider_response_invalid' },
    };
    const drawn = drawPlatformFields(fields, { account: 'team-1' }, (entry: { path: string }) => states[entry.path]!, () => false);
    expect(drawn.fields.map((entry: { path: string }) => entry.path)).toEqual(['account']);
    expect(drawn.failure).toMatchObject({ code: 'provider_response_invalid', field: { path: 'note' } });
    // A Check after a failed read can only repeat the same cause.
    expect(drawn.canCheck).toBe(false);
  });

  it('offers Check only once a choice is made, even when every choice is optional', () => {
    const optional = [field('product', false), field('project', false)];
    const ready = () => ({ status: 'ready' as const, options: [{ value: 'x' }] });
    expect(drawPlatformFields(optional, {}, ready, () => false).canCheck).toBe(false);
    expect(drawPlatformFields(optional, { project: 'site' }, ready, () => false).canCheck).toBe(true);
  });

  it('leaves out an optional choice this target has nothing for (a Worker has no Pages project)', () => {
    const states: Record<string, { status: 'ready'; options: readonly unknown[] }> = {
      account: { status: 'ready', options: [{ value: 'team-1' }, { value: 'team-2' }] }, note: { status: 'ready', options: [] },
      project: { status: 'ready', options: [{ value: 'prj-1' }, { value: 'prj-2' }] }, environment: { status: 'ready', options: [{ value: 'production' }] },
    };
    const drawn = drawPlatformFields(fields, { account: 'team-1', project: 'prj-1' }, (entry: { path: string }) => states[entry.path]!, () => false);
    expect(drawn.fields.map((entry: { path: string }) => entry.path)).toEqual(['account', 'project', 'environment']);
    expect(drawn.failure).toBeNull();
  });

  // WIZARD-OWNER-FIX-1201 #9: the account behind the connection (a provider choice read from the connection alone) is
  // answered for the person when it has one option, so while it is read it draws no row: a loading "Cloudflare Account"
  // above the connection's own Account field would show two accounts, then vanish and move the card.
  it('draws no row for the account behind the connection while its choices are read', () => {
    const scope = { ...field('account'), optionsDraftDependencies: [] };
    const loading = (entry: { path: string }) => ({ status: entry.path === 'account' || entry.path === 'project' ? 'loading' as const : 'ready' as const,
      options: entry.path === 'environment' ? [{ value: 'production' }] : [] });
    const drawn = drawPlatformFields([scope, { ...field('project'), optionsDraftDependencies: ['account'] }, field('environment')], {}, loading, () => false);
    expect(drawn.fields.map((entry: { path: string }) => entry.path)).toEqual(['project', 'environment']);
    expect(drawn.failure).toBeNull();
    // Read with more than one account, it is a real choice and draws.
    const two = drawPlatformFields([scope], {}, () => ({ status: 'ready', options: [{ value: 'a' }, { value: 'b' }] }), () => false);
    expect(two.fields.map((entry: { path: string }) => entry.path)).toEqual(['account']);
    expect(drawPlatformFields([scope], {}, loading, () => true).fields.map(entry => entry.path)).toEqual(['account']);
    // A selected scope can still be reloaded as the Setup form changes its option source.
    expect(drawPlatformFields([scope], { account: 'a' }, loading, () => false).fields).toEqual([]);
  });

  // PAGE-ACCEPT-176 R8-D4 / R10-D6: a provider choice answered with its only option is not a second row of the same
  // value (the sole Cloudflare account, the Worker just named); a declared static option still draws.
  it('draws no row for a provider choice answered with its only option', () => {
    const states: Record<string, { status: 'ready'; options: readonly unknown[] }> = {
      account: { status: 'ready', options: [{ value: 'team-1' }] }, note: { status: 'ready', options: [] },
      project: { status: 'ready', options: [{ value: 'prj-1' }, { value: 'prj-2' }] }, environment: { status: 'ready', options: [{ value: 'production' }] },
    };
    const drawn = drawPlatformFields(fields, { account: 'team-1', project: 'prj-1' }, (entry: { path: string }) => states[entry.path]!, () => false);
    expect(drawn.fields.map((entry: { path: string }) => entry.path)).toEqual(['project', 'environment']);
    const declared = fields.map(entry => entry.path === 'account' ? { ...entry, options: [{ value: 'team-1', label: 'Team' }] } : entry);
    expect(drawPlatformFields(declared, { account: 'team-1', project: 'prj-1' }, (entry: { path: string }) => states[entry.path]!, () => false)
      .fields.map((entry: { path: string }) => entry.path)).toEqual(['account', 'project', 'environment']);
  });
});
