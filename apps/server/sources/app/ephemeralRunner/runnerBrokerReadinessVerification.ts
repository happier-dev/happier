import { RunnerBrokerReadinessRequestV1Schema, verifyRunnerBrokerReadinessRequestV1, type RunnerBrokerReadinessRequestV1 } from '@happier-dev/protocol/ephemeralRunner/brokerReadinessRequestV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { RunnerActivationReviewV1Schema, type RunnerCredentialSelectionBindingV1 } from "@happier-dev/protocol/ephemeralRunner/review";
import { RunnerClaimV1Schema } from "@happier-dev/protocol/ephemeralRunner/endpoint";
import { verifyRunnerConsentV1 } from "@happier-dev/protocol/ephemeralRunner/consent";
import {
    verifyRunnerReadinessV1,
    type RunnerReadinessV1,
} from "@happier-dev/protocol/ephemeralRunner/readiness";
import type { AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';

import type { Tx } from "@/storage/inTx";
import { readRunnerActivationInvalidationReason, readRunnerCreatorCurrentnessInTx } from "./activationCurrentness";
import {
    RUNNER_ACTIVATION_BINDING_SELECT,
    runnerActivationBinding,
    type ActivationRow,
    type RunnerActivationBindingRow,
} from "./activationService";
import { readRunnerActivationAuthenticationEvidence } from "./activationAuthentication";
import { StoredRunnerCredentialSelectionV1Schema } from "./credentialSelectionRecord";

export type VerifiedRunnerBrokerReadinessCurrentness = Readonly<{
    request: RunnerBrokerReadinessRequestV1;
    creatorAccountId: string;
    resourceId: string;
    brokerMachineId: string;
    resourceRevision: number;
    credentialSelectionBinding: RunnerCredentialSelectionBindingV1;
    authenticationEvidence: readonly AuthTokenAuthenticationEvidenceV1[] | undefined;
}>;

/**
 * Revalidates the complete signed endpoint-readiness statement against the
 * immutable reviewed selection. Both readiness publication and final
 * materialization consume this owner so the latter cannot trust a stale or
 * partially corrupted persisted projection.
 */
export type RunnerReadinessVerificationRow = RunnerActivationBindingRow & Pick<
    ActivationRow,
    "claim" | "review" | "consent" | "credentialSelection"
>;

const RUNNER_BROKER_READINESS_SELECT = {
    ...RUNNER_ACTIVATION_BINDING_SELECT,
    state: true,
    closeReason: true,
    claim: true,
    review: true,
    consent: true,
    credentialSelection: true,
    authenticationEvidence: true,
} as const;

export type RunnerBrokerReadinessRow = Pick<ActivationRow, keyof typeof RUNNER_BROKER_READINESS_SELECT>;

export function verifyRunnerReadinessForActivation(
    row: RunnerReadinessVerificationRow,
    input: unknown,
): RunnerReadinessV1 | null {
    if (row.claim === null || row.review === null || row.consent === null) return null;
    const review = RunnerActivationReviewV1Schema.safeParse(row.review);
    const storedSelection = StoredRunnerCredentialSelectionV1Schema.safeParse(row.credentialSelection);
    if (
        !review.success
        || !storedSelection.success
        || !pluginJsonValuesEqual(storedSelection.data.binding, review.data.credentialSelectionBinding)
    ) return null;
    const readiness = verifyRunnerReadinessV1({
        readiness: input,
        claim: row.claim,
        expectedBinding: runnerActivationBinding(row),
        expectedLaunchManifestCommitment: review.data.launchManifestCommitment,
    });
    if (!readiness) return null;
    const installedAgentTargetKey = buildBackendTargetKeyV2(readiness.payload.installation.agentTarget);
    return installedAgentTargetKey === review.data.agentTargetKey
        && readiness.payload.brokerReadinessRequest.agentTargetKey === review.data.agentTargetKey
        && readiness.payload.brokerReadinessRequest.modelId === storedSelection.data.request.selection.modelId
        && pluginJsonValuesEqual(
            readiness.payload.credentialSelectionBinding,
            review.data.credentialSelectionBinding,
        )
        ? readiness
        : null;
}

/** Reads the activation and its creator in the caller's read snapshot. */
export async function readVerifiedRunnerBrokerReadinessInTx(
    tx: Tx,
    request: unknown,
): Promise<VerifiedRunnerBrokerReadinessCurrentness | null> {
    const parsed = RunnerBrokerReadinessRequestV1Schema.safeParse(request);
    if (!parsed.success) return null;
    const row = await tx.ephemeralRunnerActivation.findUnique({
        where: { id: parsed.data.activationId },
        select: RUNNER_BROKER_READINESS_SELECT,
    });
    if (!row || row.state !== "consented") return null;
    const current = await readRunnerCreatorCurrentnessInTx(tx, row.creatorAccountId);
    if (readRunnerActivationInvalidationReason(row, current) !== null) return null;
    return verifyRunnerBrokerReadinessForCurrentActivation(row, parsed.data);
}

/** Shared proof verification for a snapshot read or a locked and reconciled activation. */
export function verifyRunnerBrokerReadinessForCurrentActivation(
    row: RunnerBrokerReadinessRow,
    candidate: RunnerBrokerReadinessRequestV1,
): VerifiedRunnerBrokerReadinessCurrentness | null {
    if (row.state !== "consented" || candidate.activationId !== row.id) return null;
    const claim = RunnerClaimV1Schema.safeParse(row.claim);
    const review = RunnerActivationReviewV1Schema.safeParse(row.review);
    const storedSelection = StoredRunnerCredentialSelectionV1Schema.safeParse(row.credentialSelection);
    if (
        !claim.success
        || !review.success
        || !storedSelection.success
        || !pluginJsonValuesEqual(storedSelection.data.binding, review.data.credentialSelectionBinding)
        || row.consent === null
    ) return null;
    const consent = verifyRunnerConsentV1({
        consent: row.consent,
        claim: claim.data,
        expectedBinding: runnerActivationBinding(row),
        expectedLaunchManifestCommitment: review.data.launchManifestCommitment,
    });
    if (!consent) return null;
    if (
        candidate.agentTargetKey !== review.data.credentialSelectionBinding.application.agentTargetKey
        || candidate.modelId !== storedSelection.data.request.selection.modelId
        || candidate.protocol !== review.data.credentialSelectionBinding.application.protocol
    ) return null;
    const request = verifyRunnerBrokerReadinessRequestV1({
        request: candidate,
        claim: claim.data,
        expectedBinding: runnerActivationBinding(row),
        expectedFacts: {
            v: 1,
            kind: "provider_broker_readiness",
            homeServerIdentityId: row.homeServerIdentityId,
            activationId: row.id,
            launchManifestCommitment: review.data.launchManifestCommitment,
            resourceId: review.data.credentialSelectionBinding.resourceId,
            // The creator-reviewed target is the authority. A correctly dual-signed
            // Runner request must not be able to substitute another installed Agent.
            agentTargetKey: review.data.agentTargetKey,
            modelId: storedSelection.data.request.selection.modelId,
            protocol: review.data.credentialSelectionBinding.application.protocol,
            initiator: {
                installationId: claim.data.payload.installation.installationId,
                endpointId: candidate.initiator.endpointId,
            },
            target: {
                machineId: review.data.credentialSelectionBinding.brokerMachineId,
                endpointId: candidate.target.endpointId,
            },
        },
    });
    if (!request) return null;
    return {
        request,
        creatorAccountId: row.creatorAccountId,
        resourceId: review.data.credentialSelectionBinding.resourceId,
        brokerMachineId: review.data.credentialSelectionBinding.brokerMachineId,
        resourceRevision: review.data.credentialSelectionBinding.revision,
        credentialSelectionBinding: review.data.credentialSelectionBinding,
        authenticationEvidence: readRunnerActivationAuthenticationEvidence(row),
    };
}
