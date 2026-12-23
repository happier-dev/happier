import type { AccountEncryptionMigrateExternalAuthProof, AccountEncryptionMigrateExternalAuthBindingDigestV1 } from '@happier-dev/protocol/account/encryptionMigrate';

import { buildHomeLoginEligibilityEnv, readHomeConfigSnapshotInTx } from "@/app/home/settings/homeSettings";
import type { Tx } from "@/storage/inTx";
import {
    consumeAccountEncryptionFirstKeyStepUpPendingInTx,
    consumeAccountPasswordEnrollmentStepUpPendingInTx,
    type AccountEncryptionFirstKeyStepUpConsumeResult,
} from "@/app/api/routes/connect/connectRoutes.oauthPending";
import {
    consumeMtlsFirstKeyStepUpClaimInTx,
    consumeMtlsPasswordEnrollmentStepUpClaimInTx,
} from "./providers/mtls/mtlsClaimCode";
import { isEffectiveHomeAuthMethodActionEnabledInTx } from "@/app/auth/methods/effectiveHomeAuthMethods";
import { readSignInPolicyGeneration } from "@/app/auth/signInPolicyGeneration";

async function readCurrentMtlsStepUpPolicyInTx(tx: Tx) {
    const generation = readSignInPolicyGeneration();
    const snapshot = await readHomeConfigSnapshotInTx(tx);
    const env = buildHomeLoginEligibilityEnv(snapshot, generation);
    const methodCurrent = await isEffectiveHomeAuthMethodActionEnabledInTx(tx, {
        env,
        homeGovernancePolicy: snapshot.homeGovernancePolicy,
        methodId: "mtls",
        actionId: "login",
        mode: "keyless",
    });
    return { env, methodCurrent };
}

export async function consumeAccountEncryptionFirstKeyExternalAuthProofInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        requestDigest:
            AccountEncryptionMigrateExternalAuthBindingDigestV1;
        externalAuthProof:
            AccountEncryptionMigrateExternalAuthProof;
    }>,
): Promise<AccountEncryptionFirstKeyStepUpConsumeResult> {
    if (params.externalAuthProof.provider === "mtls") {
        const { env, methodCurrent } = await readCurrentMtlsStepUpPolicyInTx(tx);
        return await consumeMtlsFirstKeyStepUpClaimInTx(
            tx,
            {
                accountId: params.accountId,
                pending: params.externalAuthProof.pending,
                proof: params.externalAuthProof.proof,
                requestDigest: params.requestDigest,
                methodCurrent,
                env,
            },
        );
    }
    return await consumeAccountEncryptionFirstKeyStepUpPendingInTx(
        tx,
        {
            accountId: params.accountId,
            provider: params.externalAuthProof.provider,
            pending: params.externalAuthProof.pending,
            proof: params.externalAuthProof.proof,
            requestDigest: params.requestDigest,
        },
    );
}

export async function consumeAccountPasswordEnrollmentExternalAuthProofInTx(
    tx: Tx,
    params: Readonly<{
        accountId: string;
        requestDigest: string;
        externalAuthProof: AccountEncryptionMigrateExternalAuthProof;
    }>,
): Promise<AccountEncryptionFirstKeyStepUpConsumeResult> {
    if (params.externalAuthProof.provider === "mtls") {
        const { env, methodCurrent } = await readCurrentMtlsStepUpPolicyInTx(tx);
        return await consumeMtlsPasswordEnrollmentStepUpClaimInTx(tx, {
            accountId: params.accountId,
            pending: params.externalAuthProof.pending,
            proof: params.externalAuthProof.proof,
            requestDigest: params.requestDigest,
            methodCurrent,
            env,
        });
    }
    return await consumeAccountPasswordEnrollmentStepUpPendingInTx(tx, {
        accountId: params.accountId,
        provider: params.externalAuthProof.provider,
        pending: params.externalAuthProof.pending,
        proof: params.externalAuthProof.proof,
        requestDigest: params.requestDigest,
    });
}
