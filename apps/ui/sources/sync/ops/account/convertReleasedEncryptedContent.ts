import type { AccountReleasedContentConversionRequestV1 } from '@happier-dev/protocol/account/encryptionMigrate';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { readAccountE2eeCustody, type AuthCredentials } from '@/auth/storage/tokenStorage';
import { TODO_INDEX_KEY } from '@/sync/domains/todos/todoStoredContent';
import { assertAccountEncryptionMigrationScopeCurrent, type AccountEncryptionMigrationScope } from '@/sync/domains/settings/scope/accountSettingsScope';
import type { ServerFetch } from '@/sync/http/client';
import { buildAccountEncryptionTodosDirective } from './buildAccountEncryptionTodosDirective';
import { buildArtifactDirective } from './buildAccountEncryptionMigrationStorageDirectives';
import { fetchAccountEncryptionMigrationArtifactInventory } from './fetchAccountEncryptionMigrationArtifactInventory';
import { fetchAccountEncryptionMigrationKvInventory } from './fetchAccountEncryptionMigrationKvInventory';

/**
 * 0.2 stored Artifacts and To-dos under the Account key even in a Plain Account. This App opens them once with
 * the key the person chose to keep and stores them in the Plain form. What doesn't open stays as it is.
 */
export async function convertReleasedEncryptedContent(params: Readonly<{
    credentials: AuthCredentials;
    request: ServerFetch;
    scope: AccountEncryptionMigrationScope;
}>): Promise<boolean> {
    const { credentials, request, scope } = params;
    // The Home's word alone never makes this device disclose what its key protects.
    if (readAccountE2eeCustody(credentials) !== 'historical') return false;
    const [artifactRows, todoRows] = await Promise.all([
        fetchAccountEncryptionMigrationArtifactInventory({ credentials, request, scope, encryptionMode: 'e2ee', released: true }),
        fetchAccountEncryptionMigrationKvInventory({ namespace: 'todo', credentials, request, scope }),
    ]);
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    encryption.bindAccountMaterialCurrentness(scope.isCurrent);
    const artifacts: AccountReleasedContentConversionRequestV1['artifacts'] = [];
    const todos: AccountReleasedContentConversionRequestV1['todos'] = [];
    const conversion = { fromMode: 'e2ee', toMode: 'plain', sourceEncryption: encryption, targetEncryption: null, scope } as const;
    /** One item's failure is its own: it stays stored as it was. */
    const open = async <T,>(convert: () => Promise<T>): Promise<T | null> => {
        const opened = await convert().catch(() => null);
        assertAccountEncryptionMigrationScopeCurrent(scope);
        return opened;
    };
    try {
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
    const emptyBody = (): AccountReleasedContentConversionRequestV1 => ({ artifacts: [], todos: [] });
    const bodies: AccountReleasedContentConversionRequestV1[] = [];
    let body = emptyBody();
    let budget = createServerHttpRequestBodyItemBudgetV1(body);
    const bodyFor = (item: unknown): AccountReleasedContentConversionRequestV1 | null => {
        if (budget.tryAdmit(item)) return body;
        const nextBudget = createServerHttpRequestBodyItemBudgetV1(emptyBody());
        // One item that fits no request stays as it is, like one that doesn't open.
        if (!nextBudget.tryAdmit(item)) return null;
        bodies.push(body);
        body = emptyBody();
        budget = nextBudget;
        return body;
    };
    for (const item of artifacts) bodyFor(item)?.artifacts.push(item);
    for (const item of todos) bodyFor(item)?.todos.push(item);
    bodies.push(body);
    const filled = bodies.filter(value => value.artifacts.length + value.todos.length > 0);
    for (const value of filled) {
        assertAccountEncryptionMigrationScopeCurrent(scope);
        const response = await request('/v1/account/encryption/released-content', {
            method: 'POST',
            headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' },
            body: JSON.stringify(value),
        });
        if (!response.ok) throw new Error(`Released content could not be stored (${response.status})`);
    }
    return filled.length > 0;
}
