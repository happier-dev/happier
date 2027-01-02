import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { RpcHandlerContext, RpcLocalActionContext } from '@/api/rpc/types';
import type { StoredCredentials } from '@/persistence';
import type { RequesterWorkAttributionV1 } from '@/daemon/lifecycle/requesterWorkAttribution';
import { matchesAccountKeyProofV1, verifyScopedWorkProofsV1, type ScopedWorkProofV1 } from '@happier-dev/protocol/crypto/accountKeyProofV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createAccountKeyProofRequiredFailure } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { readHostReviewedChildOriginalAuthorizationV1 } from '@happier-dev/protocol/actions/executor/deploymentRoleChild';
import type { ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionOperationAddressV1Schema } from '@happier-dev/protocol/actions/operations/addressV1';

/** Produced only by the original Action ingress after its complete root/effect
 * verification. An authorization object copied from another context is not proof. */
export type VerifiedExternalActionRequester = Readonly<{
    authorization: ExternalActionExecutionAuthorizationV1;
    isCurrent: () => Promise<boolean>;
    /** This one request's installation check without its caller's connection: what an admitted operation goes on with. */
    isInstallationCurrent?: () => boolean;
    /** The daemon opened this retained transcript request with its Session key. */
    retainedSessionKeyOpened?: true;
    /** A Full terminal request naming this guest's retained Review Run in this Session. */
    admittedReviewRound?: NonNullable<RpcLocalActionContext['admittedReviewRound']>;
    scopedWorkProof?: ScopedWorkProofV1;
    guestWorkKey?: string;
    /** Original Deploy input opened by the scoped token ingress on this installation. */
    openedCiDeploymentRoot?: unknown;
    /** Exact Stop address opened and bound to this installation at ingress. */
    openedOperationCancelAddress?: ReturnType<typeof ActionOperationAddressV1Schema.parse>;
    /** The owner's share record doesn't name this person. It only narrows what the operation owner answers. */
    ownerShareUnlisted?: true;
}>;

const verifiedOriginalRequester = Symbol('verifiedOriginalActionRequester');
type VerifiedRequesterAuthorization = ExternalActionExecutionAuthorizationV1 & {
    [verifiedOriginalRequester]?: VerifiedExternalActionRequester;
};

/** Keep the ingress proof with its incumbent authorization when approval replay
 * rebuilds the Action context. Neither JSON nor a requester projection can mint it. */
export function retainVerifiedExternalActionRequester(
    proof: VerifiedExternalActionRequester,
): ExternalActionExecutionAuthorizationV1 {
    const authorization: ExternalActionExecutionAuthorizationV1 = { ...proof.authorization };
    for (const key of Reflect.ownKeys(proof.authorization)) {
        if (key === verifiedOriginalRequester) continue;
        const descriptor = Object.getOwnPropertyDescriptor(proof.authorization, key);
        if (descriptor) Object.defineProperty(authorization, key, descriptor);
    }
    Object.defineProperty(authorization, verifiedOriginalRequester, {
        value: { ...proof, authorization } satisfies VerifiedExternalActionRequester,
        enumerable: false,
    });
    return Object.freeze(authorization);
}

/** An admitted operation outlives the connection that asked for it. The same request and person stay its requester
 * until the installation retires or the operation is stopped. */
export function retainOperationRequester(
    retained: ExternalActionExecutionAuthorizationV1,
    admitted: ExternalActionExecutionAuthorizationV1,
    signal: AbortSignal,
): ExternalActionExecutionAuthorizationV1 {
    const proof = readRetainedVerifiedExternalActionRequester(admitted);
    const isInstallationCurrent = proof?.isInstallationCurrent;
    return proof && isInstallationCurrent ? retainVerifiedExternalActionRequester({ ...proof, authorization: retained,
        isCurrent: async () => !signal.aborted && isInstallationCurrent() }) : retained;
}

/** Read only the self-bound host proof retained by its original ingress owner. */
export function readRetainedVerifiedExternalActionRequester(
    authorization?: ExternalActionExecutionAuthorizationV1,
): VerifiedExternalActionRequester | undefined {
    const proof = (authorization as VerifiedRequesterAuthorization | undefined)?.[verifiedOriginalRequester];
    return proof?.authorization === authorization ? proof : undefined;
}

/** Rebinding private Account ports wraps the same verified ingress in a new authorization, with a copied binding.
 * The check made for that one request tells it apart from every other request. */
export function isSameRetainedVerifiedExternalActionRequester(
    received: ExternalActionExecutionAuthorizationV1 | undefined,
    current: ExternalActionExecutionAuthorizationV1,
): boolean {
    const receivedProof = readRetainedVerifiedExternalActionRequester(received);
    const currentProof = readRetainedVerifiedExternalActionRequester(current);
    return receivedProof !== undefined && currentProof !== undefined
        && (receivedProof.isInstallationCurrent ?? receivedProof.isCurrent) === (currentProof.isInstallationCurrent ?? currentProof.isCurrent)
        && receivedProof.authorization.token === currentProof.authorization.token
        && sameStrictJsonValue(receivedProof.authorization.binding, currentProof.authorization.binding);
}

/** Read the original ingress proof of a reviewed child through its issuer. */
export function readContextRetainedVerifiedExternalActionRequester(
    context: ActionExecutorContext | undefined,
): VerifiedExternalActionRequester | undefined {
    return readRetainedVerifiedExternalActionRequester(context?.externalActionExecutionAuthorization)
        ?? readRetainedVerifiedExternalActionRequester(readHostReviewedChildOriginalAuthorizationV1(context));
}

type ScopedWorkIngress = Pick<RpcHandlerContext, 'callerInputAuthorization' | 'machineAdmission'
    | 'admittedHostWorkflowRequester' | 'localActionContext' | 'requesterSessionBootstrap'>
    & Pick<ActionExecutorContext, 'externalActionExecutionAuthorization' | 'runtimeRunId' | 'authority'>
    & Pick<NonNullable<RpcHandlerContext['localActionContext']>, 'executionRunWorkflowRunId'>;

type WorkflowRunBootstrap = Readonly<{
    credentials: Pick<StoredCredentials, 'heldWorkflowRun' | 'pressedWorkflowRun'>;
    attribution: RequesterWorkAttributionV1;
    homeServerIdentityId?: string;
    reviewAuthorization?: ExternalActionExecutionAuthorizationV1;
}>;

const claimedWorkflowBootstrap = Symbol('claimedWorkflowBootstrap');
type WorkflowRequesterAdmission = NonNullable<RpcHandlerContext['admittedHostWorkflowRequester']>;
type ClaimedWorkflowRequester = WorkflowRequesterAdmission & {
    [claimedWorkflowBootstrap]?: WorkflowRunBootstrap & { runId: string };
};

/** Carry the claim's Run material on the daemon's private admission. */
export function bindClaimedWorkflowBootstrap(
    admission: WorkflowRequesterAdmission,
    runId: string,
    bootstrap: WorkflowRunBootstrap,
): WorkflowRequesterAdmission {
    const bound: ClaimedWorkflowRequester = { ...admission };
    Object.defineProperty(bound, claimedWorkflowBootstrap, { value: { ...bootstrap, runId } });
    return bound;
}

export function readClaimedWorkflowBootstrap(
    context: Pick<ScopedWorkIngress, 'admittedHostWorkflowRequester'> | undefined,
    runId: string | undefined,
): WorkflowRunBootstrap | undefined {
    const claimed = (context?.admittedHostWorkflowRequester as ClaimedWorkflowRequester | undefined)?.[claimedWorkflowBootstrap];
    return claimed && claimed.runId === runId ? claimed : undefined;
}

type ClaimedWorkflowWorkProof = Readonly<{ key: string | undefined }>;
export type DetachedWorkProof = ScopedWorkProofV1 | ClaimedWorkflowWorkProof;

export function matchesScopedWorkProof(
    key: string, proof: DetachedWorkProof | null, checkedKeys?: Map<string, boolean>,
): boolean {
    if (!proof) return false;
    if ('key' in proof) return proof.key !== undefined && matchesAccountKeyProofV1(proof.key, key);
    const checked = checkedKeys?.get(key);
    if (checked !== undefined) return checked;
    const bytes = decodeBase64(key);
    try {
        const match = verifyScopedWorkProofsV1({ ...proof, key: bytes });
        checkedKeys?.set(key, match);
        return match;
    } finally {
        bytes.fill(0);
    }
}

export function createRunSignInRequiredFailure() {
    return { ...createAccountKeyProofRequiredFailure(), error: "This Run needs your own sign-in." };
}

export function readClaimedWorkflowWorkProof(context?: ScopedWorkIngress): ClaimedWorkflowWorkProof | undefined {
    const runId = context?.localActionContext?.executionRunWorkflowRunId ?? context?.executionRunWorkflowRunId;
    if (!context?.admittedHostWorkflowRequester || !runId) return undefined;
    const workflow = readClaimedWorkflowBootstrap(context, runId) ?? context.requesterSessionBootstrap;
    const held = workflow?.credentials.heldWorkflowRun;
    return { key: held?.runId === runId ? held.birth.guestWorkKey : undefined };
}

export function readScopedWorkIngress(context?: ScopedWorkIngress): VerifiedExternalActionRequester | undefined {
    return readRetainedVerifiedExternalActionRequester(context?.callerInputAuthorization)
        ?? readContextRetainedVerifiedExternalActionRequester(context)
        ?? readContextRetainedVerifiedExternalActionRequester(context?.localActionContext);
}

/** Undefined denotes a local or already admitted call. Null is a remote request without proof. */
export function readDetachedWorkProof(sessionId: string | null, context?: ScopedWorkIngress, runId?: string): DetachedWorkProof | null | undefined {
    if (sessionId !== null || !context) return undefined;
    const workflow = readClaimedWorkflowWorkProof(context);
    if (workflow) return workflow;
    const ingress = readScopedWorkIngress(context);
    const admittedRun = context.localActionContext ?? context;
    if ((runId !== undefined && admittedRun.runtimeRunId === runId
            && admittedRun.authority === 'account_automation')
        || (!context.machineAdmission && !ingress)) return undefined;
    return ingress?.scopedWorkProof ?? null;
}
