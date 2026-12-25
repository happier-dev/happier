import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import {
  accountSettingsParse,
  SavedSecretSchema,
  sealSavedSecretResourceStoredContentV1,
  VoiceCredentialBindingIdentityV1Schema,
  type VoiceCredentialBindingIdentityV1,
} from '@happier-dev/protocol';
import { ConnectedPurposeCatalogV1Schema } from '@happier-dev/protocol/connect/connectedAccountConfigurationRowsV1';

import {
  clearActiveAccountSettingsSnapshot,
  getActiveAccountSettingsSnapshot,
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import type { SavedSecretCatalogResourceInputV1 } from '@/settings/secrets/savedSecretCatalog';
import { homeSavedSecretFixture } from '@/settings/secrets/savedSecretCatalog.testkit';
import { SavedSecretOperationAdmissionError } from "@/settings/secrets/savedSecretCatalogRead";
import {
  createVoiceCredentialResolver,
  type VoiceCredentialResolver,
} from './resolver';

const GOOGLE_STT_CONTRIBUTION = Object.freeze({
  pluginId: 'happier.voice.google',
  localId: 'gemini-stt',
});

/** The persisted selection identity a Voice contribution projects for its slot. */
function identityFor(
  contribution: Readonly<{ pluginId: string; localId: string }>,
  credentialSlotId = 'api_key',
): VoiceCredentialBindingIdentityV1 {
  return VoiceCredentialBindingIdentityV1Schema.parse({
    contribution,
    credentialSlotId,
    purpose: { consumer: contribution, purpose: 'voice.client-auth' },
  });
}

function publishLegacy(params: Readonly<{
  scopeKey: string;
  accountValue: string;
}>) {
  setActiveAccountSettingsSnapshot({
    source: 'network', scopeKey: params.scopeKey, settingsVersion: 1, loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    settings: accountSettingsParse({
      secrets: [
        SavedSecretSchema.parse({ id: `${params.scopeKey}-account`, name: 'Account key', kind: 'apiKey',
          encryptedValue: { _isSecretValue: true, value: params.accountValue }, createdAt: 1, updatedAt: 1 }),
      ],
      voiceSettingsV1: {
        credentialBindings: [{
          providerId: 'google_gemini',
          credentialBindings: {
            account: { api_key: `${params.scopeKey}-account` },
          },
        }],
      },
    }),
  });
}

function publishQualified(params: Readonly<{
  scopeKey: string;
  accountValue: string;
  contribution: Readonly<{ pluginId: string; localId: string }>;
  credentialSlotId?: string;
  machineValue?: string;
  credentialSource?: 'none' | 'savedSecret' | 'connectedAccount';
  settingsVersion?: number;
  secretUpdatedAt?: number;
  includeSecret?: boolean;
  unrelatedVoiceProvider?: boolean;
  secretId?: string;
  savedSecretResources?: readonly SavedSecretCatalogResourceInputV1[];
  savedSecretCatalogState?: 'ready' | 'temporarily_unavailable';
}>) {
  const credentialSlotId = params.credentialSlotId ?? 'api_key';
  // A person's own keys are rows of their Saved Secrets, like a shared one.
  const ownSecret = (id: string, value: string) => homeSavedSecretFixture({
    resourceId: `${params.scopeKey}-${id}`, value, revision: params.secretUpdatedAt ?? 1 });
  const account = ownSecret('account', params.accountValue);
  const machine = params.machineValue ? ownSecret('machine', params.machineValue) : undefined;
  const savedSecretResources = params.savedSecretResources
    ?? (params.includeSecret === false ? (params.secretId ? undefined : []) : [account.resource, ...(machine ? [machine.resource] : [])]);
  setActiveAccountSettingsSnapshot({
    source: 'network',
    scopeKey: params.scopeKey,
    settingsVersion: params.settingsVersion ?? 1,
    loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    connectedPurposeCatalog: { status: 'ready', revision: 1, record: { key: 'purposes', value: ConnectedPurposeCatalogV1Schema.parse({
      v: 1,
      bindings: params.credentialSource === 'connectedAccount' ? [{
        purpose: { consumer: params.contribution, purpose: 'voice.client-auth' },
        target: { kind: 'account', account: {
          service: { pluginId: 'happier.agent.openai', localId: 'openai' }, accountId: 'openai-account',
        } },
      }] : [],
    }) } },
    settings: accountSettingsParse({
      voiceSettingsV1: {
        credentialBindings: [{
          contribution: params.contribution,
          credentialSlotId,
          credentialSource: { kind: params.credentialSource ?? 'savedSecret' },
          credentialBindings: {
            account: { [credentialSlotId]: params.secretId ?? account.ref },
            ...(machine
              ? { byMachineId: { machine_a: { [credentialSlotId]: machine.ref } } }
              : {}),
          },
        }],
        ...(params.unrelatedVoiceProvider
          ? {
              providers: {
                'happier.voice.unrelated/provider': {
                  schemaVersion: 1,
                  config: { enabled: true },
                },
              },
            }
          : {}),
      },
    }),
    ...(savedSecretResources ? { savedSecretResources } : {}),
    ...(params.savedSecretCatalogState ? { savedSecretCatalogState: params.savedSecretCatalogState } : {}),
  });
}

/** The Home admits every key again as it is published here. */
const admitPublished = async () => {
  const snapshot = getActiveAccountSettingsSnapshot();
  if (!snapshot) throw new Error('Voice Account settings are not published');
  return snapshot;
};

afterEach(() => {
  resetActiveAccountSettingsSnapshotForTests();
  vi.restoreAllMocks();
});

describe('Voice credential resolver', () => {
  it.each([
    ['ready', null],
    ['access_removed', 'forbidden'],
    ['deleted', 'deleted'],
    ['recipient_mode_unsupported', 'mode_incompatible'],
  ] as const)('admits cold bound material using Home status %s', async (materialStatus, refusal) => {
    const token = 'cold-voice-account';
    const resourceId = 'cold-voice-key';
    const ref = `happier:shared-secret:v1:${resourceId}`;
    publishQualified({ scopeKey: resolveAccountSettingsScopeKeyForToken(token), accountValue: 'unused',
      contribution: GOOGLE_STT_CONTRIBUTION, includeSecret: false, secretId: ref });
    const snapshot = getActiveAccountSettingsSnapshot()!;
    const context = createInvocationSavedSecretOperationContextV1({
      credentials: { token, encryption: null }, snapshot,
      serverHttpBaseUrl: 'https://voice-home.example', isCurrent: async () => true,
    });
    const get = vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: { resources: [{
      resourceId, encryptionMode: 'plain', recipientEnvelope: null,
      entry: { ref, source: 'shared_resource', relationship: 'owner', name: 'Voice key', kind: 'apiKey',
        revision: 1, materialStatus, capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
      storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'plain',
        content: { v: 1, name: 'Voice key', kind: 'apiKey', value: 'cold-provider-key' } }),
    }] } });
    const resolver = createVoiceCredentialResolver({ machineId: null, operationContext: context });
    let used = false;
    const operation = resolver.withSecret({ identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async secret => { used = true; return secret; } });
    if (refusal) {
      await expect(operation).rejects.toMatchObject({ code: 'credential_unavailable', materialStatus: refusal });
      expect(used).toBe(false);
    } else {
      await expect(operation).resolves.toBe('cold-provider-key');
    }
    // One selected-resource admission; no catalog-wide bootstrap or second read.
    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[1]).toMatchObject({ params: { resourceIds: [resourceId] } });
  });

  it('does not admit the predecessor providerId request shape at the current resolver boundary', async () => {
    publishLegacy({ scopeKey: 'account-a', accountValue: 'account-key' });
    const resolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });
    const legacyProvider = 'google_gemini' as unknown as Parameters<VoiceCredentialResolver['status']>[0];
    const legacyInput = {
      providerId: 'google_gemini',
      credentialSlotId: 'api_key',
      use: async (secret: string) => secret,
    } as unknown as Parameters<VoiceCredentialResolver['withSecret']>[0];

    expect(resolver.status(legacyProvider)).toEqual({
      available: false,
      source: null,
      materialStatus: 'missing',
    });
    await expect(resolver.withSecret(legacyInput)).rejects.toMatchObject({
      code: 'credential_unavailable',
    });
  });

  it('reports and materializes a machine override before account fallback', async () => {
    publishQualified({
      scopeKey: 'account-a',
      accountValue: 'account-key',
      machineValue: 'machine-key',
      contribution: GOOGLE_STT_CONTRIBUTION,
    });
    const resolver = createVoiceCredentialResolver({ machineId: 'machine_a', refreshForOperation: admitPublished });
    expect(resolver.status(identityFor(GOOGLE_STT_CONTRIBUTION))).toEqual({
      available: true,
      source: 'machine_override',
      materialStatus: 'ready',
    });
    await expect(resolver.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async (secret) => secret,
    })).resolves.toBe('machine-key');
  });

  it('does not reuse account A after the active snapshot switches to account B', async () => {
    const resolver = createVoiceCredentialResolver({ machineId: 'machine_a', refreshForOperation: admitPublished });
    publishQualified({ scopeKey: 'account-a', accountValue: 'a-key', contribution: GOOGLE_STT_CONTRIBUTION });
    await expect(resolver.withSecret({ identity: identityFor(GOOGLE_STT_CONTRIBUTION), use: async (secret) => secret }))
      .resolves.toBe('a-key');
    publishQualified({ scopeKey: 'account-b', accountValue: 'b-key', contribution: GOOGLE_STT_CONTRIBUTION });
    await expect(resolver.withSecret({ identity: identityFor(GOOGLE_STT_CONTRIBUTION), use: async (secret) => secret }))
      .resolves.toBe('b-key');
  });

  it('finishes admitted SavedSecret work after same-Account changes and isolates Account lifetimes', async () => {
    const replacements = [{
      label: 'unrelated Account Settings mutation',
      next: {
        settingsVersion: 2,
        unrelatedVoiceProvider: true,
      },
      allowed: true,
    }, {
      label: 'source switch',
      next: {
        settingsVersion: 2,
        credentialSource: 'connectedAccount' as const,
      },
      allowed: true,
    }, {
      label: 'SavedSecret revocation',
      next: {
        settingsVersion: 2,
        includeSecret: false,
      },
      allowed: true,
    }, {
      label: 'selected credential revision',
      next: {
        settingsVersion: 2,
        secretUpdatedAt: 2,
      },
      allowed: true,
    }, {
      label: 'same Account re-entry',
      next: {
        settingsVersion: 2,
      },
      clearAccountFirst: true,
      allowed: false,
    }] as const;

    for (const replacement of replacements) {
      resetActiveAccountSettingsSnapshotForTests();
      const resolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });
      publishQualified({
        scopeKey: 'account-a',
        accountValue: 'a-key',
        contribution: GOOGLE_STT_CONTRIBUTION,
      });
      let markStarted!: () => void;
      let releaseUse!: () => void;
      const started = new Promise<void>((resolve) => { markStarted = resolve; });
      const release = new Promise<void>((resolve) => { releaseUse = resolve; });
      const operation = resolver.withSecret({
        identity: identityFor(GOOGLE_STT_CONTRIBUTION),
        use: async (secret) => {
          markStarted();
          await release;
          return secret;
        },
      });
      await started;
      if ('clearAccountFirst' in replacement && replacement.clearAccountFirst) {
        clearActiveAccountSettingsSnapshot();
      }
      publishQualified({
        scopeKey: 'account-a',
        accountValue: 'a-key',
        contribution: GOOGLE_STT_CONTRIBUTION,
        ...replacement.next,
      });
      releaseUse();

      if (replacement.allowed) {
        await expect(operation, replacement.label).resolves.toBe('a-key');
        if (replacement.label === 'source switch' || replacement.label === 'SavedSecret revocation') {
          await expect(resolver.withSecret({
            identity: identityFor(GOOGLE_STT_CONTRIBUTION), use: async (secret) => secret,
          })).rejects.toMatchObject({ code: 'credential_unavailable' });
        }
      } else {
        await expect(operation, replacement.label).rejects.toMatchObject({
          code: 'credential_unavailable',
        });
      }
    }
  });

  it('resolves account-only client operations without consulting machine overrides', async () => {
    publishQualified({
      scopeKey: 'account-a',
      accountValue: 'account-key',
      machineValue: 'machine-key',
      contribution: GOOGLE_STT_CONTRIBUTION,
    });
    const resolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });
    expect(resolver.status(identityFor(GOOGLE_STT_CONTRIBUTION))).toEqual({
      available: true,
      source: 'account',
      materialStatus: 'ready',
    });
    await expect(resolver.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async (secret) => secret,
    })).resolves.toBe('account-key');
  });

  it('finishes admitted shared-secret work and acquires the latest revision next time', async () => {
    const resourceId = 'resource_voice_shared';
    const secretId = 'happier:shared-secret:v1:' + resourceId;
    const sharedResource = (revision: number, value: string) => ({
      resourceId,
      ownerAccountId: 'owner-account',
      relationship: 'owner' as const,
      displayName: 'Shared Voice key',
      kind: 'apiKey' as const,
      encryptionMode: 'plain' as const,
      revision,
      storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId,
        mode: 'plain',
        content: { v: 1 as const, name: 'Shared Voice key', kind: 'apiKey' as const, value },
      }),
      materialStatus: 'ready' as const,
    });
    publishQualified({
      scopeKey: 'account-a',
      accountValue: 'unused-personal-key',
      contribution: GOOGLE_STT_CONTRIBUTION,
      secretId,
      savedSecretResources: [sharedResource(1, 'shared-key-v1')],
    });
    let snapshot = getActiveAccountSettingsSnapshot();
    if (!snapshot) throw new Error('Expected published Voice Account settings');
    const resolver = createVoiceCredentialResolver({
      machineId: null,
      getSnapshot: () => snapshot,
      getLifetimeToken: () => 1,
      // Home admits each acquisition; the operation keeps its admitted result,
      // and the next acquisition observes the new material revision.
      refreshForOperation: async () => {
        if (!snapshot) throw new Error('Voice Account settings retired');
        return snapshot;
      },
    });

    expect(resolver.status(identityFor(GOOGLE_STT_CONTRIBUTION))).toEqual({
      available: true,
      source: 'account',
      materialStatus: 'ready',
    });
    let releaseUse!: () => void;
    const release = new Promise<void>((resolve) => { releaseUse = resolve; });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => { markStarted = resolve; });
    const operation = resolver.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async (secret) => {
        expect(secret).toBe('shared-key-v1');
        markStarted();
        await release;
        return 'provider-result';
      },
    });
    await started;
    snapshot = snapshot && {
      ...snapshot,
      loadedAtMs: 2,
      savedSecretResources: [sharedResource(2, 'shared-key-v2')],
    };
    releaseUse();

    await expect(operation).resolves.toBe('provider-result');
    await expect(resolver.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION), use: async (secret) => secret,
    })).resolves.toBe('shared-key-v2');
  });

  it.each([
    ['preparing_encrypted_access', 'temporarily_unavailable'],
    ['recipient_mode_unsupported', 'mode_incompatible'],
    ['temporarily_unavailable', 'temporarily_unavailable'],
    ['access_removed', 'forbidden'],
    ['deleted', 'deleted'],
    ['update_required', 'repair_required'],
  ] as const)(
    'reports the cached shared resource catalog status %s',
    (materialStatus, resolvedStatus) => {
      const resourceId = 'resource_voice_shared';
      publishQualified({
        scopeKey: 'account-a',
        accountValue: 'unused-personal-key',
        contribution: GOOGLE_STT_CONTRIBUTION,
        secretId: 'happier:shared-secret:v1:' + resourceId,
        savedSecretResources: [{
          resourceId,
          ownerAccountId: 'owner-account',
          displayName: 'Shared Voice key',
          kind: 'apiKey',
          encryptionMode: 'plain',
          revision: 1,
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId,
            mode: 'plain',
            content: { v: 1, name: 'Shared Voice key', kind: 'apiKey', value: 'shared-key' },
          }),
          materialStatus,
        }],
      });
      const resolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });

      expect(resolver.status(identityFor(GOOGLE_STT_CONTRIBUTION))).toEqual({
        available: false,
        source: null,
        materialStatus: resolvedStatus,
      });
    },
  );

  it('admits a new Voice operation against Home-current shared material, not the hydrated row', async () => {
    const resourceId = 'resource_voice_admission';
    const secretId = `happier:shared-secret:v1:${resourceId}`;
    const sharedResource = (revision: number, value: string) => ({
      resourceId,
      ownerAccountId: 'owner-account',
      relationship: 'owner' as const,
      displayName: 'Shared Voice key',
      kind: 'apiKey' as const,
      encryptionMode: 'plain' as const,
      revision,
      storedContent: sealSavedSecretResourceStoredContentV1({
        resourceId,
        mode: 'plain',
        content: { v: 1 as const, name: 'Shared Voice key', kind: 'apiKey' as const, value },
      }),
      materialStatus: 'ready' as const,
    });
    publishQualified({
      scopeKey: 'account-a',
      accountValue: 'unused-personal-key',
      contribution: GOOGLE_STT_CONTRIBUTION,
      secretId,
      savedSecretResources: [sharedResource(1, 'stale-plaintext')],
    });
    const hydrated = getActiveAccountSettingsSnapshot();
    if (!hydrated) throw new Error('Expected published Voice Account settings');

    // 1. The Home revoked this shared reference and its AccountChange hint was
    //    never delivered, so the hydrated row still looks ready. The operation
    //    must be refused before any plaintext reaches `use`.
    const revokedCalls: unknown[] = [];
    let used = false;
    const revoked = createVoiceCredentialResolver({
      machineId: null,
      getSnapshot: () => hydrated,
      getLifetimeToken: () => 1,
      refreshForOperation: async (input) => {
        revokedCalls.push(input);
        throw new SavedSecretOperationAdmissionError({
          reason: 'reference_unavailable',
          reference: secretId,
        });
      },
    });
    expect(revoked.status(identityFor(GOOGLE_STT_CONTRIBUTION)).materialStatus).toBe('ready');
    await expect(revoked.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async () => { used = true; return 'never'; },
    })).rejects.toMatchObject({
      code: 'credential_unavailable',
      materialStatus: 'temporarily_unavailable',
    });
    expect(used).toBe(false);
    // Exactly one bounded batch for this operation's own reference set.
    expect(revokedCalls).toEqual([{
      expectedScopeKey: 'account-a',
      references: [{ ref: secretId }],
    }]);

    // 2. A stale reference is a distinct typed refusal, not a generic failure.
    const stale = createVoiceCredentialResolver({
      machineId: null,
      getSnapshot: () => hydrated,
      getLifetimeToken: () => 1,
      refreshForOperation: async () => {
        throw new SavedSecretOperationAdmissionError({
          reason: 'reference_stale',
          reference: secretId,
        });
      },
    });
    await expect(stale.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async () => 'never',
    })).rejects.toMatchObject({
      code: 'credential_unavailable',
      materialStatus: 'repair_required',
      admissionReason: 'reference_stale',
    });

    // 3. An admitted operation runs against the material the Home returned,
    //    not the plaintext the cached snapshot still holds.
    const rotated = {
      ...hydrated,
      loadedAtMs: 2,
      savedSecretResources: [sharedResource(2, 'rotated-plaintext')],
    };
    const admitted = createVoiceCredentialResolver({
      machineId: null,
      getSnapshot: () => rotated,
      getLifetimeToken: () => 1,
      refreshForOperation: async () => rotated,
    });
    await expect(admitted.withSecret({
      identity: identityFor(GOOGLE_STT_CONTRIBUTION),
      use: async (secret) => secret,
    })).resolves.toBe('rotated-plaintext');
  });

  it('reports an authoritatively absent shared resource distinctly from temporary unavailability', () => {
    publishQualified({
      scopeKey: 'account-a',
      accountValue: 'unused-personal-key',
      contribution: GOOGLE_STT_CONTRIBUTION,
      secretId: 'happier:shared-secret:v1:missing-resource',
      savedSecretResources: [],
      savedSecretCatalogState: 'ready',
    });
    const resolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });

    expect(resolver.status(identityFor(GOOGLE_STT_CONTRIBUTION))).toEqual({
      available: false,
      source: null,
      materialStatus: 'forbidden',
    });
  });

  it('resolves canonical bindings only for the exact qualified contribution and declared slot', async () => {
    const contribution = GOOGLE_STT_CONTRIBUTION;
    publishQualified({ scopeKey: 'account-a', accountValue: 'account-key', contribution });
    const resolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });

    expect(resolver.status(identityFor(contribution))).toEqual({
      available: true,
      source: 'account',
      materialStatus: 'ready',
    });
    await expect(resolver.withSecret({
      identity: identityFor(contribution),
      use: async (secret) => secret,
    })).resolves.toBe('account-key');

    await expect(resolver.withSecret({
      identity: identityFor({ ...contribution, localId: 'google-cloud-tts' }),
      use: async (secret) => secret,
    })).rejects.toMatchObject({ code: 'credential_unavailable' });

    await expect(resolver.withSecret({
      identity: identityFor(contribution, 'other_slot'),
      use: async (secret) => secret,
    })).rejects.toMatchObject({ code: 'credential_unavailable' });
  });

  it.each(['none', 'connectedAccount'] as const)(
    'does not use a dormant SavedSecret binding when the selected source is %s',
    async (credentialSource) => {
      // The dormant SavedSecret reference is deliberately preserved by the
      // source mutation owner; a deselected source must still resolve nothing.
      publishQualified({
        scopeKey: 'account-a',
        accountValue: 'account-key',
        machineValue: 'machine-key',
        contribution: GOOGLE_STT_CONTRIBUTION,
        credentialSource,
      });
      const accountResolver = createVoiceCredentialResolver({ machineId: null, refreshForOperation: admitPublished });
      const machineResolver = createVoiceCredentialResolver({ machineId: 'machine_a', refreshForOperation: admitPublished });

      expect(accountResolver.status(identityFor(GOOGLE_STT_CONTRIBUTION)))
        .toEqual({ available: false, source: null, materialStatus: 'missing' });
      expect(machineResolver.status(identityFor(GOOGLE_STT_CONTRIBUTION)))
        .toEqual({ available: false, source: null, materialStatus: 'missing' });
      await expect(accountResolver.withSecret({
        identity: identityFor(GOOGLE_STT_CONTRIBUTION),
        use: async (secret) => secret,
      })).rejects.toMatchObject({ code: 'credential_unavailable' });
      await expect(machineResolver.withSecret({
        identity: identityFor(GOOGLE_STT_CONTRIBUTION),
        use: async (secret) => secret,
      })).rejects.toMatchObject({ code: 'credential_unavailable' });
    },
  );

  it('fails closed when the binding, record, or decryptable value is unavailable', async () => {
    publishQualified({ scopeKey: 'account-a', accountValue: 'a-key', contribution: GOOGLE_STT_CONTRIBUTION });
    const resolver = createVoiceCredentialResolver({ machineId: 'machine_a', refreshForOperation: admitPublished });
    await expect(resolver.withSecret({
      identity: identityFor({ pluginId: 'happier.voice.google', localId: 'google-cloud-tts' }),
      use: async () => undefined,
    }))
      .rejects.toMatchObject({ code: 'credential_unavailable' });
  });
});
