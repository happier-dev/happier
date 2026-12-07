import type { Tx } from '@/storage/inTx';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { resolveConfiguredCanonicalServerUrl } from '@/app/serverUrls/effectiveServerUrls';

export type TermsAcceptanceContext =
    | 'signup'
    | 'hosted_secret_delegation'
    | 'always_on'
    | 'cloud_machine_or_provider'
    | 'backup_vault'
    | 'team_creation';

export function requiresHappierCloudTerms(env: NodeJS.ProcessEnv): boolean {
    return isHappierCloudServerUrl(resolveConfiguredCanonicalServerUrl(env) ?? '');
}

/** Record a deliberate confirmation once at the effect's owning transaction. */
export async function recordTermsAcceptanceInTx(tx: Tx, input: Readonly<{
    accountId: string;
    version: typeof HAPPIER_CLOUD_TERMS_VERSION;
    context: TermsAcceptanceContext;
    acceptedAt: Date;
}>): Promise<void> {
    await tx.accountLegalAcceptance.create({ data: {
        accountId: input.accountId,
        termsVersion: input.version,
        context: input.context,
        acceptedAt: input.acceptedAt,
    } });
    await tx.account.update({
        where: { id: input.accountId },
        data: { acceptedTermsVersion: input.version, acceptedTermsAt: input.acceptedAt },
    });
}
