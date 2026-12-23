import { describe, expect, it, vi } from 'vitest';
import {
    DeploymentTargetFindPreviewInputV1Schema,
    DeploymentTargetFindPreviewResultV1ProtocolSchema,
    DeploymentTargetFindPreviewResultV1Schema,
    DeploymentTargetRoleInputProtocolSchemasV1,
    DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
    DeploymentTargetRoleResultV1ProtocolSchema,
    DeploymentTargetRoleResultV1Schema,
} from './deploymentTargetRolesV1.js';
import { deploymentTargetRoleWithNativeSelectorV1, isDeploymentTargetRoleReadOnlyV1, validateDeploymentTargetContributionsV1 } from './deploymentTargets.js';

it('retains provider-observed built-in addresses separately from deployment URLs', () => {
    const result = { v: 1, state: 'succeeded', observedAtMs: 1,
        urls: ['https://app-exact.vercel.app'], builtInUrls: ['https://app.vercel.app'] };
    expect(DeploymentTargetRoleResultV1Schema.parse(result)).toEqual(result);
    expect(DeploymentTargetRoleResultV1Schema.parse({ ...result, builtInUrls: [] })).toHaveProperty('builtInUrls', []);
});

it('retains positive provider absence evidence through the lifecycle result boundary', () => {
    expect(DeploymentTargetRoleResultV1Schema.parse({ v: 1, state: 'succeeded', observedAtMs: 1,
        providerResourceAbsent: true })).toMatchObject({ providerResourceAbsent: true });
    expect(DeploymentTargetRoleResultV1Schema.safeParse({ v: 1, state: 'succeeded', observedAtMs: 1,
        providerResourceAbsent: false }).success).toBe(false);
});

it('parses reviewed Create for new and existing provider resources while refusing Target Link coordinates', () => {
    const credentialRef = { service: { pluginId: 'example.provider', localId: 'account' }, accountId: 'profile' };
    const input = { v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
        credentialRef, credentialPrincipal: { kind: 'account', accountId: 'owner',
            purpose: { consumer: { pluginId: 'example.provider', localId: 'create' }, purpose: 'deploy' },
            target: { kind: 'account', account: credentialRef } },
        providerAccountId: 'native-account', providerEnvironment: { kind: 'native', selection: { kind: 'production' } },
        requestKey: 'reviewed-request', resourceName: 'application', productionBranch: 'trunk', sourceMethod: 'upload' };
    const schema = inputs.create;
    expect(schema.parse(input)).toEqual(input);
    for (const key of ['environmentId', 'expectedRevision', 'providerAccountId', 'requestKey', 'resourceName']) {
        const missing = { ...input };
        Reflect.deleteProperty(missing, key);
        expect(schema.safeParse(missing).success).toBe(false);
    }
    const existing = { ...input, sourceMethod: 'gitIntegration', existingResource: true, providerIdentity: {
        providerAccountId: input.providerAccountId, providerResourceId: 'existing-worker', providerEnvironment: 'production',
    } };
    expect(schema.parse(existing)).toEqual(existing);
    expect(schema.safeParse({ ...existing, providerIdentity: {
        providerAccountId: existing.providerAccountId, providerEnvironment: 'production',
    } }).success).toBe(false);
    expect(schema.safeParse({ ...existing, targetLinkId: 'existing', expectedTargetLinkRevision: 1 }).success).toBe(false);
});

it('validates the optional read-only findPreview role input and discriminated matched/unmatched results', () => {
    const credentialRef = { service: { pluginId: 'example.provider', localId: 'account' }, accountId: 'profile' };
    const baseInput = {
        v: 1 as const, serverId: 'home', environmentId: 'environment', expectedRevision: 1,
        targetLinkId: 'link-1', expectedTargetLinkRevision: 2,
        credentialRef,
        credentialPrincipal: {
            kind: 'account' as const, accountId: 'owner',
            purpose: { consumer: { pluginId: 'example.provider', localId: 'find-preview' }, purpose: 'deploy.manage' },
            target: { kind: 'account' as const, account: credentialRef },
        },
        providerIdentity: { providerAccountId: 'team_1', providerResourceId: 'prj_1', providerEnvironment: 'preview' },
        providerEnvironment: { kind: 'native' as const, selection: { kind: 'preview' } },
        repository: { kind: 'github' as const, deployment: 'https://github.com', repository: 'example/app' },
        pullRequestNumber: 42,
        headBranch: 'feat/preview',
        headSha: 'a'.repeat(40),
    };
    expect(isDeploymentTargetRoleReadOnlyV1('findPreview')).toBe(true);
    expect(DeploymentTargetFindPreviewInputV1Schema.parse(baseInput)).toEqual(baseInput);
    const { pullRequestNumber: _omitted, ...withoutPr } = baseInput;
    expect(DeploymentTargetFindPreviewInputV1Schema.parse(withoutPr)).toEqual(withoutPr);
    expect(Reflect.get(inputs, 'findPreview').parse(baseInput)).toEqual(baseInput);
    expect(DeploymentTargetFindPreviewInputV1Schema.safeParse({ ...baseInput, pullRequestNumber: 0 }).success).toBe(false);
    expect(DeploymentTargetFindPreviewInputV1Schema.safeParse({ ...baseInput, headSha: 'not-a-sha' }).success).toBe(false);

    const matched = { v: 1 as const, kind: 'matched' as const, providerDeploymentId: 'dpl_42', url: 'https://app-pr42.vercel.app', state: 'succeeded' as const };
    const unmatched = { v: 1 as const, kind: 'unmatched' as const };
    expect(DeploymentTargetFindPreviewResultV1Schema.parse(matched)).toEqual(matched);
    expect(DeploymentTargetFindPreviewResultV1Schema.parse({ v: 1, kind: 'matched', providerDeploymentId: 'dpl_42', url: 'https://app-pr42.vercel.app' }))
        .toEqual({ v: 1, kind: 'matched', providerDeploymentId: 'dpl_42', url: 'https://app-pr42.vercel.app' });
    expect(DeploymentTargetFindPreviewResultV1Schema.parse(unmatched)).toEqual(unmatched);
    expect(DeploymentTargetFindPreviewResultV1ProtocolSchema.parse(matched)).toEqual(matched);
    expect(DeploymentTargetFindPreviewResultV1Schema.safeParse({ ...matched, url: 'https://user:secret@app-pr42.vercel.app' }).success).toBe(false);
});

describe('checkDeploymentTargetContributionsV1 schema reuse', () => {
  it('reuses normalized expected role schemas across repeated validations with the same native selector', async () => {
    const schemaMod = await import('../actions/protocolComposableSchema.js');
    const nativeSelector = {
      type: 'object' as const,
      properties: { projectId: { type: 'string' as const, minLength: 1 } },
      required: ['projectId'],
      additionalProperties: false,
    };
    const buildActions = () => ([
      {
        id: 'env.observe',
        execution: { target: 'daemon' as const },
        dangerLevel: 'safe' as const,
        readOnly: true,
        inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1.observe.jsonSchema, nativeSelector),
        resultSchema: DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema,
      },
      {
        id: 'env.deploy',
        execution: { target: 'daemon' as const },
        dangerLevel: 'moderate' as const,
        readOnly: false,
        inputSchema: deploymentTargetRoleWithNativeSelectorV1(DeploymentTargetRoleInputProtocolSchemasV1.deploy.jsonSchema, nativeSelector),
        resultSchema: DeploymentTargetRoleResultV1ProtocolSchema.jsonSchema,
      },
    ]);
    const target = {
      id: 'demo-target',
      title: 'Demo',
      role: 'runtime' as const,
      nativeSelectorSchema: nativeSelector,
      actions: { observe: 'env.observe', deploy: 'env.deploy' },
    };
    const issues1: unknown[] = [];
    validateDeploymentTargetContributionsV1({
      deploymentTargets: [target as never],
      actions: buildActions() as never,
      resources: [],
    }, { addIssue: (issue) => issues1.push(issue) } as never);
    expect(issues1).toEqual([]);

    // On a second admission with a freshly parsed selector of the same shape (e.g. repeated manifest check),
    // expected role schemas must hit the normalized cache without re-running deploymentTargetRoleWithNativeSelectorV1
    // or re-normalizing the composed expected schemas from scratch.
    const clonedSelector = JSON.parse(JSON.stringify(nativeSelector));
    const preparedActions = buildActions().map(a => ({
      ...a,
      inputSchema: schemaMod.normalizePluginJsonSchema(a.inputSchema),
      resultSchema: schemaMod.normalizePluginJsonSchema(a.resultSchema),
    }));
    const spy = vi.spyOn(schemaMod, 'normalizePluginJsonSchema');
    try {
      const issues2: unknown[] = [];
      validateDeploymentTargetContributionsV1({
        deploymentTargets: [{ ...target, nativeSelectorSchema: clonedSelector } as never],
        actions: preparedActions as never,
        resources: [],
      }, { addIssue: (issue) => issues2.push(issue) } as never);
      expect(issues2).toEqual([]);
      // Only: 1x nativeSelectorSchema + 2x action.inputSchema + 2x action.resultSchema + 2x constant resultSchema = 7 calls,
      // NOT extra calls for composing + normalizing deploymentTargetRoleWithNativeSelectorV1 on every role.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(7);
    } finally {
      spy.mockRestore();
    }
  });
});
