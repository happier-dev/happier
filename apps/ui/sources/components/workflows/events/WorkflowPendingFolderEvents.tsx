import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { isPluginUiResourceReadAuthorityLost } from '@happier-dev/plugin-ui/advanced';
import type { PluginUiResourceSnapshot } from '@happier-dev/plugin-ui/hostApi';
import {
    FOLDER_PENDING_RESOURCE_REF_V1,
    FolderPendingReadResultV1Schema,
    isFolderFileArrivedEventRefV1,
} from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';

import { PluginContextualResourceState, PluginContextualResourceStoreProvider } from '@/components/plugins/surfaces/PluginContextualResourceStoreProvider';
import { resolvePluginContextualResourceBinding } from '@/components/plugins/surfaces/pluginResourceBinding';
import { Item } from '@/components/ui/lists/Item';
import { randomUUID } from '@/platform/randomUUID';
import { readPluginUiResourceProjection } from '@/sync/domains/plugins/ui/projection';
import { slicePluginSections } from '@/sync/domains/plugins/ui/projectionSections';
import { usePluginUiProjectionCurrentness } from '@/sync/domains/plugins/ui/usePluginUiProjectionCurrentness';
import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { serverAccountScopeKeySuffix } from '@/sync/domains/scope/serverAccountScope';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { t } from '@/text';

import { useWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSets';
import { WorkflowPluginEventAutomateButton } from './WorkflowPluginEventAutomateButton';

const resource = FOLDER_PENDING_RESOURCE_REF_V1;
const resourceSections = slicePluginSections(['resourcesById'], resource.pluginId);
const triggerList = { scope: 'account_all' } as const;

export function WorkflowPendingFolderEvents({ lifetime, empty }: Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    empty: React.ReactNode;
}>) {
    const { sets } = useWorkflowTriggerSets(triggerList, lifetime);
    const machineIds = React.useMemo(() => {
        const ids = new Set<string>();
        for (const set of sets) {
            if (!set.enabled) continue;
            for (const trigger of set.triggers) {
                if (!trigger.enabled || trigger.kind !== 'pluginEvent' || !isFolderFileArrivedEventRefV1(trigger.eventRef)) continue;
                const observation = trigger.observation;
                if (observation?.kind === 'checkpointedPull' && observation.watcher) ids.add(observation.watcher.machineId);
            }
        }
        return [...ids];
    }, [sets]);
    if (machineIds.length === 0) return empty;
    return <PluginContextualResourceStoreProvider key={serverAccountScopeKeySuffix(lifetime.scope)}>
        <PendingFolderMachineList lifetime={lifetime} machineIds={machineIds} index={0} empty={empty} />
    </PluginContextualResourceStoreProvider>;
}

function PendingFolderMachineList(props: Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    machineIds: readonly string[];
    index: number;
    empty: React.ReactNode;
}>) {
    const machineId = props.machineIds[props.index];
    if (machineId === undefined) return props.empty;
    return <PendingFolderMachine key={machineId} lifetime={props.lifetime} machineId={machineId}>
        {hasFiles => <PendingFolderMachineList {...props} index={props.index + 1} empty={hasFiles ? null : props.empty} />}
    </PendingFolderMachine>;
}

function PendingFolderMachine({ lifetime, machineId, children }: Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    machineId: string;
    children: (hasFiles: boolean) => React.ReactNode;
}>) {
    const [context] = React.useState(() => ({ kind: 'surface', mountInstanceKey: randomUUID(), launchInput: null }) as const);
    const serverId = lifetime.scope.serverId;
    const current = usePluginUiProjectionCurrentness({ serverId, machineId, sections: resourceSections });
    const declaration = readPluginUiResourceProjection(current.pluginUiProjection?.resourcesById, resource);
    const binding = declaration && resolvePluginContextualResourceBinding({
        projection: current.pluginUiProjection, accountLifetime: lifetime, machineId, serverId, requireReadAuthority: true,
        isCurrent: () => current.interactionEnabled,
    }, declaration, context);
    if (!binding) return children(false);
    return <PluginContextualResourceState binding={binding} resource={resource}>
        {snapshot => <PendingFolderPublication snapshot={snapshot}>{children}</PendingFolderPublication>}
    </PluginContextualResourceState>;
}

function PendingFolderPublication({ snapshot, children }: Readonly<{
    snapshot: PluginUiResourceSnapshot | null;
    children: (hasFiles: boolean) => React.ReactNode;
}>) {
    const content = snapshot?.value;
    const publication = React.useMemo(() => {
        if (content?.contentType !== 'application/json') return null;
        try {
            const parsed = FolderPendingReadResultV1Schema.safeParse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content.bytes)));
            return parsed.success ? parsed.data : null;
        } catch { return null; }
    }, [content]);
    const visible = snapshot && !isPluginUiResourceReadAuthorityLost(snapshot)
        && (snapshot.freshness !== 'stale' || snapshot.pending === 'refresh') ? publication : null;
    const remaining = visible?.remainingCount ?? 0;
    return <>
        {visible?.files.map(file => {
            const testID = `workflow-pending-folder:${file.previewId}`;
            return <Item key={file.previewId} testID={testID} mode="info"
                title={t('workflows.events.folderArriving', { file: file.relativePath })} titleLines={2} subtitleLines={3}
                subtitle={joinHappierFacts(file.directoryPath, formatAppDataBytes(file.sizeBytes, { kind: 'storage' }),
                    `${t('workflows.events.folderPendingLastWrite')} ${formatAsOfTime(file.lastWriteAt)}`)}
                rightElement={<WorkflowPluginEventAutomateButton testID={`${testID}:automate`} size="small" automate={null} />}
            />;
        })}
        {remaining > 0 ? <Item mode="info" title={t('tools.common.more', { count: remaining })} /> : null}
        {children(Boolean(visible?.files.length || remaining))}
    </>;
}
