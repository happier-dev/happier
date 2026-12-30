import * as React from 'react';

import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import type { CheckoutReachability } from '@/components/workspaces/reachability/checkoutReachabilityModel';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { t } from '@/text';

import { OfficeComputerAwayLine } from './OfficeComputerAway';
import { OfficeComputerChoiceDialog, type OfficeComputerChoiceDialogProps } from './OfficeComputerChoiceDialog';
import { useOpenKeptOfficeFile } from './openKeptOfficeFileOnComputer';
import { showOfficeComputerChoice } from './showOfficeComputerChoice';
import { useOfficeComputerChoice } from './useOfficeComputerChoice';
import { useSaveWorkspaceFileAsArtifact } from './useSaveWorkspaceFileAsArtifact';

type CopySource = Parameters<typeof useSaveWorkspaceFileAsArtifact>[0];

/** The line over a folder's open file while its computer is off, with the way to change a copy of it on another one. */
export function OfficeFileComputerAway(props: Readonly<{
    reachability: CheckoutReachability;
    scope: Pick<WorkspaceScopeBase, 'serverId' | 'machineId'>;
    readCopySource: () => CopySource | null;
}>) {
    const { reachability, scope, readCopySource } = props;
    const accountScope = useActiveServerAccountScope(scope.serverId, { exactActiveServer: true });
    const computers = useOfficeComputerChoice({ scope: accountScope, away: scope.machineId });
    return <OfficeComputerAwayLine computer={reachability.machineName} onChooseComputer={computers.length > 0 ? () => {
        const source = readCopySource();
        if (source) showOfficeComputerChoice(OfficeFileComputerChoiceDialog, { source, computers,
            away: { name: reachability.machineName, lastSeenAt: reachability.runtime.lastSeenAt } });
    } : undefined} />;
}

/** The file on screen is kept as it is, and that copy goes to the chosen computer. */
export function OfficeFileComputerChoiceDialog({ source, ...props }: Omit<OfficeComputerChoiceDialogProps, 'onUse' | 'busy' | 'problem' | 'copy'> & Readonly<{ source: CopySource }>) {
    const model = useSaveWorkspaceFileAsArtifact(source);
    const opening = useOpenKeptOfficeFile(props.onClose);
    const opened = React.useRef(false);
    React.useEffect(() => {
        if (opened.current) return;
        opened.current = true;
        model.open();
    });
    const { status } = model;
    const quota = status.kind === 'failed' ? status.failure.quota : undefined;
    const use = async (machineId: string) => {
        const artifactId = model.receipt?.artifactId ?? await model.submit();
        if (!artifactId || !source.scope) return;
        await opening.open({ scope: source.scope, machineId, artifactId, label: model.title });
    };
    const problem = model.sourceChanged ? t('files.pane.page.artifactSourceChanged')
        : status.kind === 'failed' && !quota ? t('files.pane.page.artifactFailed')
        : status.kind === 'approval' ? t('files.pane.page.artifactApproval') : opening.problem;
    return <OfficeComputerChoiceDialog {...props} busy={model.busy || opening.busy} problem={problem}
        onUse={machineId => { void use(machineId); }} copy={{ ready: model.canSubmit || model.receipt !== null, quota }} />;
}
