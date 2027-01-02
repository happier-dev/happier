import type { ConnectedAccountServiceKey, ConnectedServiceCredentialRevisionV1 } from '@happier-dev/protocol';
import type { ConnectedServiceRuntimeTarget } from './runtimeRegistry/target';

/** What a runtime knows about the credential its provider refused. */
export type RefusedRuntimeCredential = Readonly<{
  credentialRevision?: string | null;
  httpStatus?: number;
  accessTokenFingerprint?: string | null;
  refusedAtMs?: number;
  poolGroupId?: string;
  requireExactAccessTokenFingerprint?: true;
}>;

export type ConnectedServiceDaemonAuthBridgeRefreshRequest = Readonly<{
  sessionId?: string;
  runId?: string;
  refreshAttemptId?: string;
  selection: unknown;
  forceRefresh: boolean;
  expectedCredentialRevision?: ConnectedServiceCredentialRevisionV1 | null;
  refusedCredential?: RefusedRuntimeCredential;
}> & Readonly<Record<string, unknown>>;

export type ConnectedServiceDaemonAuthBridgeRefreshResult = Readonly<
  | { status: 'refreshed'; result: Readonly<Record<string, unknown>> }
  | { status: 'pending'; refreshAttemptId: string }
  | { status: 'unavailable'; reason: string }
  | { status: 'failed'; reason: string; error?: unknown }
>;

export type ConnectedServiceDaemonAuthBridgeRegistration = Readonly<{
  serviceId: ConnectedAccountServiceKey;
  refresh: (
    request: ConnectedServiceDaemonAuthBridgeRefreshRequest,
    context?: Readonly<{
      target: ConnectedServiceRuntimeTarget;
      authority: object;
      isCurrent(): boolean;
      acceptSettledCredentialRevision?(revision: ConnectedServiceCredentialRevisionV1): ConnectedServiceRuntimeTarget | null;
    }>,
  ) => Promise<ConnectedServiceDaemonAuthBridgeRefreshResult>;
}>;
