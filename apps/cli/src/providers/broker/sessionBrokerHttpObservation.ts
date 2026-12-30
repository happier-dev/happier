import type { IrohNodeMachineHttpObservation } from '@happier-dev/iroh-native/node';
import { SessionRuntimeTeamCredentialDenialDetailsV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { logger } from '@/ui/logger';
import { PROVIDER_BROKER_APPLICATION_CONTROL_HEADERS, readTrustedProviderBrokerApplicationFailure, type SessionBrokerApplicationOutcomeRecorder } from './providerBrokerApplicationFailure';

/** The target's existing refusal writer owns these headers. Native forwards
 * only their metadata; Provider content and credentials never enter this path. */
export const SESSION_BROKER_OBSERVED_RESPONSE_HEADERS = PROVIDER_BROKER_APPLICATION_CONTROL_HEADERS;

export function createSessionBrokerHttpObserver(input: Readonly<{
  resourceId: string;
  sessionId: string;
  beginRequest(): SessionBrokerApplicationOutcomeRecorder | undefined;
}>): (event: IrohNodeMachineHttpObservation) => Promise<void> {
  const connections = new Map<string, Map<string, SessionBrokerApplicationOutcomeRecorder>>();
  // null means the first request finished or lost its connection.
  let firstRequest: Readonly<{ connectionId: string; requestId: string; startedAt: number }> | null | undefined;
  return async event => {
    if (event.kind === 'closed') {
      connections.delete(event.connectionId);
      if (firstRequest?.connectionId === event.connectionId) firstRequest = null;
      return;
    }
    if (event.kind === 'request') {
      if (firstRequest === undefined) {
        firstRequest = { connectionId: event.connectionId, requestId: event.requestId, startedAt: performance.now() };
      }
      const recorder = input.beginRequest();
      if (recorder) {
        let requests = connections.get(event.connectionId);
        if (!requests) { requests = new Map(); connections.set(event.connectionId, requests); }
        requests.set(event.requestId, recorder);
      }
      return;
    }
    const requests = connections.get(event.connectionId);
    const recordOutcome = requests?.get(event.requestId);
    requests?.delete(event.requestId);
    if (requests?.size === 0) connections.delete(event.connectionId);
    if (firstRequest?.connectionId === event.connectionId && firstRequest.requestId === event.requestId) {
      const { startedAt } = firstRequest;
      firstRequest = null;
      logger.infoFile('[provider-broker-application]', {
        stage: 'first_response_headers',
        sessionId: input.sessionId,
        durationMs: Math.round(performance.now() - startedAt),
        httpStatus: event.status,
      });
    }
    if (!recordOutcome) return;
    const failure = readTrustedProviderBrokerApplicationFailure(event.status, event.headers);
    const denial = failure ? SessionRuntimeTeamCredentialDenialDetailsV1Schema.safeParse({
      v: 1, resourceId: input.resourceId, reasonCode: failure.reasonCode,
      ...(failure.usageLimit ? { usageLimit: failure.usageLimit } : {}),
    }) : null;
    recordOutcome(denial?.success ? denial.data : null, event.status >= 200 && event.status < 300 ? input.resourceId : undefined);
  };
}
