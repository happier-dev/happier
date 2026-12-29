import * as React from 'react';
import { View } from 'react-native';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputPopoverContent } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { AgentInputChipLabel } from '@/components/sessions/agentInput/components/AgentInputChipLabel';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { t } from '@/text';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
const LazyLinkFilePickerPopoverContent = React.lazy(() =>
    import('@/components/sessions/linkedFiles/projectPicker/LinkFilePickerPopoverContent').then((module) => ({
        default: module.LinkFilePickerPopoverContent,
    })),
);
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from './agentInputChipIconMetrics';
import { getLinkedFilesActionChipPlacement } from './agentInputActionChipPlacements';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';

const LINK_FILE_ICON: IconName = 'at';

function createBaseLinkFileChip(params: Readonly<{
    key: string;
    testID: string;
    disabled: boolean;
    popoverContent: AgentInputPopoverContent;
    maxHeightCap?: number;
    maxWidthCap?: number;
}>): AgentInputExtraActionChip {
    const label = t('common.linkFile');
    return {
        key: params.key,
        controlId: 'linkedFiles',
        placement: getLinkedFilesActionChipPlacement(),
        labelPolicy: 'auto-hide',
        collapsedContentPopover: {
            title: label,
            label,
            disabled: params.disabled,
            icon: (tint: string) =>
                normalizeNodeForView(<Icon name={LINK_FILE_ICON} size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />),
            renderContent: params.popoverContent,
            maxHeightCap: params.maxHeightCap,
            maxWidthCap: params.maxWidthCap,
            // The picker wraps its virtualized browser with an explicit height, so the browser owns scrolling.
            scrollEnabled: false,
        },
        render: ({ chipStyle, iconColor, showLabel, textStyle, countTextStyle, chipAnchorRef, toggleCollapsedPopover }) => (
            <AgentInputRailChip
                ref={chipAnchorRef}
                testID={params.testID}
                accessibilityLabel={label}
                onPress={() => {
                    if (params.disabled) return;
                    toggleCollapsedPopover?.(params.key);
                }}
                disabled={params.disabled}
                style={chipStyle}
            >
                {normalizeNodeForView(<Icon name={LINK_FILE_ICON} size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />)}
                {showLabel ? (
                    <AgentInputChipLabel
                        label={label}
                        textStyle={textStyle}
                        countTextStyle={countTextStyle}
                    />
                ) : null}
            </AgentInputRailChip>
        ),
    };
}

export function createLinkedFilesActionChip(params: Readonly<{
    sessionId: string;
    serverId?: string | null;
    disabled: boolean;
    onPickPath: (path: string) => void;
}>): AgentInputExtraActionChip {
    return createBaseLinkFileChip({
        key: 'project-file-link',
        testID: 'agent-input-link-file',
        disabled: params.disabled,
        maxHeightCap: 520,
        maxWidthCap: 560,
        popoverContent: ({ requestClose, maxHeight }) => (
            <React.Suspense fallback={<View style={{ height: maxHeight }} />}>
                <LazyLinkFilePickerPopoverContent
                    sessionId={params.sessionId}
                    serverId={params.serverId}
                    maxHeight={maxHeight}
                    onPickPath={params.onPickPath}
                    onRequestClose={requestClose}
                />
            </React.Suspense>
        ),
    });
}

export function createNewSessionLinkedFilesActionChip(params: Readonly<{
    machineId: string | null;
    serverId?: string | null;
    rootDirectoryPath: string | null;
    disabled: boolean;
    onPickPath: (path: string) => void;
}>): AgentInputExtraActionChip {
    const disabled = params.disabled || !params.machineId || !params.rootDirectoryPath;
    const machineId = params.machineId ?? '';
    const rootDirectoryPath = params.rootDirectoryPath ?? '';

    return createBaseLinkFileChip({
        key: 'new-session-link-file',
        testID: 'new-session-link-file-chip',
        disabled,
        maxHeightCap: 520,
        maxWidthCap: 560,
        popoverContent: ({ requestClose, maxHeight }) => (
            <React.Suspense fallback={<View style={{ height: maxHeight }} />}>
                <LazyLinkFilePickerPopoverContent
                    machineId={machineId}
                    serverId={params.serverId}
                    rootDirectoryPath={rootDirectoryPath}
                    maxHeight={maxHeight}
                    onPickPath={(path) => params.onPickPath(resolvePathRelativeToRoot({
                        path, root: rootDirectoryPath, preservePathSpelling: true,
                    }) ?? path)}
                    onRequestClose={requestClose}
                />
            </React.Suspense>
        ),
    });
}
