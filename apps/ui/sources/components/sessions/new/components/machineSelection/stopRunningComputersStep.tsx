import * as React from 'react';
import { View } from 'react-native';

import type { SelectionListOption, SelectionListStep } from '@/components/ui/selectionList';
import { useItemSubtitleTextStyle } from '@/components/ui/lists/ItemSubtitleText';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { readSessionDisplayTitle } from '@/utils/sessions/sessionDisplayTitle';

import type { ManagedMachineSelectionOffer } from './managedMachineSelection';

/** Enough to recognize the computer by; the rest is counted. */
const NAMED_SESSIONS = 3;

/** What stopping this computer would interrupt, one line each. An unknown list never reads like an empty one. */
function describeSessions(homeId: string, sessionIds: readonly string[] | null): readonly string[] {
    if (!sessionIds) return [t('cloudComputers.runningSessionsUnknown')];
    if (sessionIds.length === 0) return [t('cloudComputers.noRunningSessions')];
    const rest = sessionIds.length - NAMED_SESSIONS;
    return [
        ...sessionIds.slice(0, NAMED_SESSIONS).flatMap(sessionId => readSessionDisplayTitle({ sessionId, serverId: homeId }) ?? []),
        ...(rest > 0 ? [t('tools.common.more', { count: rest })] : []),
    ];
}

function SessionLines(props: Readonly<{ lines: readonly string[] }>) {
    const lineStyle = useItemSubtitleTextStyle();
    return (
        <View>
            {props.lines.map((line, index) => <Text key={index} style={lineStyle} numberOfLines={1}>{line}</Text>)}
        </View>
    );
}

/**
 * The computers that hold the used-up hours, each with the Sessions that run on it. Choosing one opens its own page,
 * where Stop is. The Sessions are read as the rows are drawn, so every opening shows them as they are then.
 */
export function buildStopRunningComputersStep(
    offer: ManagedMachineSelectionOffer & Required<Pick<ManagedMachineSelectionOffer, 'stopRunning'>>,
    row: Readonly<{ testIdPrefix?: string; inputPlaceholder?: string }> & Pick<SelectionListOption, 'icon' | 'rightAccessory'>,
): SelectionListStep {
    const { computers, readComputers, onOpen } = offer.stopRunning;
    const linesOf = (managedId: string) => describeSessions(offer.homeId,
        readComputers().find(computer => computer.managedId === managedId)?.sessionIds ?? null);
    return {
        id: offer.id,
        title: offer.title,
        inputPlaceholder: row.inputPlaceholder,
        sections: [{
            kind: 'static',
            id: 'running-computers',
            title: offer.title,
            note: t('cloudComputers.stopRunningChoose'),
            options: computers.map(({ managedId, name }): SelectionListOption => {
                const id = `${offer.id}:${managedId}`;
                return {
                    id,
                    testID: row.testIdPrefix ? `${row.testIdPrefix}-${id}` : undefined,
                    label: name,
                    labelLines: 2,
                    icon: row.icon,
                    rightAccessory: row.rightAccessory,
                    subtitleContent: () => <SessionLines lines={linesOf(managedId)} />,
                    renderAccessibilityLabel: () => [name, ...linesOf(managedId)].join(', '),
                    onSelect: () => onOpen(managedId),
                };
            }),
        }],
    };
}
