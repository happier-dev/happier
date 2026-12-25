import * as React from 'react';
import { View } from 'react-native';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputExtraActionChipRenderContext } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputSelectionListPopover } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import type { AgentInputChipPickerOption } from '@/components/sessions/agentInput/components/AgentInputChipPickerTypes';
import type { SelectionListStep } from '@/components/ui/selectionList';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import type { NewSessionTranscriptStorage } from '@/components/sessions/new/modules/newSessionTranscriptStorage';
import { Icon } from '@/components/ui/icons/Icon';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from './agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';

/** Why Direct can't be chosen. `separateUser`: the shared computer runs this person's Agent as another user than the one that reads conversations. */
export type DirectUnavailable = 'agent' | 'computer' | 'separateUser' | null;

function buildTranscriptStorageOptions(directUnavailable: DirectUnavailable): ReadonlyArray<AgentInputChipPickerOption> {
    return [
        {
            id: 'persisted',
            label: t('sessionsList.storagePersistedTab'),
            subtitle: t('settingsSession.defaultStorage.persistedSubtitle'),
        },
        {
            id: 'direct',
            label: t('sessionsList.storageDirectTab'),
            subtitle: t(directUnavailable === null ? 'settingsSession.defaultStorage.directSubtitle'
                : directUnavailable === 'agent' ? 'settingsSession.defaultStorage.directUnavailable'
                    : directUnavailable === 'computer' ? 'settingsSession.defaultStorage.directNotOnCloudComputer'
                        : 'settingsSession.defaultStorage.directOwnComputerOnly'),
            disabled: directUnavailable !== null,
        },
    ];
}

/**
 * Shared root-step builder used by BOTH the chip-definition factory (action-menu
 * route) and the inline `TranscriptStorageChip` (direct chip route).
 * Per-option `onSelect` callbacks are the canonical action source for
 * `presentation: 'list'` descriptors.
 */
export function buildTranscriptStorageRootStep(params: Readonly<{
    directUnavailable: DirectUnavailable;
    onSelect?: (selectedId: NewSessionTranscriptStorage) => void;
}>): SelectionListStep {
    const options = buildTranscriptStorageOptions(params.directUnavailable);
    return {
        id: 'transcript-storage-root',
        title: t('newSession.composerSessionType'),
        sections: [
            {
                kind: 'static',
                id: 'transcript-storage',
                options: options.map((option) => ({
                    id: option.id,
                    label: option.label,
                    subtitle: option.subtitle,
                    disabled: option.disabled,
                    onSelect: params.onSelect && (option.id === 'direct' || option.id === 'persisted')
                        ? () => params.onSelect!(option.id as NewSessionTranscriptStorage)
                        : undefined,
                })),
            },
        ],
    };
}

type TranscriptStorageChipProps = Readonly<{
    transcriptStorage: NewSessionTranscriptStorage;
    directUnavailable: DirectUnavailable;
    onStorageChange: (next: NewSessionTranscriptStorage) => void;
    ctx: AgentInputExtraActionChipRenderContext;
}>;

const TranscriptStorageChip = React.memo(function TranscriptStorageChip(props: TranscriptStorageChipProps) {
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<React.ElementRef<typeof View> | null>(null);
    const isDirect = props.transcriptStorage === 'direct';
    const rootStep = React.useMemo(
        () => buildTranscriptStorageRootStep({ directUnavailable: props.directUnavailable, onSelect: props.onStorageChange }),
        [props.directUnavailable, props.onStorageChange],
    );

    return (
        <>
            <View ref={anchorRef} collapsable={false} style={{ alignSelf: 'flex-start' }}>
                <AgentInputRailChip
                    testID="agent-input-storage-chip"
                    onPress={() => setOpen((current) => !current)}
                    style={(pressed) => props.ctx.chipStyle(Boolean(pressed))}
                    accessibilityRole="button"
                    accessibilityLabel={t('newSession.composerSessionType')}
                >
                    {normalizeNodeForView(
                        <Icon
                            name={isDirect ? 'radio' : 'floppy-disk'}
                            size={AGENT_INPUT_CHIP_ICON_SIZE_PX}
                            color={props.ctx.iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />,
                    )}
                    {props.ctx.showLabel ? (
                        <Text numberOfLines={1} style={props.ctx.textStyle}>
                            {isDirect
                                ? t('sessionsList.storageDirectTab')
                                : t('sessionsList.storagePersistedTab')}
                        </Text>
                    ) : null}
                </AgentInputRailChip>
            </View>

            <AgentInputSelectionListPopover
                open={open}
                anchorRef={anchorRef}
                rootStep={rootStep}
                selectedOptionId={props.transcriptStorage}
                onSelect={() => {
                    // FR4-W1-CHIP: documented no-op. Per-row
                    // `SelectionListOption.onSelect` inside `rootStep`
                    // dispatched the storage mutation. The wrapper
                    // `AgentInputSelectionListPopover` owns the close path and
                    // defers `onRequestClose` on web internally — calling
                    // `setOpen(false)` here would close the popover
                    // synchronously and allow the click to fall through to
                    // the chip anchor (re-opening it).
                }}
                onRequestClose={() => setOpen(false)}
                maxHeightCap={320}
            />
        </>
    );
});

export function createTranscriptStorageActionChip(params: Readonly<{
    transcriptStorage: NewSessionTranscriptStorage;
    /** Direct stays in the list, disabled and with its reason, while it cannot be started. */
    directUnavailable: DirectUnavailable;
    onStorageChange: (next: NewSessionTranscriptStorage) => void;
}>): AgentInputExtraActionChip {
    const isDirect = params.transcriptStorage === 'direct';
    const rootStep = buildTranscriptStorageRootStep({ directUnavailable: params.directUnavailable, onSelect: params.onStorageChange });

    return {
        key: 'new-session-storage',
        controlId: 'storage',
        placement: { id: 'storage', title: t('newSession.composerSessionType'), icon: 'floppy-disk', defaultPlacement: 'overflow' },
        collapsedOptionsPopover: {
            presentation: 'list',
            title: t('newSession.composerSessionType'),
            label: isDirect
                ? t('sessionsList.storageDirectTab')
                : t('sessionsList.storagePersistedTab'),
            icon: (tint) => normalizeNodeForView(
                <Icon
                    name={isDirect ? 'radio' : 'floppy-disk'}
                    size={AGENT_INPUT_MENU_ICON_SIZE_PX}
                    color={tint}
                />,
            ),
            rootStep,
            selectedOptionId: params.transcriptStorage,
            onSelect: () => {
                // List-mode option mutations live on per-option SelectionListOption.onSelect
                // (set inside `buildTranscriptStorageRootStep`). The overlay route
                // closes on selection but does NOT call this descriptor-level callback.
                // Documented no-op for parity with the chip-picker contract.
            },
            maxHeightCap: 320,
        },
        render: (ctx) => (
            <TranscriptStorageChip
                transcriptStorage={params.transcriptStorage}
                directUnavailable={params.directUnavailable}
                onStorageChange={params.onStorageChange}
                ctx={ctx}
            />
        ),
    };
}
