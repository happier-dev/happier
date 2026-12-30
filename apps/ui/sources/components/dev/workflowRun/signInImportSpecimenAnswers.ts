import { SavedSecretCatalogEntryV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { BrowserProfileLoginsImportV1Schema, type BrowserProfileLoginsImportResultV1 } from '@happier-dev/protocol/browser/profile/v1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';

import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { installDemoDispatchSlots } from '@/sync/runtime/demoDispatchSlots';
import { applySavedSecretCatalogPage } from '@/sync/store/settings/savedSecretCatalogSnapshot';

const SOURCES = {
    sources: [{ browser: 'chromium', profileId: 'Default', label: 'Chrome · Work' }, { browser: 'firefox', profileId: 'default', label: 'Personal' }],
    unsupported: [],
};
const passkey = (id: string, name: string) => SavedSecretCatalogEntryV1Schema.parse({
    ref: formatSharedSavedSecretRefV1(id), source: 'shared_resource', relationship: 'owner', name, kind: 'other', storage: { kind: 'passkey' },
    encryptionMode: 'plain', ownerAccountId: 'specimen', revision: 1, materialStatus: 'ready',
    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
});
/** Chrome gives its sign-ins, with one it can't open; Firefox is still open there, so its import fails. */
function importResult(input: unknown): BrowserProfileLoginsImportResultV1 {
    const request = BrowserProfileLoginsImportV1Schema.parse(input);
    if (request.kind === 'passkeys') return { status: 'completed', records: [{ domain: 'localhost', name: 'ledger-dev', status: 'imported' }] };
    if (request.source?.browser === 'firefox') return { status: 'unavailable', code: 'source_locked' };
    return { status: 'completed', records: [{ domain: 'localhost', name: 'session', status: 'imported' }, { domain: 'localhost', name: 'csrf', status: 'imported' },
        { domain: 'accounts.example.com', name: 'SID', status: 'skipped', code: 'app_bound_encryption' }] };
}

/** What the sign-in import would read on the specimen's computer; nothing leaves the page. Returns the end of these answers. */
export async function answerSignInImport(scope: ServerAccountScope, machineId: string): Promise<() => void> {
    const machine = createMachineFixture({ id: machineId, active: true, activeAt: Date.now(), presenceProtocolVersion: 1, metadata: createMachineMetadataFixture({ displayName: 'MacBook Pro' }) });
    await publishMachineInventoryForTest(scope, [machine]);
    applySavedSecretCatalogPage({ scope, entries: [passkey('ledger-dev', 'ledger-dev'), passkey('ledger-accountant', 'ledger-accountant')], observedAt: Date.now() });
    return installDemoDispatchSlots(
        async (actionId, input) => actionId === 'browser.profile.logins.import' ? { ok: true, result: importResult(input) } : { ok: false, errorCode: 'unsupported_action', error: 'unsupported_action' },
        async request => {
            if (request.method === RPC_METHODS.DAEMON_BROWSER_PROFILE_LOGIN_SOURCES) return SOURCES;
            throw new Error('server_unreachable');
        },
    );
}
