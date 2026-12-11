import type {
  ConnectedServiceBindingSelectionV2,
  ConnectedServiceBindingsV2,
  ConnectedAccountServiceKey,
  ConnectedServiceUxDiagnosticV1,
} from '@happier-dev/protocol';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { TrackedSession } from '@/daemon/types';
import {
  isExactAcceptedConnectedServiceAccountVerification,
  serializeAcceptedConnectedServiceAccountVerifications,
  toAcceptedConnectedServiceAccountVerification,
  type AcceptedConnectedServiceAccountVerification,
  type AcceptedConnectedServiceAccountVerificationByServiceId,
} from '../../accountTransitions/acceptedConnectedServiceAccountVerification';
import type { ConnectedServiceAccountTransitionVerificationResult } from '../../runtimeAuth/types';

export type PostSwitchVerificationEffectiveBinding = Readonly<{
  source: 'native' | 'connected' | 'team_resource';
  selection: 'native' | 'profile' | 'group' | 'team_resource';
  serviceId: ConnectedAccountServiceKey;
  profileId: string | null;
  groupId: string | null;
  resourceId?: string;
  deliveryMode?: Extract<ConnectedServiceBindingSelectionV2, Readonly<{ source: 'team_resource' }>>['deliveryMode'];
  disclosedMember?: Extract<ConnectedServiceBindingSelectionV2, Readonly<{ source: 'team_resource'; deliveryMode: 'direct' }>>['disclosedMember'];
}>;

export type RuntimeAuthSelectionsByServiceId = ReadonlyMap<ConnectedAccountServiceKey, unknown>;

export type PostSwitchVerificationMode = Readonly<{
  kind: 'disabled_for_test_only';
  reason: string;
}>;

export type PostSwitchVerificationFailureInput = Readonly<{
  serviceId: ConnectedAccountServiceKey;
  result: Exclude<
    ConnectedServiceAccountTransitionVerificationResult,
    Readonly<{ status: 'verified' | 'weakly_verified' }>
  >;
  diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
  attemptedAction: 'hot_applied' | 'restart_requested';
}>;

export type PostSwitchVerificationOutcome<TFailure> = Readonly<{
  failure: TFailure | null;
  verificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId;
}>;

function spreadPostSwitchVerification(
  outcome: Pick<PostSwitchVerificationOutcome<unknown>, 'verificationByServiceId'>,
): Readonly<{ verificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId }> {
  return outcome.verificationByServiceId && Object.keys(outcome.verificationByServiceId).length > 0
    ? { verificationByServiceId: outcome.verificationByServiceId }
    : {};
}

function isAcceptedAccountTransitionVerification(
  result: ConnectedServiceAccountTransitionVerificationResult,
): result is Extract<ConnectedServiceAccountTransitionVerificationResult, Readonly<{ status: 'verified' | 'weakly_verified' }>> {
  return result.status === 'verified' || result.status === 'weakly_verified';
}

export async function runPostSwitchVerification<TFailure>(input: Readonly<{
  verifyProviderAccountAdoption?: (input: Readonly<{
    tracked: TrackedSession;
    sessionId: string;
    agentId: CatalogAgentId;
    serviceId: ConnectedAccountServiceKey;
    target: Readonly<{
      serviceId: ConnectedAccountServiceKey;
      profileId: string | null;
      groupId?: string | null;
    }>;
    normalizedBindings: ConnectedServiceBindingsV2;
    action: 'hot_applied' | 'restart_requested';
    runtimeAuthSelection?: unknown;
  }>) => Promise<ConnectedServiceAccountTransitionVerificationResult>;
  postSwitchVerificationMode?: PostSwitchVerificationMode;
  diagnosticSource: ConnectedServiceUxDiagnosticV1['source'];
  tracked: TrackedSession;
  sessionId: string;
  agentId: CatalogAgentId;
  normalizedBindings: ConnectedServiceBindingsV2;
  nextByServiceId: ReadonlyMap<ConnectedAccountServiceKey, PostSwitchVerificationEffectiveBinding>;
  serviceIds: ReadonlySet<ConnectedAccountServiceKey>;
  action: 'hot_applied' | 'restart_requested';
  acceptedVerificationByServiceId?: AcceptedConnectedServiceAccountVerificationByServiceId;
  runtimeAuthSelectionsByServiceId?: RuntimeAuthSelectionsByServiceId;
  buildVerificationFailure(input: PostSwitchVerificationFailureInput): TFailure;
}>): Promise<PostSwitchVerificationOutcome<TFailure>> {
  const acceptedVerificationsByServiceId = new Map<ConnectedAccountServiceKey, AcceptedConnectedServiceAccountVerification>();
  for (const serviceId of input.serviceIds) {
    const accepted = input.acceptedVerificationByServiceId?.[serviceId];
    if (isExactAcceptedConnectedServiceAccountVerification(accepted)) {
      acceptedVerificationsByServiceId.set(serviceId, accepted);
    }
  }
  if (!input.verifyProviderAccountAdoption) {
    if (input.postSwitchVerificationMode?.kind === 'disabled_for_test_only') {
      return {
        failure: null,
        ...spreadPostSwitchVerification({
          verificationByServiceId: serializeAcceptedConnectedServiceAccountVerifications(acceptedVerificationsByServiceId),
        }),
      };
    }
    for (const serviceId of input.serviceIds) {
      const target = input.nextByServiceId.get(serviceId);
      if (!target || target.source !== 'connected') continue;
      if (acceptedVerificationsByServiceId.has(serviceId)) continue;
      return {
        failure: input.buildVerificationFailure({
          serviceId,
          diagnosticSource: input.diagnosticSource,
          attemptedAction: input.action,
          result: {
            status: 'unavailable',
            retryable: false,
            reason: 'post_switch_verifier_missing',
          },
        }),
        ...spreadPostSwitchVerification({
          verificationByServiceId: serializeAcceptedConnectedServiceAccountVerifications(acceptedVerificationsByServiceId),
        }),
      };
    }
    return {
      failure: null,
      ...spreadPostSwitchVerification({
        verificationByServiceId: serializeAcceptedConnectedServiceAccountVerifications(acceptedVerificationsByServiceId),
      }),
    };
  }
  const verifyProviderAccountAdoption = input.verifyProviderAccountAdoption;
  const pendingVerifications = [...input.serviceIds].flatMap((serviceId) => {
    const target = input.nextByServiceId.get(serviceId);
    if (!target || target.source !== 'connected') return [];
    if (acceptedVerificationsByServiceId.has(serviceId)) return [];
    return [{ serviceId, target }];
  });
  const verificationResults = await Promise.all(pendingVerifications.map(async ({ serviceId, target }) => {
    let verification: ConnectedServiceAccountTransitionVerificationResult;
    try {
      verification = await verifyProviderAccountAdoption({
        tracked: input.tracked,
        sessionId: input.sessionId,
        agentId: input.agentId,
        serviceId,
        target: {
          serviceId,
          profileId: target.profileId,
          ...(target.groupId ? { groupId: target.groupId } : {}),
        },
        normalizedBindings: input.normalizedBindings,
        action: input.action,
        ...(input.runtimeAuthSelectionsByServiceId?.has(serviceId)
          ? { runtimeAuthSelection: input.runtimeAuthSelectionsByServiceId.get(serviceId) }
          : {}),
      });
    } catch {
      verification = {
        status: 'unavailable',
        retryable: true,
        reason: 'active_account_verification_threw',
      };
    }
    return { serviceId, verification };
  }));
  for (const { serviceId, verification } of verificationResults) {
    if (isAcceptedAccountTransitionVerification(verification)) {
      acceptedVerificationsByServiceId.set(
        serviceId,
        toAcceptedConnectedServiceAccountVerification(verification),
      );
      continue;
    }
    return {
      failure: input.buildVerificationFailure({
        serviceId,
        result: verification,
        diagnosticSource: input.diagnosticSource,
        attemptedAction: input.action,
      }),
      ...spreadPostSwitchVerification({
        verificationByServiceId: serializeAcceptedConnectedServiceAccountVerifications(acceptedVerificationsByServiceId),
      }),
    };
  }
  return {
    failure: null,
    ...spreadPostSwitchVerification({
      verificationByServiceId: serializeAcceptedConnectedServiceAccountVerifications(acceptedVerificationsByServiceId),
    }),
  };
}
