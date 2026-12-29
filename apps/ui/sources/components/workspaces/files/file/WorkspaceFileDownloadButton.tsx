import * as React from 'react';
import { Platform } from 'react-native';

import { t } from '@/text';
import { useWorkspaceFileTransfers, type WorkspaceFileDownloadAction } from '@/hooks/workspaces/transfers/useWorkspaceFileTransfers';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { ActivitySpinner, iconMatchedSpinnerSize } from '@/components/ui/feedback/ActivitySpinner';
import { Modal } from '@/modal';

function normalizeWorkspaceScope(scope: WorkspaceScopeBase | null): WorkspaceScopeBase | null {
    if (!scope) return null;
    const serverId = String(scope.serverId ?? '').trim();
    const machineId = String(scope.machineId ?? '').trim();
    const rootPath = String(scope.rootPath ?? '').trim();
    if (!serverId || !machineId || !rootPath) return null;
    return { ...scope, serverId, machineId, rootPath };
}

const DOWNLOAD_ACTIONS = ['save', 'open', 'share'] as const satisfies readonly WorkspaceFileDownloadAction[];

/** One press to download; on Android it first asks where the file goes. `actions` narrows that to what the caller has a use for: one alone asks nothing. */
export function WorkspaceDownloadTrigger(props: Readonly<{
    actions?: readonly WorkspaceFileDownloadAction[];
    disabled?: boolean;
    onDownload: (action?: WorkspaceFileDownloadAction) => void | Promise<void>;
    children: (press: () => void | Promise<void>, menu: Readonly<{ open: boolean }> | null) => React.ReactNode;
}>) {
    const [open, setOpen] = React.useState(false);
    const { actions = DOWNLOAD_ACTIONS, disabled = false, onDownload, children } = props;
    if (actions.length === 1) return children(() => onDownload(actions[0]), null);
    if (Platform.OS !== 'android') return children(() => onDownload(), null);
    const titles = { save: t('common.saveAs'), open: t('files.repositoryTree.actions.openWith'), share: t('files.repositoryTree.actions.share') };
    return (
        <DropdownMenu
            open={open}
            onOpenChange={setOpen}
            items={actions.map(id => ({ id, testID: `workspace-file-download-action-${id}`, title: titles[id], disabled }))}
            onSelect={async (selected) => {
                setOpen(false);
                const action = actions.find(id => id === selected);
                if (!disabled && action) await onDownload(action);
            }}
            search={false}
            matchTriggerWidth={false}
            placement="bottom"
            popoverAnchorAlign="end"
            trigger={({ toggle }) => children(toggle, { open })}
        />
    );
}

export const WorkspaceFileDownloadButton = React.memo((props: Readonly<{
    workspaceScope: WorkspaceScopeBase | null;
    path: string;
    asZip?: boolean;
    testID?: string;
}>) => {
    const normalizedScope = React.useMemo(() => normalizeWorkspaceScope(props.workspaceScope), [props.workspaceScope]);
    const transfers = useWorkspaceFileTransfers({
        workspaceScope: normalizedScope,
    });

    const busy = transfers.downloadState.status === 'downloading';
    const disabled = !normalizedScope || busy;
    const label = t('files.repositoryTree.actions.download');

    const download = async (action?: WorkspaceFileDownloadAction) => {
        if (!normalizedScope) return;
        const result = await transfers.startDownload({ path: props.path, asZip: props.asZip === true, action });
        if (!result.ok && result.canceled !== true) Modal.alert(t('common.error'), result.error);
    };

    const renderButton = (onPress: () => void | Promise<void>, menu: Readonly<{ open: boolean }> | null) => (
        <IconButton
            testID={props.testID}
            accessibilityLabel={label}
            tooltip={label}
            tooltipHidden={menu?.open}
            hasPopup={menu ? 'menu' : undefined}
            expanded={menu?.open}
            {...(busy ? { icon: <ActivitySpinner size={iconMatchedSpinnerSize(14)} /> } : { iconName: 'download' as const })}
            iconSize={14}
            size={28}
            interactiveTargetGapPx={20}
            disabled={disabled}
            onPress={(event) => {
                event?.stopPropagation?.();
                if (disabled) return;
                return onPress();
            }}
        />
    );

    return <WorkspaceDownloadTrigger disabled={disabled} onDownload={download}>{renderButton}</WorkspaceDownloadTrigger>;
});
