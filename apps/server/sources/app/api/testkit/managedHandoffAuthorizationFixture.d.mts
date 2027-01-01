import type { SessionCurrentProjectionRecordV1 } from '@happier-dev/protocol';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';

export type ManagedHandoffSignedRead = Readonly<{
    machineId: string;
    effect: unknown;
    status: number;
    refusal: string | null;
}>;

export function withManagedHandoffAuthorizationServerFixture(
    input: Readonly<{
        actionId: 'session.handoff';
        requestId: string;
        installationMlDsa65PublicKey: Uint8Array;
        createSessionRecord(ids: Readonly<{ sessionId: string; machineId: string }>): SessionCurrentProjectionRecordV1;
    }>,
    run: (fixture: Readonly<{
        accountId: string;
        homeId: string;
        machineId: string;
        installationId: string;
        sessionId: string;
        target: Readonly<{ kind: 'machine'; machineId: string }>;
        destination: Readonly<{ machineId: string; installationId: string }>;
        managedId: string;
        envelope: ExternalActionExecutionAuthorizationV1;
        token: string;
        serverHttpBaseUrl: string;
        signedReads: readonly ManagedHandoffSignedRead[];
    }>) => Promise<void>,
): Promise<void>;
