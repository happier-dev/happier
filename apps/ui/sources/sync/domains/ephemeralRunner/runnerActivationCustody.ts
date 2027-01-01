import type { HomeConnectionDescriptorV1 } from '@happier-dev/protocol/auth/accountDirectory';
import { RunnerActivationBindingV1Schema, type RunnerActivationBindingV1 } from '@happier-dev/protocol/ephemeralRunner/activation';
import { RunnerActivationProjectionV1AnswerSchema, runnerActivationProjectionBindingV1 } from '@happier-dev/protocol/ephemeralRunner/projection';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { parseHappierRunnerActivationFileV1 } from '@happier-dev/protocol/ephemeralRunner/activationFile';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import {
    readRunnerActivationSigningKey,
    removeRunnerActivationKeyCustody,
    type RunnerActivationKeyCustody,
} from './runnerActivationKeyCustody';

export type RunnerActivationCustody = Readonly<{
    scope: ServerAccountScope;
    key: RunnerActivationKeyCustody;
    /** Locally accepted creation binding, never overwritten by a fetched projection. */
    binding: RunnerActivationBindingV1;
}>;

export async function readRunnerActivationExportFile(input: Readonly<{
    custody: RunnerActivationCustody;
    home: HomeConnectionDescriptorV1;
    projection: unknown;
}>) {
    const binding = RunnerActivationBindingV1Schema.safeParse(input.custody.binding);
    const projection = RunnerActivationProjectionV1AnswerSchema.safeParse(input.projection);
    if (!binding.success || !projection.success
        || input.custody.scope.accountId !== binding.data.creatorAccountId
        || input.custody.key.activationId !== binding.data.activationId
        || input.custody.key.activationSigningPublicKey !== binding.data.activationSigningPublicKey
        || input.home.homeServerIdentityId !== binding.data.homeServerIdentityId
        || createCanonicalJsonSigningInput(runnerActivationProjectionBindingV1(projection.data)) !== createCanonicalJsonSigningInput(binding.data)) {
        throw new Error('runner_activation_binding_mismatch');
    }
    if (projection.data.claim !== null) {
        const { verifyRunnerClaimV1 } = await import('@happier-dev/protocol/ephemeralRunner/runnerStatements');
        if (!verifyRunnerClaimV1({ claim: projection.data.claim, expectedBinding: binding.data })) {
            throw new Error('runner_activation_invalid_claim');
        }
        throw new Error('runner_activation_already_claimed');
    }
    if (projection.data.state === 'closed') {
        await removeRunnerActivationKeyCustody(input.custody.scope, input.custody.key);
        throw new Error('runner_activation_closed');
    }
    if (projection.data.state !== 'pending') throw new Error('runner_activation_export_unavailable');
    if (binding.data.activationExpiresAt !== null && binding.data.activationExpiresAt <= Date.now()) {
        throw new Error('runner_activation_expired');
    }
    const activationFile = parseHappierRunnerActivationFileV1({
        v: 1,
        home: input.home,
        activation: {
            id: binding.data.activationId,
            signingPrivateKeyBase64Url: await readRunnerActivationSigningKey(input.custody.scope, input.custody.key),
            creatorAccountId: binding.data.creatorAccountId,
            creatorTokenEpoch: binding.data.creatorTokenEpoch,
            activationExpiresAt: binding.data.activationExpiresAt,
            workspace: binding.data.workspace,
            sessionId: binding.data.sessionId,
            machineId: binding.data.machineId,
            authoringCommitment: binding.data.authoringCommitment,
            artifact: binding.data.artifact,
            endpointFactsRecipient: binding.data.endpointFactsRecipient,
        },
    });
    if (!activationFile) throw new Error('runner_package_invalid_activation');
    return activationFile;
}
