import * as React from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { deriveSavedSecretImportResourceIdV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { settingsParse } from '@/sync/domains/settings/settings';
import { refreshSavedSecretCatalog, resetSavedSecretCatalogEngineForTests } from '@/sync/engine/settings/savedSecretCatalogEngine';
import { resetSavedSecretCatalogSnapshotsForTests } from '@/sync/store/settings/savedSecretCatalogSnapshot';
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

async function expectOneImportedCopy(mode: 'plain' | 'e2ee') {
    const rows = home!.resources.filter(row => 'resourceId' in row && row.entry.ref === importedRef());
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    if (!('resourceId' in row) || !row.storedContent) throw new Error('Expected the imported secret');
    expect(row.encryptionMode).toBe(mode);
    const key = row.recipientEnvelope && home!.encryption
        ? await home!.encryption.decryptEncryptionKey(row.recipientEnvelope.encryptedDataKey,
            { ...home!.scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive' }) : null;
    const stored = { resourceId: row.resourceId, storedContent: row.storedContent };
    expect(openSavedSecretResourceStoredContentV1(key ? { ...stored, mode: 'e2ee', resourceDataKey: key } : { ...stored, mode: 'plain' }))
        .toMatchObject({ name: OLD_SECRET.name, kind: 'apiKey', value: OLD_SECRET.encryptedValue.value });
    expect(home!.persistedRawSettings).toMatchObject({ secrets: [] });
}

it.each([
    { mode: 'plain', alsoNew: false }, { mode: 'e2ee', alsoNew: false },
    { mode: 'plain', alsoNew: true }, { mode: 'e2ee', alsoNew: true },
] as const)('lists the secret a 0.2 device saved when Secrets opens first ($mode, beside a new one: $alsoNew)', async ({ mode, alsoNew }) => {
    home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({}), storedSettings: STORED_BY_0_2[mode] });
    const added = alsoNew ? (await home.addOwnerResource(mode, 'new-secret')).entry : null;
    const screen = await openSecrets();

    await vi.waitFor(() => expect(screen.getTextContent()).toContain(OLD_SECRET.name));
    if (added) expect(screen.getTextContent()).toContain(added.name!);
    await expectOneImportedCopy(mode);
    expect(home.resources).toHaveLength(alsoNew ? 2 : 1);

    // Once is enough: later reads of the list neither import again nor ask for a value.
    const promotions = requests(PROMOTE); const materials = requests(MATERIALS);
    expect(promotions).toBe(1);
    await refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    expect(requests(PROMOTE)).toBe(promotions);
    expect(requests(MATERIALS)).toBe(materials);
});

it('asks for no value and starts no import when nothing old is left', async () => {
    home = await createSecretSettingsTestHarness({ settings: settingsParse({ secrets: [] }) });
    const { entry } = await home.addOwnerResource();
    const screen = await openSecrets();
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(entry.name!));
    expect(requests(MATERIALS)).toBe(0);
    expect(requests(PROMOTE)).toBe(0);
});

it.each(['plain', 'e2ee'] as const)('keeps one copy when another device imports the same secret first (%s)', async mode => {
    let raced = false;
    home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({}), storedSettings: STORED_BY_0_2[mode],
        handleRequest: async (path, init) => {
            if (path !== PROMOTE || raced) return null;
            raced = true;
            // The other device's import commits while this one is on its way; the Home then refuses the second.
            const first = await home!.request(`https://other-device.test${PROMOTE}`, init);
            expect(first.status).toBe(200);
            return null;
        } });
    const screen = await openSecrets();
    await vi.waitFor(() => expect(raced).toBe(true));
    await refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(OLD_SECRET.name));
    await expectOneImportedCopy(mode);
    expect(home.resources).toHaveLength(1);
});

it.each(['plain', 'e2ee'] as const)('says the old secrets are on their way, never that there are none (%s)', async mode => {
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    home = await createSecretSettingsTestHarness({ mode, settings: settingsParse({}), storedSettings: STORED_BY_0_2[mode],
        handleRequest: async path => { if (path === PROMOTE) await held; return null; } });
    const claimedEmpty: boolean[] = [];
    const stopWatching = home.subscribe(() => { claimedEmpty.push(Boolean(screen?.findByTestId('saved-secret:empty'))); });
    let screen: Awaited<ReturnType<typeof openSecrets>> | undefined;
    screen = await openSecrets();
    await vi.waitFor(() => expect(requests(PROMOTE)).toBe(1));
    expect(screen.findByTestId('saved-secret-older-importing')).not.toBeNull();
    expect(screen.findByTestId('saved-secret:empty')).toBeNull();
    // A reread while the import runs waits for the same import instead of starting a second one.
    const reread = refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    release();
    await reread;
    await vi.waitFor(() => expect(screen!.getTextContent()).toContain(OLD_SECRET.name));
    await vi.waitFor(() => expect(screen!.findByTestId('saved-secret-older-importing')).toBeNull());
    stopWatching();
    expect(claimedEmpty).not.toContain(true);
    expect(requests(PROMOTE)).toBe(1);
    await expectOneImportedCopy(mode);
});

it.each(['refused', 'offline'] as const)('says the old secrets are still there when the import is %s, and brings them over on retry', async failure => {
    let failing = true;
    home = await createSecretSettingsTestHarness({ settings: settingsParse({}), storedSettings: STORED_BY_0_2.plain,
        handleRequest: async path => {
            if (!failing || path !== PROMOTE) return null;
            if (failure === 'offline') throw new TypeError('Failed to fetch');
            return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
        } });
    const screen = await openSecrets();
    await vi.waitFor(() => expect(screen.findByTestId('saved-secret-older-failed')).not.toBeNull());
    expect(screen.getTextContent()).toContain('secretsSettings.olderImportFailed');
    expect(screen.findByTestId('saved-secret:empty')).toBeNull();
    expect(home.persistedRawSettings).toMatchObject({ secrets: [OLD_SECRET] });
    expect(home.resources).toHaveLength(0);
    failing = false;
    await screen.pressByTestIdAsync('saved-secret-older-retry');
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(OLD_SECRET.name));
    expect(screen.findByTestId('saved-secret-older-failed')).toBeNull();
    await expectOneImportedCopy('plain');
});

it('keeps the old copy and sends nothing when this device cannot open the copy it just sealed', async () => {
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: settingsParse({}), storedSettings: STORED_BY_0_2.e2ee });
    // No real key state seals for an Account and then fails to open for it, so the failure is placed at that one step.
    const { Encryption } = await import('@/sync/encryption/encryption');
    const reopen = vi.spyOn(Encryption.prototype, 'decryptEncryptionKey').mockResolvedValue(null);
    try {
        const screen = await openSecrets();
        await vi.waitFor(() => expect(screen.findByTestId('saved-secret-older-failed')).not.toBeNull());
        expect(requests(PROMOTE)).toBe(0);
        expect(home.persistedRawSettings.secrets).toHaveLength(1);
    } finally { reopen.mockRestore(); }
});

it('offers the old secret in the New Session secret dialog when that opens first', async () => {
    home = await createSecretSettingsTestHarness({ mode: 'e2ee', settings: settingsParse({}), storedSettings: STORED_BY_0_2.e2ee });
    const { SecretRequirementModal } = await import('@/components/secrets/requirements');
    const screen = await renderScreen(<SecretRequirementModal profile={{ id: 'old-profile', name: 'Old profile' }}
        secretEnvVarName="OLD_API_KEY" machineId={null} defaultSecretId={null} accountScope={home.scope}
        onResolve={vi.fn()} onClose={vi.fn()} />);
    await vi.waitFor(() => expect(home!.promotions).toHaveLength(1));
    await vi.waitFor(() => expect(screen.getTextContent()).toContain(OLD_SECRET.name));
    await expectOneImportedCopy('e2ee');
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
    const screen = await openSecrets();
    await vi.waitFor(() => {
        expect(screen.getTextContent()).toContain('Second key');
        expect(screen.getTextContent()).toContain('Third key');
        expect(screen.findByTestId('saved-secret-older-unreadable:lost')).not.toBeNull();
    });
    expect(screen.getTextContent()).toContain(LOST_SECRET.name);
    expect(screen.getTextContent()).toContain('secrets.catalog.status.resource_corrupt');
    expect(screen.findByTestId('saved-secret-older-failed')).toBeNull();
    expect(screen.findByTestId('saved-secret-older-importing')).toBeNull();
    expect(home.resources).toHaveLength(2);
    expect(home.persistedRawSettings).toMatchObject({ secrets: [LOST_SECRET] });

    // The one left behind is known: opening the list again starts nothing.
    const before = home.request.mock.calls.length;
    await refreshSavedSecretCatalog(home.scope, { includeMaterial: false });
    expect(requests(PROMOTE)).toBe(2);
    expect(requests(MATERIALS)).toBe(home.request.mock.calls.slice(0, before)
        .filter(([url]) => new URL(String(url)).pathname === MATERIALS).length);
    expect(screen.findByTestId('saved-secret-older-unreadable:lost')).not.toBeNull();
});
