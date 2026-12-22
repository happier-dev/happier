import { expect, it } from 'vitest';
import {
    DeploymentTargetFindPreviewInputV1Schema,
    DeploymentTargetFindPreviewResultV1ProtocolSchema,
    DeploymentTargetFindPreviewResultV1Schema,
    DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
    DeploymentTargetRoleResultV1Schema,
} from './deploymentTargetRolesV1.js';
import { isDeploymentTargetRoleReadOnlyV1 } from './deploymentTargets.js';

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
