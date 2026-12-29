import type { Tx } from '@/storage/inTx';
import { HAPPIER_CLOUD_TERMS_VERSION, type HostedTermsAcceptance, type HostedTermsOptInContext } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { isHappierCloudDeployment } from '@/app/serverUrls/effectiveServerUrls';

export type TermsAcceptanceContext = 'signup' | HostedTermsOptInContext;

export class HostedTermsOptInRequiredError extends Error {
    constructor(readonly contexts: readonly HostedTermsOptInContext[]) {
        super('terms_acceptance_required');
        this.name = 'HostedTermsOptInRequiredError';
    }
}

export function requiresHappierCloudTerms(env: NodeJS.ProcessEnv): boolean {
    return isHappierCloudDeployment(env);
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
        select: { id: true },
    });
}

/** Require one recorded, context-specific click before the first hosted effect. */
export async function acceptHostedTermsOptInInTx(tx: Tx, input: Readonly<{
    accountId: string;
    context: Exclude<TermsAcceptanceContext, 'signup'>;
    additionalContexts?: readonly HostedTermsOptInContext[];
    acceptance?: HostedTermsAcceptance;
    env: NodeJS.ProcessEnv;
    validateOnly?: true;
}>): Promise<void> {
    if (!requiresHappierCloudTerms(input.env)) return;
    const recorded = await tx.accountLegalAcceptance.findFirst({
        where: { accountId: input.accountId, termsVersion: HAPPIER_CLOUD_TERMS_VERSION, context: input.context },
        select: { id: true },
    });
    if (recorded) return;
    if (input.acceptance?.version !== HAPPIER_CLOUD_TERMS_VERSION) {
        throw new HostedTermsOptInRequiredError([input.context, ...input.additionalContexts ?? []]);
    }
    if (input.validateOnly) return;
    await recordTermsAcceptanceInTx(tx, {
        accountId: input.accountId,
        version: HAPPIER_CLOUD_TERMS_VERSION,
        context: input.context,
        acceptedAt: new Date(),
    });
}
