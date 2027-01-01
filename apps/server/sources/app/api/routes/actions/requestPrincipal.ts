import type { FastifyRequest } from 'fastify';
import { isAccountApiTokenApprovalProfileActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { projectExternalActionSessionPluginChildV1, readExternalActionPatAdmissionSurfaceV1, type ExternalActionServerPrincipalV1, type ExternalActionExecutionAuthorizationBindingV1, type ExternalActionRequestEnvelope } from '@happier-dev/protocol/actions/externalActionApi';
import { ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { findActionSpec, isPluginProvenanceOnlyActionId } from '@happier-dev/protocol/actions/actionSpecs';
import { isSignedRootActionSpec } from '@happier-dev/protocol/actions/actionSpecNormalization';
import { resolveCredentialActionAdmissionV1 } from '@happier-dev/protocol/actions/decisionAuthority';
import { isOriginalAccountExecutionAction, isOriginalTerminalExecutionAction, isPressedWorkflowReviewSettlement, readExternalActionSessionProposalSurface } from '@/app/auth/externalActionExecutionAuthorization';

export function readExternalActionRequestPrincipal(
    request: FastifyRequest,
    actionId: string,
    origin?: Pick<ExternalActionExecutionAuthorizationBindingV1, 'sessionActionOrigin' | 'sessionActionSource' | 'workflowActionOrigin'>
        & Readonly<{ envelope?: ExternalActionRequestEnvelope }>,
): ExternalActionServerPrincipalV1 | 'present_user_required' | null {
    const pluginInvocation = origin?.envelope?.pluginInvocation;
    // This claim only narrows an original Account root. The signed envelope
    // digest retains it; the exact receiving daemon derives plugin authority.
    // A Session's own plugin child (bound below by Home at issuance) proposes through the Session proof.
    const sessionPluginChild = !origin?.workflowActionOrigin && projectExternalActionSessionPluginChildV1({
        actionId, envelope: origin?.envelope, sessionActionOrigin: origin?.sessionActionOrigin }) !== undefined;
    if ((pluginInvocation || isPluginProvenanceOnlyActionId(actionId)) && !sessionPluginChild
        && (request.authTokenKind !== 'account' || origin?.sessionActionOrigin || origin?.workflowActionOrigin)) return null;
    if (isPluginProvenanceOnlyActionId(actionId)
        && (!pluginInvocation || origin?.envelope?.target?.kind !== 'machine')) return null;
    // The authenticator has already verified the signature and current epoch.
    // Legacy paired credentials may propose only through the installed Session
    // proof below; they never acquire original headless execution authority.
    const pressedRun = request.restrictedMachineRunAdmission?.pressedRun;
    const retainedAuthentication = pressedRun?.kind === 'pressed' && 'authentication' in pressedRun.binding
        ? pressedRun.binding.authentication : undefined;
    const tokenEpoch = retainedAuthentication?.tokenEpoch ?? request.authTokenEpoch;
    const authenticationEvidence = retainedAuthentication?.evidence ?? request.authTokenAuthenticationEvidence;
    const credentialProvenanceAvailable = retainedAuthentication !== undefined || request.authTokenLegacy === false
        || request.authTokenLegacy === true && readExternalActionSessionProposalSurface(origin) !== undefined;
    // A cold computer starts a step of the Run it holds the way that person's CLI does: as their automation, never as the person.
    const authTokenKind = request.restrictedMachineRunAdmission?.route === 'started' ? 'terminal' : request.authTokenKind;
    if ((authTokenKind === 'terminal' || authTokenKind === 'account') && credentialProvenanceAvailable
        && tokenEpoch !== undefined
        && (request.authAuthority === 'account_automation' || request.authAuthority === 'present_user')) {
        // Review settlement is a private step of the guest's admitted Run.
        const pressedReviewSettlement = authTokenKind === 'terminal'
            && isPressedWorkflowReviewSettlement(actionId, pressedRun?.kind === 'pressed');
        const spec = findActionSpec(actionId);
        if (spec && (pressedReviewSettlement || isSignedRootActionSpec(spec))) {
            const admission = resolveCredentialActionAdmissionV1({ spec,
                authority: authTokenKind === 'terminal' || request.authTokenLegacy === true
                    ? 'account_automation' : request.authAuthority,
                grant: null, surface: readExternalActionSessionProposalSurface(origin) });
            // Authentication succeeded; preserve the policy owner's refusal before
            // placement eligibility combines it with other provenance requirements.
            if (!admission.ok) return admission.errorCode;
            if (authTokenKind === 'terminal' && (pressedReviewSettlement || isOriginalTerminalExecutionAction(actionId, origin))) {
                // Managed FIN issuance still requires its installed source proof below;
                // this is credential authentication, not a native Action admission.
                // Current terminal policy may allow human local operations, but this
                // unattended signed continuation retains the token's automation floor.
                return { accountId: request.userId, authority: 'account_automation', authentication: {
                    kind: 'terminal', tokenEpoch,
                    ...(authenticationEvidence ? { evidence: [...authenticationEvidence] } : {}),
                } };
            }
            if (authTokenKind === 'account' && isOriginalAccountExecutionAction(actionId, origin)) {
                return { accountId: request.userId, authority: request.authTokenLegacy === true ? 'account_automation' : request.authAuthority, authentication: {
                    kind: 'account', tokenEpoch,
                    ...(authenticationEvidence ? { evidence: [...authenticationEvidence] } : {}),
                } };
            }
        }
    }
    const verified = request.apiTokenPrincipal;
    if (
        request.authTokenKind !== "api_token"
        || request.authAuthority !== "account_automation"
        || !verified
        || verified.authority !== "account_automation"
        || verified.accountId !== request.userId
    ) {
        return null;
    }
    // Known API-token Actions consume the stricter public catalog. Unknown IDs
    // retain the opaque relay for a newer daemon to classify; signed Account
    // roots above intentionally retain their separate signed-root admission.
    const knownSpec = findActionSpec(actionId);
    if (knownSpec && (knownSpec.serverTransport?.path === ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1
        || isAccountApiTokenApprovalProfileActionIdV1(knownSpec.id))) {
        const admission = resolveCredentialActionAdmissionV1({
            spec: knownSpec, authority: verified.authority, grant: verified.grant, surface: 'api', hasExternalCredential: true,
        });
        if (!admission.ok) return admission.errorCode;
    }
    if (knownSpec !== undefined && (!isSignedRootActionSpec(knownSpec) || knownSpec.surfaces.api !== true)) return null;
    return {
        accountId: verified.accountId,
        principalId: verified.principalId,
        credentialId: verified.credentialId,
        ...(verified.parentTokenId === null ? {} : { parentTokenId: verified.parentTokenId }),
        grant: verified.grant,
        authority: verified.authority,
        ...(origin?.envelope ? { patSurface: readExternalActionPatAdmissionSurfaceV1(origin.envelope.surface) } : {}),
    };
}

