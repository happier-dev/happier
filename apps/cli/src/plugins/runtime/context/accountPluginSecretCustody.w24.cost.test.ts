import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountSettingsParse,
  applyAccountSettingsSavedSecretMutation,
  FeaturesResponseSchema,
  sealSavedSecretResourceStoredContentV1,
} from '@happier-dev/protocol';
import { SavedSecretCatalogEntryV1Schema, type SavedSecretResourceMaterialV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { readCapturedField } from '@/testkit/http/capturedRequest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { resolveAccountSettingsScopeKeyForToken } from '@/settings/accountSettings/accountSettingsScopeKey';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { createAccountPluginSecretCustodyRouter } from './accountPluginSecretCustody';
import { createAccountPluginSecretReadCustody } from './accountPluginSecretReadCustody';

type AdmitSharedReferences = Parameters<typeof createAccountPluginSecretReadCustody>[0]['admitSharedReferences'];

const spies = vi.hoisted(() => ({
  refreshSavedSecretCatalogForOperation: vi.fn(),
  capturedAdmitSharedReferences: null as AdmitSharedReferences | null,
}));

// HTTP is the process boundary; catalog admission, custody routing, and materialization remain real.
vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<typeof import('axios')>();
  return {
    ...actual,
    default: Object.assign(actual.default.create(), { get: vi.fn(), post: vi.fn() }),
  };
});

vi.mock('@/settings/secrets/hydrateSavedSecretCatalog', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/settings/secrets/hydrateSavedSecretCatalog')>();
  return {
    ...actual,
    refreshSavedSecretCatalogForOperation: (
      ...args: Parameters<typeof actual.refreshSavedSecretCatalogForOperation>
    ) => {
      spies.refreshSavedSecretCatalogForOperation(...args);
      return actual.refreshSavedSecretCatalogForOperation(...args);
    },
  };
});

vi.mock('./accountPluginSecretReadCustody', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./accountPluginSecretReadCustody')>();
  return {
    ...actual,
    createAccountPluginSecretReadCustody: (
      params: Parameters<typeof actual.createAccountPluginSecretReadCustody>[0],
    ) => {
      spies.capturedAdmitSharedReferences = params.admitSharedReferences;
      return actual.createAccountPluginSecretReadCustody(params);
    },
  };
});

afterEach(() => {
  vi.mocked(axios.get).mockReset();
  vi.mocked(axios.post).mockReset();
  spies.refreshSavedSecretCatalogForOperation.mockReset();
  spies.capturedAdmitSharedReferences = null;
  vi.unstubAllGlobals();
});

function createBoundCustodyFixture() {
  const accountId = 'plugin-bound-owner-w24';
  const token = `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`;
  const credentials = { token, encryption: null };
  const scopeKey = resolveAccountSettingsScopeKeyForToken(token);
  const resourceIds = ['bound-0', 'bound-1', 'bound-2', 'bound-3', 'bound-4'] as const;
  const refs = resourceIds.map((id) => formatSharedSavedSecretRefV1(id));

  const resources: SavedSecretResourceMaterialV1[] = resourceIds.map((resourceId, index) => ({
    resourceId,
    encryptionMode: 'plain',
    recipientEnvelope: null,
    storedContent: sealSavedSecretResourceStoredContentV1({
      resourceId,
      mode: 'plain',
      content: { v: 1, name: `Bound secret ${index}`, kind: 'token', value: `secret-val-${index}` },
    }),
    entry: SavedSecretCatalogEntryV1Schema.parse({
      ref: formatSharedSavedSecretRefV1(resourceId),
      source: 'shared_resource',
      relationship: 'owner',
      ownerAccountId: accountId,
      name: `Bound secret ${index}`,
      kind: 'token',
      revision: 1,
      materialStatus: 'ready',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
    }),
  }));

  const rawSettings: Readonly<Record<string, unknown>> = {};
  const settings = accountSettingsParse(
    applyAccountSettingsSavedSecretMutation(accountSettingsParse({}), {
      kind: 'bindPluginSecret',
      target: { pluginId: 'acme.example', localId: 'seed' },
      expectedSecretId: null,
      expectedSecretUpdatedAt: null,
      secretId: refs[0]!,
    }).settings,
  );

  const operationContext = createInvocationSavedSecretOperationContextV1({
    credentials,
    serverHttpBaseUrl: 'https://w24-bound-admission.example.test',
    isCurrent: async () => true,
    snapshot: {
      source: 'network',
      scopeKey,
      settings,
      rawSettings,
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      savedSecretCatalogState: 'ready',
      savedSecretResources: [],
    },
  });

  const materialReads: (readonly string[] | undefined)[] = [];
  vi.stubGlobal('fetch', async () => Response.json(FeaturesResponseSchema.parse({ features: {}, capabilities: {} })));
  vi.mocked(axios.get).mockImplementation(async (url, config) => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/saved-secrets/resources/materials') {
      const selected = readCapturedField(config?.params, 'resourceIds') as string[] | undefined;
      materialReads.push(selected);
      return {
        status: 200,
        data: {
          resources: resources.filter((row) => 'resourceId' in row && (!selected || selected.includes(row.resourceId))),
        },
      };
    }
    throw new Error(`Unexpected fixture HTTP GET: ${path}`);
  });

  return {
    scopeKey,
    resourceIds,
    refs,
    operationContext,
    materialReads,
  };
}

async function captureAdmitBoundSharedReferences(fixture: ReturnType<typeof createBoundCustodyFixture>) {
  const router = createAccountPluginSecretCustodyRouter({
    operationContext: fixture.operationContext,
    accountScopeKey: fixture.scopeKey,
  });
  const custody = router.resolve({
    pluginId: 'acme.example',
    declaration: { id: 'seed', custody: 'account' },
  });
  if (!custody) throw new Error('Expected Account plugin secret custody');
  await expect(custody.get('seed')).resolves.toMatchObject({ value: 'secret-val-0' });
  const admit = spies.capturedAdmitSharedReferences;
  if (!admit) throw new Error('Expected admitBoundSharedReferences capture');
  spies.refreshSavedSecretCatalogForOperation.mockClear();
  fixture.materialReads.length = 0;
  return admit;
}

describe('Account plugin bound secret admission W24-6 batched cost contract', () => {
  it('batches N=5 bound shared secret references into 1 catalog refresh instead of 5 serial reads', async () => {
    const fixture = createBoundCustodyFixture();
    const admitBoundSharedReferences = await captureAdmitBoundSharedReferences(fixture);

    const readCustody = createAccountPluginSecretReadCustody({
      readSnapshot: () => fixture.operationContext.readSnapshot()!,
      admitSharedReferences: admitBoundSharedReferences,
    });
    const values = await readCustody.withSecrets(
      { references: fixture.refs.map((ref) => ({ ref })) },
      (material) => fixture.refs.map((ref) => material.read(ref)),
    );

    expect(values).toEqual([
      'secret-val-0',
      'secret-val-1',
      'secret-val-2',
      'secret-val-3',
      'secret-val-4',
    ]);
    expect(spies.refreshSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(fixture.materialReads).toEqual([[...fixture.resourceIds]]);
  });

  it('preserves fail-closed error semantics and first-failing reference order on missing/revoked references', async () => {
    const fixture = createBoundCustodyFixture();
    const admitBoundSharedReferences = await captureAdmitBoundSharedReferences(fixture);
    const missingFirst = formatSharedSavedSecretRefV1('missing-a');
    const missingSecond = formatSharedSavedSecretRefV1('missing-b');

    await expect(
      admitBoundSharedReferences({
        references: [
          { ref: fixture.refs[0]! },
          { ref: missingFirst },
          { ref: missingSecond },
          { ref: fixture.refs[1]! },
        ],
        expectedScopeKey: fixture.scopeKey,
      }),
    ).rejects.toMatchObject({
      name: 'SavedSecretOperationAdmissionError',
      reason: 'reference_forbidden',
      reference: missingFirst,
    });

    expect(spies.refreshSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(fixture.materialReads).toEqual([['bound-0', 'missing-a', 'missing-b', 'bound-1']]);
  });

  it('fails closed on mismatched scope key without issuing HTTP catalog reads', async () => {
    const fixture = createBoundCustodyFixture();
    const admitBoundSharedReferences = await captureAdmitBoundSharedReferences(fixture);

    await expect(
      admitBoundSharedReferences({
        references: fixture.refs.map((ref) => ({ ref })),
        expectedScopeKey: 'wrong-scope-key',
      }),
    ).rejects.toThrow('saved_secret_account_snapshot_unavailable');

    expect(spies.refreshSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(fixture.materialReads).toEqual([]);
  });

  it('fails closed on an invalid reference in the batch in one admission call without leaking prior reads', async () => {
    const fixture = createBoundCustodyFixture();
    const admitBoundSharedReferences = await captureAdmitBoundSharedReferences(fixture);

    await expect(
      admitBoundSharedReferences({
        references: [{ ref: fixture.refs[0]! }, { ref: '' }],
        expectedScopeKey: fixture.scopeKey,
      }),
    ).rejects.toThrow();

    expect(spies.refreshSavedSecretCatalogForOperation).toHaveBeenCalledTimes(1);
    expect(fixture.materialReads).toEqual([]);
  });

  it('keeps backward compatibility for injected owners with single-ref admission and fails closed when absent', async () => {
    const ref0 = formatSharedSavedSecretRefV1('custom-0');
    const ref1 = formatSharedSavedSecretRefV1('custom-1');
    const settings = accountSettingsParse(
      applyAccountSettingsSavedSecretMutation(accountSettingsParse({}), {
        kind: 'bindPluginSecret',
        target: { pluginId: 'acme.example', localId: 'seed' },
        expectedSecretId: null,
        expectedSecretUpdatedAt: null,
        secretId: ref0,
      }).settings,
    );
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network',
      scopeKey: 'account:custom',
      settings,
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      savedSecretCatalogState: 'ready',
      savedSecretResources: [
        {
          resourceId: 'custom-0',
          ownerAccountId: 'owner',
          relationship: 'owner',
          displayName: 'Custom 0',
          kind: 'token',
          encryptionMode: 'plain',
          revision: 1,
          materialStatus: 'ready',
          storedContent: sealSavedSecretResourceStoredContentV1({
            resourceId: 'custom-0',
            mode: 'plain',
            content: { v: 1, name: 'Custom 0', kind: 'token', value: 'custom-val-0' },
          }),
        },
      ],
    };

    const admittedRefs: string[] = [];
    const legacyRouter = createAccountPluginSecretCustodyRouter({
      owner: {
        readSnapshot: () => snapshot,
        async updateOnce() {
          throw new Error('not reached');
        },
        async admitSharedSecretForOperation(input) {
          admittedRefs.push(input.ref);
        },
      },
    });
    const legacyCustody = legacyRouter.resolve({
      pluginId: 'acme.example',
      declaration: { id: 'seed', custody: 'account' },
    })!;
    await expect(legacyCustody.get('seed')).resolves.toMatchObject({ value: 'custom-val-0' });
    const legacyAdmit = spies.capturedAdmitSharedReferences!;
    admittedRefs.length = 0;

    await legacyAdmit({
      references: [{ ref: ref0 }, { ref: ref1 }],
      expectedScopeKey: 'account:custom',
    });
    expect(admittedRefs).toEqual([ref0, ref1]);

    spies.capturedAdmitSharedReferences = null;
    const noAdmitRouter = createAccountPluginSecretCustodyRouter({
      owner: {
        readSnapshot: () => snapshot,
        async updateOnce() {
          throw new Error('not reached');
        },
      },
    });
    const noAdmitCustody = noAdmitRouter.resolve({
      pluginId: 'acme.example',
      declaration: { id: 'seed', custody: 'account' },
    })!;
    await expect(noAdmitCustody.get('seed')).rejects.toMatchObject({
      code: 'plugin_secret_custody_unavailable',
    });
    await expect(
      spies.capturedAdmitSharedReferences!({
        references: [{ ref: ref0 }],
        expectedScopeKey: 'account:custom',
      }),
    ).rejects.toThrow('saved_secret_admission_unavailable');
  });
});
