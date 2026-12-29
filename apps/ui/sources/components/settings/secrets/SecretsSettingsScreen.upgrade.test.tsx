import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { settingsParse } from '@/sync/domains/settings/settings';
import { withProfileAccount } from '@/sync/api/account/apiProfileCatalog';
import { readSavedSecretReferenceInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { updateSavedSecretResourceInContext } from '@/sync/ops/settings/savedSecretResourceOperations';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
import { resolveSettingsSecretsKeySet } from '@/sync/encryption/resolveSettingsSecretsKeySet';
import { resetTeamActionClientForTests } from '@/sync/ops/teams/teamActionClient';
import { createSecretSettingsTestHarness } from './secretSettingsTestHarness';

vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installDisconnectedServerSocketBoundary();
installSettingsViewCommonModuleMocks({ storage: 'real' });

/**
 * What a 0.2 device stored, built by 0.2 itself: SavedSecretSchema, sealSecretsDeepV1 and sealAccountScopedBlobCiphertext
 * of packages/protocol at d34cd24dad2 (settings schema 8), for the recovery secret this harness gives its Account.
 */
const OLD_SECRET = { id: '0f7c5a52-6f0e-4f0d-9a51-1f6d6f1c0a01', name: 'Old API key', kind: 'apiKey',
    encryptedValue: { _isSecretValue: true, value: 'made-up-old-value' }, createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000 };
const STORED_BY_0_2 = {
    plain: { t: 'plain', v: { schemaVersion: 8, viewInline: false, secrets: [OLD_SECRET] } },
    e2ee: { t: 'encrypted', c: ['oQHiOwm3sDPRAPKl5M2XlqnP4QhwdyB5zaZLGvGe12DKnvOoMDnmD8iAx3CkIsA2ZJqU6jpufpyBNVAs5DBOW3bgusLcnU2fIl1xrlFde6bBZW',
        'CSQLjhM6r5sqXu4ST0m0n+O2uqbMJt52nyLQVkaNBWR4qG4oOqH8vH0gcxfLLqnN3DUxery2V5MnNUwIF+5CjNn0TGIIKu25g0T3c7J4bb+n51',
        '37y49GLFCBYj+/D1UjYBjkz4qydSy8Bpko4YOW0pIROwoUCAcxGR2dKBLl8icBaxKEW4kPcaA4Fi7/fSh/ZS+9tYBCKEMqpvsPHpX7/B9N01ug',
        'tEDiUIGcgeQQ21RI11gYhtLrw3HeDGZai71TpgU/K4L+JIxf8nwBy8ddA9Pl/U9wbwj6CMWPHdDgKkQYwYPvF36TLXXpslwRH5LiB5dpuGnXH8',
        'J0sE1A+byZR1BhcMahMnXtSVWc6X02cDUdIOWnG/j4d+NoqSkxzTGX8GKyihbD4FjyV3OFQ='].join('') },
} as const;
const PROMOTE = '/v1/account/saved-secrets/resources/promote';
const MATERIALS = '/v1/account/saved-secrets/resources/materials';
let home: Awaited<ReturnType<typeof createSecretSettingsTestHarness>> | null = null;

beforeEach(() => {
    resetSavedSecretCatalogEngineForTests();
    resetSavedSecretCatalogSnapshotsForTests();
    resetTeamActionClientForTests();
});
afterEach(async () => {
    standardCleanup();
    resetSavedSecretCatalogEngineForTests();
    await home?.dispose();
    home = null;
});

const requests = (path: string) => home!.request.mock.calls.filter(([url]) => new URL(String(url)).pathname === path).length;
const importedRef = () => formatSharedSavedSecretRefV1(deriveSavedSecretImportResourceIdV1({ accountId: home!.scope.accountId,
    source: { kind: 'personal-saved-secret', secretId: OLD_SECRET.id } }));

async function openSecrets() {
    const { SecretsSettingsScreen } = await import('./SecretsSettingsScreen');
    return renderScreen(<SecretsSettingsScreen />);
}


/** What the App's opening does with the stored document, before the person reaches any page. */
async function openApp(mode: 'plain' | 'e2ee') {
    const { syncSettings } = await import('@/sync/engine/settings/syncSettings');
    const opening = { state: 'pending' as const, keySetupSettled: true as const };
    await syncSettings({ credentials: home!.credentials, encryption: home!.encryption, settingsScope: home!.scope, pendingSettings: {},
        clearPendingSettings: () => undefined, upgradeReleasedSettings: opening,
        ...(mode === 'e2ee' ? { settingsSecretsReadKeys: (await resolveSettingsSecretsKeySet({ credentials: home!.credentials, scope: home!.scope }))!.readKeys } : {}) });
    expect(opening.state).toBe('ready');
}

it.each([
    { mode: 'plain', alsoNew: false }, { mode: 'e2ee', alsoNew: false },
    { mode: 'plain', alsoNew: true }, { mode: 'e2ee', alsoNew: true },
] as const)('lists the secret a 0.2 device saved ($mode, beside a new one: $alsoNew)', async ({ mode, alsoNew }) => {
    home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({}), storedSettings: STORED_BY_0_2[mode] });
    const added = alsoNew ? (await home.addOwnerResource(mode, 'new-secret')).entry : null;
    await openApp(mode);
    const screen = await openSecrets();

    await vi.waitFor(() => expect(screen.getTextContent()).toContain(OLD_SECRET.name));
    if (added) expect(screen.getTextContent()).toContain(added.name!);
    expect(home.resources).toHaveLength(alsoNew ? 2 : 1);
    expect(home.persistedRawSettings?.secrets ?? []).toEqual([]);
    const ref = importedRef();
    const row = home.resources.find(row => 'resourceId' in row && row.entry.ref === ref);
    if (!row || !('resourceId' in row)) throw new Error('Expected the imported secret');
    expect(row.encryptionMode).toBe(mode);
    expect(row.entry.name).toBe(mode === 'e2ee' ? null : OLD_SECRET.name);

    // Refreshing the list does not reimport anything. Encrypted labels are read from sealed content.
    await refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    expect(requests(PROMOTE)).toBe(1);
    if (mode === 'plain') expect(requests(MATERIALS)).toBe(0);

    const scope = home.scope;
    const read = () => withProfileAccount(scope, undefined, context => readSavedSecretReferenceInContext(context, ref));
    await expect(read()).resolves.toEqual({ ok: true, value: OLD_SECRET.encryptedValue.value, revision: 1 });
    const nextValue = 'updated-synthetic-value';
    await expect(withProfileAccount(scope, undefined, context =>
        updateSavedSecretResourceInContext(context, { resourceId: row.resourceId, nextValue })))
        .resolves.toMatchObject({ ok: true });
    await expect(read()).resolves.toEqual({ ok: true, value: nextValue, revision: 2 });
});

/** Built by the same 0.2 code, for the same recovery secret; the first value was sealed by a key this Account no longer has. */
const LOST_SECRET = { id: 'lost', name: 'Key from a lost device', kind: 'apiKey', createdAt: 1_700_000_000_000, updatedAt: 1_700_000_000_000,
    encryptedValue: { _isSecretValue: true, encryptedValue: { t: 'enc-v1', c: 'Di7Lr2PejSGtkLmsqbV6IJapO/Z5F43iNuyL0ktWEhSRqFjbwdAcDbtCoIY=' } } };
const READABLE = [{ ...OLD_SECRET, id: 'second', name: 'Second key', encryptedValue: { _isSecretValue: true, value: 'made-up-second' } },
    { ...OLD_SECRET, id: 'third', name: 'Third key', encryptedValue: { _isSecretValue: true, value: 'made-up-third' } }];
const THREE_STORED_BY_0_2 = {
    plain: { t: 'plain', v: { schemaVersion: 8, viewInline: false, secrets: [LOST_SECRET, ...READABLE] } },
    e2ee: { t: 'encrypted', c: [
        'oQHLPtB4uyfSkU04mntG6CupoFKJ6LZh31p8BFBoBPgx1GcVYYIKXv5645CMqWP7ox6I68aGzivshbPoBk1s80PGjhaSBS/LEbGRxH57Sa+E1e',
        'TCtq9+lTjbKxzml8fCY5MlYNBfAlney5+Gp0Ifkeh2F4+zaIoI86wNlospr3P2Wbq14E4MzdZ9iAwxG4rWV70H1G6OnlaVezOnWhmtp0lq1kaU',
        'D9tyUZKcvIuWAmDCYLR+l5FT6497x2uJDtvmR4SsJSXbBfZsWbYkEI1HCUcFHgNJvK0NUVetiWH/oF7Z/ehPe3FksH8hInAsy7aLonACj2c8eg',
        'puBzYUfF80HNNrcdCVXfn7dAse9DmrqhA0BspfDpEM03pUAB4HUjUSsocyDkA+YE+ybYn6pkeSvdQHik5FxicADAcTI4qHI0Q7w1j7T9R2nsiF',
        '0y8zLUqKmzaRrxrlsCBwsk6qFlfSMdMgPnh/L4Q0ig1iB+E3zj0LhkKNmcQXG5afl6YkPWWkgCwk7TLZL+kux2WKu5y2b035HW8g0p1F3IsH6E',
        'i+VhUC+Tf9fJ96zdD9j9RgjSZqDBH4aE8KXh+/0BDMmRUf/hJSx0OzxCeXrh18wvsbTWG1Ao0gC2divEpyo0rXVVNozXMFfQC2iJvJA20Pk+vk',
        '0n7QBBQV8lwBG9xcsU2cVFnFZQFUUt+9P9wDeYfokLzQa63INPJDeN6pnKpBqQNwVwteOYVWPgodLGQqbGPtHb4guAfxRYyZl48VcBTXJzXb1J',
        'NiNZWngYgzhOhzjPLseHAAMVr3Q+pHo7WK+LfSrOQ8HirajhUpURbmNFHcBqzEghVxcOVlBLy4G16twP7kvccOtP+hQOO/rcILDdER6/fop/76',
        'dnJY1eekVklL17w7YnFfjWT9bzWn97Ff6x6L3tcV9E5Pq5Dm1CsXKm4muuAHHSbT/x0b8BNlVr55sZVoocxWjD81NDM8+liyFXq/eoTT0JMIAz',
        '0/fxher/Sk7/+RnPtMZfAYZpVr/H0SqQTUbljOmXGeJhOjhC+hrmzkhh8soy8b/mWNh+VulZTjsLUQVQDKNFqjzVYVKUJFDCM5RTkJAJGFZgRJ',
        'OpXcpNQX8w5xrOWAJOn0mtSyDfePeHTzQ+mal+oKAg==',
    ].join('') },
} as const;

it.each(['plain', 'e2ee'] as const)('brings the others over and names the one it cannot open (%s)', async mode => {
    home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({}), storedSettings: THREE_STORED_BY_0_2[mode] });
    await openApp(mode);
    const screen = await openSecrets();
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('Second key');
        expect(screen.getTextContent()).toContain('Third key');
        expect(screen.findByTestId('saved-secret-older-unreadable:lost')).not.toBeNull();
    });
    expect(screen.getTextContent()).toContain(LOST_SECRET.name);
    expect(screen.getTextContent()).toContain('secrets.catalog.status.resource_corrupt');
    expect(home.resources).toHaveLength(2);
    expect(home.persistedRawSettings).toMatchObject({ secrets: [LOST_SECRET] });

    await refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    expect(requests(PROMOTE)).toBe(1);
    expect(screen.findByTestId('saved-secret-older-unreadable:lost')).not.toBeNull();
});
