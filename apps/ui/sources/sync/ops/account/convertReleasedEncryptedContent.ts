import type { AccountReleasedContentConversionRequestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAccountScopedCryptoMaterialFromCredentials } from '@/sync/domains/connectedServices/resolveAccountScopedCryptoMaterialFromCredentials';
import { TODO_INDEX_KEY } from '@/sync/domains/todos/todoStoredContent';
import { assertAccountEncryptionMigrationScopeCurrent, type AccountEncryptionMigrationScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { ServerFetch } from '@/sync/http/client';
import { buildSessionOrganizationAccountEncryptionMigrationDirective } from '@/sync/ops/sessionOrganization/sessionOrganizationDisplayEnvelope';
import { buildAccountEncryptionTodosDirective } from './buildAccountEncryptionTodosDirective';
import { buildArtifactDirective } from './buildAccountEncryptionMigrationStorageDirectives';
import { fetchAccountEncryptionMigrationArtifactInventory } from './fetchAccountEncryptionMigrationArtifactInventory';
import { fetchAccountEncryptionMigrationKvInventory } from './fetchAccountEncryptionMigrationKvInventory';
import { fetchSessionOrganizationAccountEncryptionMigrationInventory } from './fetchSessionOrganizationAccountEncryptionMigrationInventory';

type DisplayValues = Required<NonNullable<AccountReleasedContentConversionRequestV1['sessionOrganization']>>;
type ConversionBody = AccountReleasedContentConversionRequestV1 & Readonly<{ sessionOrganization: DisplayValues }>;

/**
 * 0.2 stored Artifacts and To-dos under the Account key even in a Plain Account, and left folder and tag names
 * encrypted when a person turned encryption off. This App opens them once with the key the person chose to keep
 * and stores them in the Plain form. What doesn't open stays as it is.
 */
export async function convertReleasedEncryptedContent(params: Readonly<{
    credentials: AuthCredentials;
    request: ServerFetch;
    scope: AccountEncryptionMigrationScope;
}>): Promise<boolean> {
    const { credentials, request, scope } = params;
    // The Home's word alone never makes this device disclose what its key protects.
    if (readAccountE2eeCustody(credentials) !== 'historical') return false;
    const [artifactRows, todoRows, organization] = await Promise.all([
        fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'e2ee', released: true }),
        fetchAccountEncryptionMigrationKvInventory({ namespace: 'todo', credentials, request, scope }),
        // The Home answers for all display values together: one it can't read never holds up the other kinds.
        fetchSessionOrganizationAccountEncryptionMigrationInventory({ request }).catch(() => null),
    ]);
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    encryption.bindAccountMaterialCurrentness(scope.isCurrent);
    const artifacts: AccountReleasedContentConversionRequestV1['artifacts'] = [];
    const todos: AccountReleasedContentConversionRequestV1['todos'] = [];
    const displays: DisplayValues[] = [];
    const conversion = { fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null, scope } as const;
    /** One item's failure is its own: it stays stored as it was. */
    const open = async <T,>(convert: () => Promise<T>): Promise<T | null> => {
        const opened = await convert().catch(() => null);
        assertAccountEncryptionMigrationScopeCurrent(scope);
        return opened;
    };
    try {
        const noDisplays = { version: organization?.version ?? 0, folders: [], tags: [], labels: [] };
        for (const inventory of organization ? [
            ...organization.folders.map(row => ({ ...noDisplays, folders: [row] })),
            ...organization.tags.map(row => ({ ...noDisplays, tags: [row] })),
            ...organization.labels.map(row => ({ ...noDisplays, labels: [row] })),
            ...(organization.sessionAppearances ?? []).map(row => ({ ...noDisplays, sessionAppearances: [row] })),
        ] : []) {
            // A value written after the change is already Plain, which the builder refuses.
            const directive = await open(() => buildSessionOrganizationAccountEncryptionMigrationDirective({ inventory, toMode: 'plain',
                targetCredentials: null, sourceMaterial: resolveAccountScopedCryptoMaterialFromCredentials(credentials) }));
            if (directive?.action !== 'migrate') continue;
            const { folders, tags, labels, sessionAppearances = [] } = directive;
            displays.push({ folders, tags, labels, sessionAppearances });
        }
        for (const row of artifactRows) {
            const directive = await open(() => buildArtifactDirective({ ...conversion, rows: [row] }));
            if (directive?.action !== 'migrate') continue;
            for (const { artifactId, expectedHeaderVersion, expectedBodyVersion, expectedDataEncryptionKey, header, body } of directive.items) {
                artifacts.push({ artifactId, expectedHeaderVersion, expectedBodyVersion, expectedDataEncryptionKey, header, body });
            }
        }
        // The index goes last: while it is still encrypted, the Home asks again after an interruption.
        for (const row of [...todoRows].sort((left, right) => Number(left.key === TODO_INDEX_KEY) - Number(right.key === TODO_INDEX_KEY))) {
            if (row.resource) continue;
            const directive = await open(() => buildAccountEncryptionTodosDirective({ ...conversion, rows: [row],
                sourceRawEncryption: encryption, targetRawEncryption: null }));
            if (directive?.action !== 'migrate') continue;
            for (const { key, expectedVersion, value } of directive.items) todos.push({ key, expectedVersion, value });
        }
    } finally {
        encryption.retireAccountMaterial();
    }
    const emptyBody = (): ConversionBody => ({ artifacts: [], todos: [],
        sessionOrganization: { folders: [], tags: [], labels: [], sessionAppearances: [] } });
    const bodies: ConversionBody[] = [];
    let budget = createServerHttpRequestBodyItemBudgetV1(emptyBody());
    const bodyFor = (item: unknown): ConversionBody | null => {
        const current = bodies.at(-1);
        if (current && budget.tryAdmit(item)) return current;
        const nextBudget = createServerHttpRequestBodyItemBudgetV1(emptyBody());
        // One item that fits no request stays as it is, like one that doesn't open.
        if (!nextBudget.tryAdmit(item)) return null;
        const next = emptyBody();
        bodies.push(next);
        budget = nextBudget;
        return next;
    };
    for (const item of artifacts) bodyFor(item)?.artifacts.push(item);
    for (const item of displays) {
        const target = bodyFor(item)?.sessionOrganization;
        target?.folders.push(...item.folders);
        target?.tags.push(...item.tags);
        target?.labels.push(...item.labels);
        target?.sessionAppearances.push(...item.sessionAppearances);
    }
    for (const item of todos) bodyFor(item)?.todos.push(item);
    for (const value of bodies) {
        assertAccountEncryptionMigrationScopeCurrent(scope);
        const response = await request('/v1/account/encryption/released-content', {
            method: 'POST',
            headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(value),
        });
        if (!response.ok) throw new Error(`Released content could not be stored (${response.status})`);
    }
    return bodies.length > 0;
}
