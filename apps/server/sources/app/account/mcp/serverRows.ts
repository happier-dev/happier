import {
    MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, McpServerCatalogContentV1Schema, StoredMcpServerCatalogContentV1Schema,
    MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1,
    listMcpServerCatalogSavedSecretRefsV1, isMcpServerCatalogStoredContentCompleteV1,
    assertMcpServerCatalogContentForModeV1, type StoredMcpServerCatalogContentV1,
    type McpServerCatalogContentV1, type McpServerCatalogRowMutationV1, type McpServerCatalogRowMutationResponseV1,
} from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { isDeepStrictEqual } from 'node:util';
import { markAccountChanged } from '@/app/changes/markAccountChanged';
import { validateSavedSecretResourceReferencesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { validateAccountSettingsVersionAtPublicationInTx } from '@/app/accountSettings/writeAccountSettingsInTx';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import type { Tx } from '@/storage/inTx';
import {
    mutateReservedAccountScopedKvRowInTx,
    projectEncryptedReservedAccountScopedKvWrite,
    readReservedAccountScopedKvRowInSnapshot,
    readReservedAccountScopedKvRowInTx,
    type ReservedAccountScopedKvRowDomain,
    type ReservedAccountScopedKvRowMutationInTxResult,
} from '@/app/kv/reservedAccountScopedKvRow';

export const mcpServerCatalogRowDomain: ReservedAccountScopedKvRowDomain<StoredMcpServerCatalogContentV1, McpServerCatalogContentV1> = {
    label: 'MCP server catalog',
    parseStoredEnvelope(value) {
        const parsed = StoredMcpServerCatalogContentV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    parseCandidateEnvelope(value) {
        const parsed = McpServerCatalogContentV1Schema.safeParse(value);
        return parsed.success ? parsed.data : null;
    },
    assertEnvelopeForMode: assertMcpServerCatalogContentForModeV1,
    readAccountScopedCiphertext: projectEncryptedReservedAccountScopedKvWrite(MCP_SERVER_CATALOG_ACCOUNT_CIPHER_KIND_V1),
};

export function markMcpServerCatalogRowChangedInTx(tx: Tx, input: Readonly<{ accountId: string; revision: number }>): ReturnType<typeof markAccountChanged> {
    return markAccountChanged(tx, { accountId: input.accountId, kind: 'account', entityId: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1,
        hint: { mcpServerCatalog: true, revision: input.revision } });
}

/** Stored contents remain intact until the authorized domain opener diagnoses every entry. */
export async function readMcpServerCatalogRowInTx(tx: Tx, input: Readonly<{ accountId: string }>) {
    const result = await readReservedAccountScopedKvRowInTx(tx, { ...input,
        physicalKey: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, domain: mcpServerCatalogRowDomain });
    return result.status === 'present'
        ? { status: 'present' as const, revision: result.revision, content: result.envelope }
        : result;
}

/** Standalone singleton read captures Account mode and stored catalog in one snapshot. */
export async function readMcpServerCatalogRowInSnapshot(tx: Tx, input: Readonly<{ accountId: string }>) {
    const result = await readReservedAccountScopedKvRowInSnapshot(tx, { ...input,
        physicalKey: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, domain: mcpServerCatalogRowDomain });
    return result.status === 'present'
        ? { status: 'present' as const, revision: result.revision, content: result.envelope }
        : result;
}

const invalidMcpCatalogReference = Symbol('invalid MCP catalog reference');

/** HTTP and SavedSecret composition both pass the parsed mutation from the canonical schema. */
export async function mutateMcpServerCatalogRowInTx(tx: Tx, input: Readonly<{
    accountId: string;
    mutation: McpServerCatalogRowMutationV1;
    authentication?: TeamOperationAuthenticationContext;
}>): Promise<Exclude<McpServerCatalogRowMutationResponseV1, { status: 'updated' }>
    | Extract<ReservedAccountScopedKvRowMutationInTxResult, { status: 'updated' }>> {
    const { accountId, mutation } = input;
    const initializing = mutation.expectedRevision === 'absent';
    const fence = initializing
        ? await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content', { includeSettingsVersion: true })
        : await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, 'content');
    if (fence.status === 'account_not_found') return { status: 'account-not-found' };
    if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent', reason: fence.reason };
    if (initializing) {
        // Initial admission reports a mode refusal before comparing Settings.
        if (mutation.content !== null) {
            try { assertMcpServerCatalogContentForModeV1(mutation.content, fence.account.currentness.encryptionMode); }
            catch { return { status: 'account-mode-mismatch' }; }
        }
        if (!('settingsVersion' in fence.account) || typeof fence.account.settingsVersion !== 'number') {
            throw new Error('MCP catalog initialization requires fenced Settings currentness');
        }
        if (fence.account.settingsVersion !== mutation.sourceSettingsVersion) {
            return { status: 'settings-conflict', revision: fence.account.settingsVersion };
        }
        validateAccountSettingsVersionAtPublicationInTx(tx, { accountId, expectedVersion: mutation.sourceSettingsVersion });
    }

    try {
        return await mutateReservedAccountScopedKvRowInTx(tx, { accountId,
            physicalKey: MCP_SERVER_CATALOG_ACCOUNT_KEY_V1, expectedRevision: mutation.expectedRevision,
            envelope: mutation.content, domain: mcpServerCatalogRowDomain,
            admission: {
                fence,
                async validateStoredEnvelope(stored) {
                    if (stored !== null && !isMcpServerCatalogStoredContentCompleteV1(stored)) return false;
                    const references = mutation.content?.t === 'plain'
                        ? [...new Set(listMcpServerCatalogSavedSecretRefsV1(mutation.content.v).map(reference => reference.secretId))]
                        : mutation.referencedSavedSecretIds;
                    if (mutation.content?.t === 'plain' && !isDeepStrictEqual([...references].sort(), [...new Set(mutation.referencedSavedSecretIds)].sort())) {
                        throw invalidMcpCatalogReference;
                    }
                    if (!(await validateSavedSecretResourceReferencesInTx(tx, {
                        accountId, authentication: input.authentication, references, allowPersonal: true,
                        savedSecretRevisions: mutation.savedSecretRevisions,
                    }))) throw invalidMcpCatalogReference;
                    return true;
                },
            },
            markChanged: ({ tx: changeTx, revision }) => markMcpServerCatalogRowChangedInTx(changeTx, { accountId, revision }),
        });
    } catch (error) {
        if (error === invalidMcpCatalogReference) return { status: 'invalid-reference' };
        throw error;
    }
}
