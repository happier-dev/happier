import { describe, expect, it } from 'vitest';
import { ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION } from '@happier-dev/protocol/account/settings/accountSettings';

import { normalizeAccountSettingsForServerStorage } from '@/sync/domains/settings/accountSettingsNormalization';

import releasedSettings from '../releasedAccountSettings.v0.2.28.fixture.json';
import { mergePendingSettingsIntoRawBaseline } from './accountSettingsRawDeltaMerge';

describe('account settings raw delta merge mixed-version preservation', () => {
    it('preserves the released Path search value through an unrelated settings write', () => {
        const { usePathPickerSearch } = releasedSettings;
        const { outgoingRaw } = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { usePathPickerSearch },
            pendingSettings: { showLineNumbers: false },
            normalizeForPersistedStorage: (raw) => {
                const { value, secretsChanged } = normalizeAccountSettingsForServerStorage({
                    raw, mode: 'plain', settingsSecretsKey: null,
                });
                return { value, changed: secretsChanged };
            },
        });

        expect(outgoingRaw).toMatchObject({ usePathPickerSearch, showLineNumbers: false });
    });

    it('preserves the released commit-message Agent choice as a runner when saving an unrelated preference', () => {
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { scmCommitMessageGeneratorBackendId: 'codex' },
            pendingSettings: { showLineNumbers: true },
            normalizeForPersistedStorage: raw => ({ value: raw, changed: false }),
        });
        expect(merged.outgoingRaw).toMatchObject({ scmCommitMessageGeneratorRunnerV1: {
            modelSelection: { agentTargetKey: 'agent:happier.agent.codex/codex' },
        }, showLineNumbers: true });
        expect(merged.outgoingRaw).not.toHaveProperty('scmCommitMessageGeneratorBackendId');
    });

    it('refuses recovered pending entity and retired-alias writers while preserving original raw sources', () => {
        const rawBaseline = { profiles: [{ id: 'original' }], secretBindingsByProfileId: { original: { TOKEN: 'source' } },
            inferenceOpenAIKey: 'untransferred-source', remoteHostsV1: [{ id: 'original-host' }] };
        const merged = mergePendingSettingsIntoRawBaseline({ rawBaseline,
            // JSON ingress represents recovered state or a JavaScript caller, not a typed editor.
            pendingSettings: JSON.parse(JSON.stringify({ profiles: [], secretBindingsByProfileId: {},
                promptStacksV1: {}, rolesV1: {}, promptFoldersV1: {}, promptInvocationsV1: {},
                promptExternalLinksV1: {}, promptRegistrySourcesV1: {}, contextSelectionsV1: {},
                executionRunsGuidanceEntries: [], remoteHostsV1: [], notificationChannelsV1: [],
                connectedServicesProfileLabelByKey: {}, connectedServicesCollapsedItemKeysV1: [],
                connectedServicesDefaultAuthPoolAdoptionDismissedByKey: {}, dismissedCLIWarnings: [],
                compactSessionView: false, usePickerSearch: false, inferenceOpenAIKey: 'replacement', showLineNumbers: false })),
            normalizeForPersistedStorage: raw => ({ value: raw, changed: false }),
        });
        expect(merged.pendingRaw).toEqual({ showLineNumbers: false });
        expect(merged.outgoingRaw).toEqual({ ...rawBaseline, showLineNumbers: false });
    });
    it('does not materialize the Happier run instructions default when the raw key is absent', () => {
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { schemaVersion: 7 },
            pendingSettings: { analyticsOptOut: true },
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.outgoingRaw).not.toHaveProperty('executionRunsGuidanceEnabled');
    });

    it('preserves an explicit Happier run instructions opt-out through an unrelated old-client delta', () => {
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { schemaVersion: 7, executionRunsGuidanceEnabled: false },
            pendingSettings: { analyticsOptOut: true },
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.outgoingRaw.executionRunsGuidanceEnabled).toBe(false);
        expect(merged.outgoingRaw.analyticsOptOut).toBe(true);
    });

    it('preserves an absent guidance key through an unrelated new-client delta', () => {
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { schemaVersion: 7 },
            pendingSettings: { scmGitRepoPreferredBackendQualifiedId: 'acme.scm/stacked' },
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.outgoingRaw).not.toHaveProperty('executionRunsGuidanceEnabled');
        expect(merged.outgoingRaw.scmGitRepoPreferredBackendQualifiedId).toBe('acme.scm/stacked');
    });

    it('preserves an explicit guidance opt-out through an unrelated new-client delta', () => {
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { schemaVersion: 7, executionRunsGuidanceEnabled: false },
            pendingSettings: { scmGitRepoPreferredBackendQualifiedId: 'acme.scm/stacked' },
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.outgoingRaw.executionRunsGuidanceEnabled).toBe(false);
        expect(merged.outgoingRaw.scmGitRepoPreferredBackendQualifiedId).toBe('acme.scm/stacked');
    });

    it('preserves a qualified SCM selection as an unknown root field through the released preview parser and unrelated write', () => {
        // Provenance: ui-web-v0.2.2-preview.1775585938.1
        // commit 4913c1e533c872a0712ba1c25b3104fd470aacc2.
        // Its accountSettingsParse.ts blob c441053082fa2d5eae1760a8fd73b21ddad614b6
        // is byte-identical to the parser exercised here.
        const afterUnrelatedWholeSettingsWrite = mergePendingSettingsIntoRawBaseline({
            rawBaseline: {
                schemaVersion: 7,
                scmGitRepoPreferredBackend: 'git',
                scmGitRepoPreferredBackendQualifiedId: 'acme.scm/stacked',
            },
            pendingSettings: { analyticsOptOut: true },
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        }).outgoingRaw;

        expect(afterUnrelatedWholeSettingsWrite).toMatchObject({
            scmGitRepoPreferredBackend: 'git',
            scmGitRepoPreferredBackendQualifiedId: 'acme.scm/stacked',
            analyticsOptOut: true,
        });
    });

    it('keeps newer Provider and purpose-binding bytes through an older UI settings write', () => {
        const providerSettingsV1 = {
            v: 1,
            connections: [{
                id: 'pc_managed',
                deployment: 'managed',
                purposeBindingDefaults: ['model-openai'],
            }],
            securityFingerprintsV1: { pc_managed: 'sha256:future-shape' },
        };
        const connectedAccountPurposeBindingsV1 = {
            v: 1,
            bindings: [{
                purpose: {
                    consumer: { pluginId: 'happier.agent.opencode', localId: 'opencode' },
                    purpose: 'model-openai',
                },
                target: {
                    kind: 'account',
                    account: {
                        service: {
                            pluginId: 'happier.connected-account.openai',
                            localId: 'subscription',
                        },
                        accountId: 'work',
                    },
                },
            }],
        };

        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: {
                schemaVersion: 6,
                providerSettingsV1,
                connectedAccountPurposeBindingsV1,
            },
            pendingSettings: { analyticsOptOut: true },
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.outgoingRaw).toEqual({
            schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
            analyticsOptOut: true,
            providerSettingsV1,
            connectedAccountPurposeBindingsV1,
        });
        expect(merged.outgoingRaw.providerSettingsV1).toBe(providerSettingsV1);
        expect(merged.outgoingRaw.connectedAccountPurposeBindingsV1)
            .toBe(connectedAccountPurposeBindingsV1);
    });

    it('preserves the original retained secret-binding carrier without leaking its derived runtime projection', () => {
        const opaqueCarrier = {
            OPENAI_API_KEY: 'secret-opaque',
            futureBindingRevision: 2,
        };
        const secretBindingsByProfileId = { 'opaque-profile': opaqueCarrier,
            'current-profile': { OPENAI_API_KEY: 'secret-current' } };
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { schemaVersion: 7, secretBindingsByProfileId },
            pendingSettings: JSON.parse(JSON.stringify({
                currentSecretBindingsByProfileId: {
                    'current-profile': { OPENAI_API_KEY: 'secret-current' },
                },
            })),
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.pendingRaw).toEqual({});
        expect(merged.outgoingRaw).toEqual({
            schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
            secretBindingsByProfileId: {
                'opaque-profile': opaqueCarrier,
                'current-profile': { OPENAI_API_KEY: 'secret-current' },
            },
        });
    });

    it('retains legacy authoring memory from the raw baseline without rewriting it from pending runtime settings', () => {
        const favoriteModelSelectionsV1 = [
            {
                backendTargetKey: 'agent:happier.agent.codex/codex',
                modelId: 'gpt-5.4',
                addedAtMs: 123,
            },
            {
                v: 2,
                futureSelection: true,
            },
        ];
        const lastEngineSelectionsByScopeV1 = {
            'server-1:backend:codex': {
                v: 1,
                modelId: 'gpt-5.4',
                updatedAt: 123,
            },
            'future-writer-scope': {
                v: 2,
                futureSelection: true,
            },
        };
        const merged = mergePendingSettingsIntoRawBaseline({
            rawBaseline: { schemaVersion: 7, lastEngineSelectionsByScopeV1 },
            pendingSettings: JSON.parse(JSON.stringify({
                currentFavoriteModelSelectionsV1: [],
                currentRememberedEngineSelectionsByScopeV1: {},
                favoriteModelSelectionsV1,
                lastEngineSelectionsByScopeV1: { 'pending-must-not-overwrite': { v: 1, modelId: 'other' } },
            })),
            normalizeForPersistedStorage: (raw) => ({ value: raw, changed: false }),
        });

        expect(merged.pendingRaw).toEqual({
            favoriteModelSelectionsV1,
        });
        expect(merged.outgoingRaw).toEqual({
            schemaVersion: ACCOUNT_SETTINGS_SUPPORTED_SCHEMA_VERSION,
            favoriteModelSelectionsV1,
            lastEngineSelectionsByScopeV1,
        });
    });
});
