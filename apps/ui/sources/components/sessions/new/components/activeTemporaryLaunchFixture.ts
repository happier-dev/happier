import { createRunnerActivationClient } from '@/sync/api/ephemeralRunner/runnerActivationClient';
import type { RunnerActivationProjectionV1 } from '@happier-dev/protocol/ephemeralRunner/projection';
import type { TemporaryComputerLaunchController } from '../hooks/useTemporaryComputerLaunch';

/** A temporary-computer launch whose pending activation owns the screen: the surface's real overlay producer. */
export function activeTemporaryLaunch(onLeave: () => void = () => undefined) {
    const projection: RunnerActivationProjectionV1 = {
        activationId: '00000000-0000-4000-8000-000000000001',
        homeServerIdentityId: 'srv_runner', creatorAccountId: 'creator', creatorTokenEpoch: 1,
        activationExpiresAt: null, workspace: { kind: 'choose_on_endpoint' },
        sessionId: 'session-1', machineId: 'machine-1', activationSigningPublicKey: 'A'.repeat(2_603),
        authoringCommitment: 'a'.repeat(43),
        artifact: { product: 'happier-runner', version: '0.3.0', target: 'linux-x64', sha256: 'a'.repeat(64) },
        endpointFactsRecipient: { mode: 'plain', creatorAccountId: 'creator' },
        draftId: 'draft-a', state: 'pending', closeReason: null, progressPhase: null,
        claim: null, endpointFacts: null, review: null, consent: null, readiness: null, materialization: null,
    };
    const client = createRunnerActivationClient(async () => Response.json(projection));
    const controlRef = { current: null as TemporaryComputerLaunchController | null };
    return {
        controlRef,
        launch: {
            input: {
                client, serverId: 'home-a', draftId: 'draft-a', existingPublicRef: null,
                prepareActivation: async () => { throw new Error('Unexpected activation creation'); },
                persistPublicRef: () => undefined,
                onMaterialized: () => undefined,
            },
            controlRef,
            scope: null,
            committedTarget: null,
            homeLabel: 'Home A',
            accountLabel: null,
            exportPackage: async () => undefined,
            onActiveChange: () => undefined,
            onLeave,
        },
    } as const;
}
