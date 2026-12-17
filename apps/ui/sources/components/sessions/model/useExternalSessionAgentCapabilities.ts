import { useMemo } from 'react';
import { listProjectedExternalSessionNativeImportTargets, resolveProjectedExternalSessionsAgent, supportsProjectedExternalSessionTranscript } from '@/agents/backendCatalog/currentAgentCapabilities';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import type { ExternalSessionLink } from '@/sync/domains/session/external/readExternalSessionLink';

export function useExternalSessionAgentCapabilities(params: Readonly<{
    link: ExternalSessionLink | null;
    serverId: string | null | undefined;
    sourceMachineOnline: boolean;
    accountLifetime?: Parameters<typeof useDaemonMergedProjectionInputs>[0]['accountLifetime'];
}>) {
    const { link } = params;
    const projection = useDaemonMergedProjectionInputs({
        sections: ['agentsById'],
        machineId: link?.machineId,
        serverId: params.serverId,
        accountLifetime: params.accountLifetime,
        enabled: link !== null,
    });
    const machineCatalog = projection.phase === 'ready' ? projection.inputs?.pluginProjectionV2 : undefined;
    const declaration = link
        ? resolveProjectedExternalSessionsAgent({ providerId: link.agentId, projection: machineCatalog })?.externalSessions
        : undefined;
    const nativeImportTargets = useMemo(() => {
        if (!params.sourceMachineOnline || !declaration || !link) return [];
        const source = declaration.sources.find(candidate => candidate.sourceKind === link.source.kind);
        if (!source) return [];
        return listProjectedExternalSessionNativeImportTargets(machineCatalog, {
            agent: declaration.agent, sourceKind: source.sourceKind, declaration: source, linkData: link.linkData ?? {},
        });
    }, [declaration, link, machineCatalog, params.sourceMachineOnline]);
    return {
        writerSafety: declaration?.writerSafety,
        nativeImportTargets,
        materializeAvailable: params.sourceMachineOnline && link !== null
            && supportsProjectedExternalSessionTranscript(declaration, link.source),
    };
}
