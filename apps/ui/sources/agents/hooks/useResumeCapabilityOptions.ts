import * as React from 'react';

import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import {
    buildResumeCapabilityOptions,
} from '@/agents/runtime/buildResumeCapabilityOptions';
import { agentProjectionSections } from '@/sync/domains/plugins/ui/projectionSections';
import type { AgentPluginSettingsSnapshot } from '@/agents/registry/registryUiBehavior';
import type { ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import type { Settings } from '@/sync/domains/settings/settings';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useAcpCatalogForServer } from '@/sync/store/useAcpCatalog';

export function useResumeCapabilityOptions(opts: {
    agentId?: string | null;
    machineId: string | null | undefined;
    serverId?: string | null;
    accountScope?: ServerAccountScope | null;
    settings: Pick<Settings, 'backendEnabledByTargetKey'>;
    pluginSettings?: AgentPluginSettingsSnapshot | null;
    enabled?: boolean;
    /** Passive composers retain current cached facts without starting a Machine read. */
    load?: boolean;
}): {
    resumeCapabilityOptions: ResumeCapabilityOptions;
} {
    const { snapshot: acpCatalog } = useAcpCatalogForServer(opts.serverId, opts.accountScope);
    const projection = useDaemonMergedProjectionInputs({
        sections: agentProjectionSections(opts.agentId),
        machineId: opts.machineId,
        serverId: opts.serverId,
        enabled: opts.enabled !== false && opts.agentId !== null && opts.agentId !== undefined,
        load: opts.load,
    });
    const readyProjection = projection.phase === 'ready' ? projection.inputs?.pluginProjectionV2 : undefined;
    const { agentId, settings, pluginSettings } = opts;
    const resumeCapabilityOptions = React.useMemo(() => buildResumeCapabilityOptions({
        agentId, settings, pluginSettings, acpCatalog, projection: readyProjection,
    }), [agentId, settings, pluginSettings, acpCatalog, readyProjection]);

    return { resumeCapabilityOptions };
}
