import { vi } from 'vitest';

import {
    AccountSettingsSchema,
    PluginInstallReviewPrincipalDigestSchema,
    type MachineInstallationIdentityV1,
    type PluginMachineMaterializationRefV1,
} from '@happier-dev/protocol';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveCurrentPluginPermissionGrantAuthoritySource } from '@/daemon/identity/currentMachineInstallation';
import * as installationStore from '@/daemon/identity/store';
import * as machineRegistration from '@/daemon/machineIdentity/machineRegistrationStore';
import * as persistence from '@/persistence';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createAccountLifetimePluginPermissionGrantListReader, resetAccountLifetimePluginPermissionGrantProjectionForTests } from '@/plugins/runtime/lifecycle/permissions/pluginPermissionGrantListReader';
import { createServerPluginPermissionGrantRequester } from '@/plugins/runtime/lifecycle/permissions/pluginPermissionGrantRequester';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import { createPluginRawCredentialMaterializer } from './rawCredentialMaterializer';

export async function withTeamSavedSecretPlugin<T>(input: Readonly<{
    baseUrl: string;
    token: string;
    secretRef: string;
    caller: PluginMachineMaterializationRefV1;
    installation: MachineInstallationIdentityV1;
}>, run: (plugin: {
    readRaw(): Promise<unknown>;
    requestGrant(): Promise<string>;
}) => Promise<T>): Promise<T> {
    const contribution = { pluginId: input.caller.pluginId, localId: 'speech' };
    const request = { kind: 'environment', keys: ['VOICE_TOKEN'] } as const;
    const manifest = normalizePluginManifestV2(createPluginManifestV2Fixture({
        id: contribution.pluginId,
        contributes: {
            voiceProviders: [{
                id: contribution.localId,
                title: 'Speech',
                kind: 'speech',
                roles: ['conversation_tts'],
                platforms: ['web'],
                settings: {
                    schemaVersion: 2,
                    fields: [{
                        id: 'voiceName',
                        title: 'Voice',
                        schema: { type: 'string', minLength: 1, maxLength: 256 },
                        default: 'test-voice',
                        presentation: { control: 'text' },
                    }, {
                        id: 'format',
                        title: 'Format',
                        schema: { type: 'string', enum: ['mp3'] },
                        default: 'mp3',
                        presentation: { control: 'select', options: [{ value: 'mp3', title: 'MP3' }] },
                    }],
                },
                credentials: {
                    slot: { id: 'api_key', purpose: 'voice.speech', title: 'API key' },
                    requirement: { kind: 'always' },
                    sources: [{
                        kind: 'savedSecret',
                        secretKinds: ['apiKey'],
                        rawGrants: [{ realm: 'daemon', phase: 'speech', request }],
                    }],
                },
            }],
        },
    }));

    const credentials = { token: input.token, encryption: null };
    // These three reads would otherwise open state from the host's own filesystem.
    const readCredentials = vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue(credentials);
    const readMachine = vi.spyOn(machineRegistration, 'readActiveMachineId').mockResolvedValue(input.caller.machineId);
    const readInstallation = vi.spyOn(installationStore, 'readOrCreateInstallationIdentity').mockResolvedValue(input.installation);
    try {
        return await runWithServerHttpBaseUrl(input.baseUrl, async () => {
            setActiveAccountSettingsSnapshot({
                source: 'network',
                scopeKey: resolveAccountSettingsScopeKeyForToken(input.token),
                settingsVersion: 1,
                loadedAtMs: 1,
                settingsSecretsReadKeys: [],
                connectedPurposeCatalog: {
                    status: 'ready',
                    revision: 1,
                    record: { key: 'purposes', value: { v: 1, bindings: [] } },
                },
                settings: AccountSettingsSchema.parse({
                    voiceSettingsV1: {
                        credentialBindings: [{
                            contribution,
                            credentialSlotId: 'api_key',
                            credentialSource: { kind: 'savedSecret' },
                            credentialBindings: { account: { api_key: input.secretRef } },
                        }],
                    },
                }),
            });
            const materializer = createPluginRawCredentialMaterializer({
                binding: {
                    manifest,
                    contribution,
                    realm: 'daemon',
                    phase: 'speech',
                    machineId: input.caller.machineId,
                    materialization: input.caller,
                    isRuntimeAuthorityCurrent: () => true,
                },
                currentInstallReviewPrincipal: {
                    readCurrent: async () => ({
                        digest: PluginInstallReviewPrincipalDigestSchema.parse('a'.repeat(64)),
                        presentation: null,
                    }),
                },
                readCurrentGrantAuthoritySource: resolveCurrentPluginPermissionGrantAuthoritySource,
                grants: createAccountLifetimePluginPermissionGrantListReader({ credentials }),
            });
            return await run({
                readRaw: () => materializer.materialize(request),
                requestGrant: async () => {
                    const { pluginId, capability, targetScope, subject } = await materializer.inspectAuthorization(request);
                    const { pendingRequest } = await createServerPluginPermissionGrantRequester({ credentials }).request({
                        pluginId,
                        capability,
                        targetScope,
                        subject,
                        caller: input.caller,
                        requester: { kind: 'plugin', pluginId },
                        reason: 'Voice provider raw credential access review',
                    });
                    return pendingRequest.id;
                },
            });
        });
    } finally {
        resetAccountLifetimePluginPermissionGrantProjectionForTests();
        resetActiveAccountSettingsSnapshotForTests();
        readInstallation.mockRestore();
        readMachine.mockRestore();
        readCredentials.mockRestore();
    }
}
