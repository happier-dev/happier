import { randomUUID } from 'node:crypto';

import { runWithServerHttpBaseUrl } from '../../../../apps/cli/src/api/client/serverHttpBaseUrl';
import type { Credentials } from '../../../../apps/cli/src/persistence';
import { getOrCreateSessionByTag } from '../../../../apps/cli/src/session/transport/http/sessionCreation';
import type { StartedConnectedServicesCodexDaemonFixture } from './connectedServicesCodexDaemon';

export async function createInactiveConnectedServiceSession(
  fixture: Pick<StartedConnectedServicesCodexDaemonFixture, 'serverBaseUrl' | 'terminalToken' | 'accountSecret' | 'machineId'>,
  metadata: Record<string, unknown>,
): Promise<{ sessionId: string; credentials: Credentials }> {
  const credentials: Credentials = {
    token: fixture.terminalToken,
    encryption: { type: 'legacy', secret: fixture.accountSecret },
  };
  const { session } = await runWithServerHttpBaseUrl(fixture.serverBaseUrl, () => getOrCreateSessionByTag({
    credentials,
    tag: `e2e-${randomUUID()}`,
    launchMachineId: fixture.machineId,
    metadata,
    agentState: null,
  }));
  return { sessionId: session.id, credentials };
}
