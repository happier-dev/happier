import type { AccountEncryptionMigrateSettingsHistoryDirective, AccountEncryptionMigrateSettingsHistoryInventoryPage } from '@happier-dev/protocol/account/encryptionMigrate';
import { sealAccountScopedBlobCiphertext, type AccountScopedContentCryptoMaterial, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { resealAccountSettingsSecrets } from '@happier-dev/protocol/crypto/settingsSecretStringsV1';
import type { RecoverySelectedResealHistory } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import { AccountSettingsStoredContentUnavailableError, openAccountSettingsStoredContent } from '@/sync/domains/settings/accountSettingsNormalization';
import { LocalSettingsSecretUnavailableError, unsealAccountSettingsSecretsForPlainStorage } from '@/sync/encryption/secretSettings';
import { HappyError } from '@/utils/errors/errors';

export type AccountEncryptionSettingsHistoryMigrationCandidate = AccountEncryptionMigrateSettingsHistoryInventoryPage['items'][number];

export function accountEncryptionSettingsHistoryUnavailable(): HappyError {
    return new HappyError('Failed to update encryption setting', false, {
        kind: 'config', code: 'migration_inventory_changed',
    });
}

export async function openSettingsSecretsForConversion<T>(input: T, params: Readonly<{
    material: AccountScopedContentCryptoMaterial;
    readHistory(): Promise<RecoverySelectedResealHistory | null>;
}>): Promise<T> {
    const { material } = params;
    try {
        return unsealAccountSettingsSecretsForPlainStorage(input, { material });
    } catch (error) {
        if (!(error instanceof LocalSettingsSecretUnavailableError)) throw error;
        const history = await params.readHistory();
        if (!history) throw error;
        return unsealAccountSettingsSecretsForPlainStorage(input, { material, history });
    }
}

export function sealSettingsForConversion(raw: Readonly<Record<string, unknown>>,
    target: Parameters<typeof resealAccountSettingsSecrets>[1],
): string {
    let payload = raw;
    if (target.writePolicy.writeRule === 'current') {
        const sealed = resealAccountSettingsSecrets(raw, target);
        if (!sealed.complete) throw new LocalSettingsSecretUnavailableError();
        payload = sealed.value;
    }
    return sealAccountScopedBlobCiphertext({ ...target, kind: 'account_settings', payload });
}

/** The current Settings builders also reseal raw snapshots, without effective-Settings normalization. */
export async function buildAccountEncryptionSettingsHistoryDirective(params: Readonly<{
    candidates: readonly AccountEncryptionSettingsHistoryMigrationCandidate[];
    target: Readonly<{ mode: 'plain'; material: AccountScopedContentCryptoMaterial; readHistory(): Promise<RecoverySelectedResealHistory | null> }>
        | Readonly<{ mode: 'e2ee'; material: AccountScopedContentCryptoMaterial; writePolicy: AdmittedAccountWritePolicy; randomBytes(length: number): Uint8Array }>;
}>): Promise<AccountEncryptionMigrateSettingsHistoryDirective | undefined> {
    if (params.candidates.length === 0) return undefined;
    const target = params.target;
    const sourceMode = target.mode === 'plain' ? 'e2ee' : 'plain';
    try {
        const items: AccountEncryptionMigrateSettingsHistoryDirective['items'] = [];
        for (const row of params.candidates) {
            if (row.encryptionMode !== sourceMode) throw accountEncryptionSettingsHistoryUnavailable();
            const open = (predecessorHistory?: RecoverySelectedResealHistory | null) => openAccountSettingsStoredContent({
                content: row.content, expectedMode: sourceMode, material: target.mode === 'plain' ? target.material : null,
                predecessorHistory,
            });
            let opened: ReturnType<typeof open>;
            try { opened = open(); }
            catch (error) {
                if (target.mode !== 'plain' || !(error instanceof AccountSettingsStoredContentUnavailableError)
                    || error.code !== 'account_settings_content_unreadable') throw error;
                const predecessor = await target.readHistory();
                if (!predecessor) throw error;
                opened = open(predecessor);
            }
            items.push({ version: row.version, expectedContent: row.content,
                content: opened.raw === null ? null : target.mode === 'plain'
                    ? { t: 'plain', v: await openSettingsSecretsForConversion(opened.raw, target) }
                    : { t: 'encrypted', c: sealSettingsForConversion(opened.raw, target) } });
        }
        return { items };
    } catch {
        // Content and crypto failure details must never enter the public Action result.
        throw accountEncryptionSettingsHistoryUnavailable();
    }
}
