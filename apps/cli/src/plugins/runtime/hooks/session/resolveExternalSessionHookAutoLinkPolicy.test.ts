import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    deriveExternalSessionsAutoLinkSourcePolicyIdV1,
    type AccountSettings,
} from '@happier-dev/protocol';

import {
    isExternalSessionHookAutoLinkPolicyCurrent,
    resolveExternalSessionHookAutoLinkPolicy,
} from './resolveExternalSessionHookAutoLinkPolicy';
import {
    resetActiveAccountSettingsSnapshotForTests,
    setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';

const qualifiedIdentity = {
    v: 1,
    agent: {
        pluginId: 'happier.agent.fixture',
        localId: 'fixture',
    },
    source: {
        kind: 'fixture.source',
        contractVersion: 1,
    },
} as const;
const canonicalSource = { kind: 'fixture.source', root: '/private/redacted' } as const;
const sameSourceKeyOwner = () => ({
    sourceKey: 'fixture.source:canonical',
    resolveSourceKey: () => 'fixture.source:canonical',
});

afterEach(() => {
    resetActiveAccountSettingsSnapshotForTests();
});

describe('resolveExternalSessionHookAutoLinkPolicy', () => {
    it('admits source consent for an exact linked identity enriched by the Agent', async () => {
        const source = { kind: 'fixture.source', root: '/fixture' };
        const linkedSource = { ...source, project: 'project-1' };
        const rootKey = 'fixture.source:root';
        const linkedKey = 'fixture.source:root:project-1';
        const machineId = 'machine-1';
        const sourcePolicyId = deriveExternalSessionsAutoLinkSourcePolicyIdV1({
            machineId, qualifiedIdentity, canonicalResolvedSourceKey: rootKey,
        });
        const input = { machineId, agentId: 'fixture', qualifiedIdentity, source: linkedSource, admittedSource: source };
        await expect(resolveExternalSessionHookAutoLinkPolicy(input, {
            readAccountScopeKey: () => 'requester-account',
            readAccountSettings: () => ({
                externalSessionsSettingsV1: {
                    v: 1,
                    keepPassivelyFollowingAfterRestart: false,
                    autoLinkSourcePolicies: [{ machineId, qualifiedIdentity, sourcePolicyId, enabledAtMs: 1 }],
                },
            }) as unknown as AccountSettings,
            resolveSourceKeyOwner: async (_agentId, candidate) => ({
                sourceKey: 'project' in candidate ? linkedKey : rootKey,
                resolveSourceKey: (candidate) => 'project' in candidate ? linkedKey : rootKey,
            }),
        })).resolves.toMatchObject({ accountScopeKey: 'requester-account', sourcePolicyId, canonicalResolvedSourceKey: linkedKey });
    });

    it('fails closed unless the canonical source-derived policy is explicitly enabled', async () => {
        const readAccountScopeKey = () => 'account-scope-test';
        const resolveSourceKeyOwner = vi.fn(async () => sameSourceKeyOwner());
        const readAccountSettings = vi.fn<() => AccountSettings | null>(
            () => ({}) as AccountSettings,
        );
        const input = {
            machineId: 'machine-1',
            agentId: 'fixture',
            qualifiedIdentity,
            source: canonicalSource,
            admittedSource: canonicalSource,
        } as const;

        await expect(resolveExternalSessionHookAutoLinkPolicy(input, {
            readAccountSettings,
            readAccountScopeKey,
            resolveSourceKeyOwner,
        })).resolves.toBeNull();

        const expectedPolicy = await resolveExternalSessionHookAutoLinkPolicy(
            input,
            {
                readAccountSettings: () => ({
                    externalSessionsSettingsV1: {
                        v: 1,
                        keepPassivelyFollowingAfterRestart: false,
                        autoLinkSourcePolicies: [],
                    },
                }) as unknown as AccountSettings,
                readAccountScopeKey,
                resolveSourceKeyOwner,
            },
        );
        expect(expectedPolicy).toBeNull();

        const sourcePolicyId = deriveExternalSessionsAutoLinkSourcePolicyIdV1({
            machineId: input.machineId,
            qualifiedIdentity,
            canonicalResolvedSourceKey: 'fixture.source:canonical',
        });
        await expect(resolveExternalSessionHookAutoLinkPolicy(input, {
            readAccountSettings: () => ({
                externalSessionsSettingsV1: {
                    v: 1,
                    keepPassivelyFollowingAfterRestart: false,
                    autoLinkSourcePolicies: [{
                        machineId: 'machine-1',
                        qualifiedIdentity,
                        sourcePolicyId,
                        enabledAtMs: 1_234,
                    }],
                },
            }) as unknown as AccountSettings,
            readAccountScopeKey,
            resolveSourceKeyOwner,
        })).resolves.toEqual({
            accountScopeKey: 'account-scope-test',
            canonicalResolvedSourceKey: 'fixture.source:canonical',
            sourcePolicyId,
            enabledAtMs: 1_234,
        });
    });

    it('rejects malformed sources and mismatched qualified policy scopes', async () => {
        const resolveSourceKeyOwner = vi.fn(async () => sameSourceKeyOwner());

        await expect(resolveExternalSessionHookAutoLinkPolicy({
            machineId: 'machine-1',
            agentId: 'fixture',
            qualifiedIdentity,
            source: { kind: '' },
            admittedSource: canonicalSource,
        }, {
            readAccountSettings: () => null,
            resolveSourceKeyOwner,
        })).resolves.toBeNull();
        expect(resolveSourceKeyOwner).not.toHaveBeenCalled();
    });

    it('revalidates the exact enabled policy generation from canonical account settings', () => {
        const sourcePolicyId = deriveExternalSessionsAutoLinkSourcePolicyIdV1({
            machineId: 'machine-1',
            qualifiedIdentity,
            canonicalResolvedSourceKey: 'fixture.source:canonical',
        });
        let policies: readonly Readonly<{
            machineId: string;
            qualifiedIdentity: typeof qualifiedIdentity;
            sourcePolicyId: string;
            enabledAtMs: number;
        }>[] = [{
            machineId: 'machine-1',
            qualifiedIdentity,
            sourcePolicyId,
            enabledAtMs: 1_234,
        }];
        const readAccountSettings = () => ({
            externalSessionsSettingsV1: {
                v: 1,
                keepPassivelyFollowingAfterRestart: false,
                autoLinkSourcePolicies: policies,
            },
        }) as unknown as AccountSettings;
        const expected = {
            machineId: 'machine-1',
            qualifiedIdentity,
            sourcePolicyId,
            enabledAtMs: 1_234,
            accountScopeKey: 'account-scope-test',
        } as const;

        expect(isExternalSessionHookAutoLinkPolicyCurrent(expected, {
            readAccountSettings,
            readAccountScopeKey: () => 'account-scope-test',
        })).toBe(true);

        policies = [{
            ...policies[0]!,
            enabledAtMs: 1_235,
        }];
        expect(isExternalSessionHookAutoLinkPolicyCurrent(expected, {
            readAccountSettings,
            readAccountScopeKey: () => 'account-scope-test',
        })).toBe(false);

        policies = [];
        expect(isExternalSessionHookAutoLinkPolicyCurrent(expected, {
            readAccountSettings,
            readAccountScopeKey: () => 'account-scope-test',
        })).toBe(false);
    });

    it('binds policy authority to the current account scope across an account switch', async () => {
        const sourcePolicyId = deriveExternalSessionsAutoLinkSourcePolicyIdV1({
            machineId: 'machine-1',
            qualifiedIdentity,
            canonicalResolvedSourceKey: 'fixture.source:canonical',
        });
        const settings = {
            externalSessionsSettingsV1: {
                v: 1,
                keepPassivelyFollowingAfterRestart: false,
                autoLinkSourcePolicies: [{
                    machineId: 'machine-1',
                    qualifiedIdentity,
                    sourcePolicyId,
                    enabledAtMs: 1_234,
                }],
            },
        } as unknown as AccountSettings;
        setActiveAccountSettingsSnapshot({
            source: 'network',
            settings,
            settingsVersion: 1,
            loadedAtMs: 1,
            settingsSecretsReadKeys: [],
            scopeKey: 'account-scope-a',
        });

        const resolved = await resolveExternalSessionHookAutoLinkPolicy({
            machineId: 'machine-1',
            agentId: 'fixture',
            qualifiedIdentity,
            source: canonicalSource,
            admittedSource: canonicalSource,
        }, {
            resolveSourceKeyOwner: async () => sameSourceKeyOwner(),
        });
        expect(resolved).toEqual({
            accountScopeKey: 'account-scope-a',
            canonicalResolvedSourceKey: 'fixture.source:canonical',
            sourcePolicyId,
            enabledAtMs: 1_234,
        });

        setActiveAccountSettingsSnapshot({
            source: 'network',
            settings,
            settingsVersion: 1,
            loadedAtMs: 2,
            settingsSecretsReadKeys: [],
            scopeKey: 'account-scope-b',
        });
        expect(isExternalSessionHookAutoLinkPolicyCurrent({
            machineId: 'machine-1',
            qualifiedIdentity,
            sourcePolicyId,
            enabledAtMs: 1_234,
            accountScopeKey: 'account-scope-a',
        })).toBe(false);
    });
});
