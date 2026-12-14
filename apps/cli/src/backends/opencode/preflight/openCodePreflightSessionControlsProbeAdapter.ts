import { normalizeOpenCodeAppSkills } from '@happier-dev/protocol';
import { resolveOpenCodeSessionBackendMode } from '@happier-dev/agents';

import type { PreflightSessionControlsProbeAdapter } from '@/capabilities/probes/preflightSessionControlsProbeAdapterTypes';
import { probeAcpCatalogs } from '@/capabilities/probes/probeAcpCatalogs';

import { openCodePreflightModelsProbeAdapter } from './openCodePreflightModelsProbeAdapter';
import { withOpenCodePreflightServer } from './withOpenCodePreflightServer';

export const openCodePreflightSessionControlsProbeAdapter: PreflightSessionControlsProbeAdapter = {
  ...openCodePreflightModelsProbeAdapter,
  probeCatalogsRaw: async (params) => {
    const backendMode = resolveOpenCodeSessionBackendMode({ metadata: null, accountSettings: params.accountSettings ?? null });
    if (backendMode === 'acp') return await probeAcpCatalogs({ ...params, agentId: 'opencode' });
    return await withOpenCodePreflightServer(params, async (client) => {
      const [commands, skills] = await Promise.all([client.appCommands(), client.appSkills()]);
      return { commands, skills: normalizeOpenCodeAppSkills(skills) };
    });
  },
};
