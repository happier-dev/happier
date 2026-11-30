import * as React from 'react';
import type { View } from 'react-native';

import type { DesktopActivityOverlayVisualModeForTestID as DesktopActivityOverlayVisualMode } from '../shared/desktopActivityOverlaySelectors';
import type {
    DesktopActivityOverlayActionHandler,
    DesktopActivityOverlayExpandedCard,
} from '../shared/desktopActivityOverlayUiModel';
import { DesktopActivityOverlayCardActions } from './DesktopActivityOverlayCardActions';
import { useDesktopActivityOverlayCardAnsweredAtMs } from './DesktopActivityOverlayCardActionState';
import { DesktopActivityOverlayCardFrame } from './DesktopActivityOverlayCardFrame';
import { resolveDesktopActivityOverlayRequestCardActions } from './resolveDesktopActivityOverlayCardActions';

type PermissionRequestCard = Extract<DesktopActivityOverlayExpandedCard, { kind: 'permission_request' }>;

export function DesktopActivityOverlayPermissionRequestCard(props: Readonly<{
    card: PermissionRequestCard;
    visualMode: DesktopActivityOverlayVisualMode;
    testID: string;
    initialFocusActionId?: string | null;
    initialFocusRef?: React.Ref<View>;
    onAction?: DesktopActivityOverlayActionHandler;
    quietPrimary?: boolean;
}>): React.ReactElement {
    const actions = resolveDesktopActivityOverlayRequestCardActions(props.card);
    const answeredAtMs = useDesktopActivityOverlayCardAnsweredAtMs(props.card.id);

    return (
        <DesktopActivityOverlayCardFrame
            testID={props.testID}
            visualMode={props.visualMode}
            ask
            eyebrow={props.card.toolLabel}
            title={props.card.title}
            subject={props.card.subject}
            body={props.card.body}
            waitSinceMs={props.card.askSinceMs ?? null}
            waitStoppedAtMs={answeredAtMs}
            badgeText={props.card.count > 1 ? String(props.card.count) : null}
        >
            <DesktopActivityOverlayCardActions
                stateKey={props.card.id}
                cardId={props.card.id}
                visualMode={props.visualMode}
                actions={actions}
                quietPrimary={props.quietPrimary}
                initialFocusActionId={props.initialFocusActionId}
                initialFocusRef={props.initialFocusRef}
                onAction={props.onAction}
            />
        </DesktopActivityOverlayCardFrame>
    );
}
