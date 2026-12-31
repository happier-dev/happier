import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { useWidgetPresentation } from '@happier-dev/plugin-ui';

import { ACTION_IDS } from '@happier-dev/protocol/actions/actionIds';
import { readPluginDeclarativeCountedGroupRequestIdV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDataV1';
import type { PluginDeclarativeDocumentNormalizationV1 } from '@happier-dev/protocol/plugins/contributions/ui/declarativeDocument';
import { normalizeSessionSurfaceDeclarativeDocumentV1 } from '@happier-dev/protocol/sessions/board';

import {
    type DeclarativeNodeRenderContext,
    readDeclarativeText,
    renderDeclarativeNode,
} from '@/components/plugins/shared/declarativeNodes';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { WidgetSnapshotNote } from '@/components/widgets/definitions/WidgetSnapshotNote';
import { useSessionSelector } from '@/sync/store/hooks';

import { readSessionBoardCountedGroupRequestIds, readSessionBoardCountedGroupRequestStates } from './sessionBoardCountedGroupRequests';

import {
    createSessionBoardHostActionResolver,
    type SessionBoardHostActionBinding,
} from './sessionBoardHostActions';

/** Mount-time admission is fail-closed; malformed/stale content renders no executable leaf. */
export function resolveSessionBoardDeclarativeContentDocument(
    document: unknown,
): PluginDeclarativeDocumentNormalizationV1 | null {
    try {
        return normalizeSessionSurfaceDeclarativeDocumentV1({
            document,
            admittedHostActions: ACTION_IDS,
        });
    } catch {
        return null;
    }
}

/**
 * A Session Board item's declarative document, rendered by the ONE host
 * declarative renderer.
 *
 * There is no Board node vocabulary, Board renderer, or Board component set: the
 * document is the same grammar a plugin surface and a transcript block use, and this
 * module supplies only what a Session record owns differently.
 *
 * - Text is the author's frozen words (`readDeclarativeText`). A stored Session
 *   document is content, not live plugin UI, so it is deliberately independent of
 *   whichever plugin translation bundle happens to be installed.
 * - Settings fields, Account Collection lists and targeted surfaces resolve to
 *   nothing: a Session record has no plugin identity, generation, Data client or
 *   target-local bridge, and must never manufacture one.
 * - Actions resolve only through the canonical host-Action seam.
 */
export function SessionBoardDeclarativeContent(props: Readonly<{
    /** The stored `source.kind === 'declarative'` document. */
    document: unknown;
    actionBinding?: SessionBoardHostActionBinding | null;
    session?: Readonly<{ sessionId: string; serverId?: string | null }>;
    /** A posted snapshot: frozen numbers that say they will not update (lab VS). */
    snapshot?: boolean;
    /**
     * The height a card that fits its content declares for a body that fills it. Its measured height would feed back:
     * whatever stands under a chart makes the card taller, and the chart would fill that too.
     */
    declaredHeight?: number;
    testID?: string;
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const framePresentation = useWidgetPresentation();
    const { declaredHeight } = props;
    const widgetPresentation = React.useMemo(() => declaredHeight === undefined || !framePresentation?.geometry ? framePresentation
        : { ...framePresentation, geometry: { ...framePresentation.geometry, height: declaredHeight } }, [declaredHeight, framePresentation]);
    const presentationTheme = usePluginUiTheme(theme);
    const actionBinding = props.actionBinding ?? null;

    const resolveAction = React.useMemo(
        () => createSessionBoardHostActionResolver(actionBinding),
        [actionBinding],
    );
    const renderNothing = React.useCallback((): React.ReactNode => null, []);

    const normalized = React.useMemo(
        () => resolveSessionBoardDeclarativeContentDocument(props.document),
        [props.document],
    );

    const requestIds = React.useMemo(() => readSessionBoardCountedGroupRequestIds(normalized), [normalized]);
    const questionSession = !props.snapshot && requestIds.length > 0 ? props.session : undefined;
    const requestStates = useSessionSelector(questionSession?.sessionId ?? '', questionSession?.serverId, useShallow(
        session => readSessionBoardCountedGroupRequestStates(questionSession ? requestIds : [], session?.agentState ?? null),
    ));
    const resolveCountedGroupRequest: DeclarativeNodeRenderContext['resolveCountedGroupRequest'] = questionSession
        ? (node, row) => {
            const id = readPluginDeclarativeCountedGroupRequestIdV1(node, row);
            return id === undefined ? undefined : { id, state: requestStates[id] ?? 'unavailable' };
        }
        : undefined;

    return (
        <View testID={props.testID ?? 'session-board-declarative'}>
            {renderDeclarativeNode(normalized?.root ?? null, {
                colors: theme.colors,
                presentationTheme,
                widgetPresentation,
                minimumTouchTarget: 0,
                localize: readDeclarativeText,
                useSharedSpinner: true,
                markdownProfile: 'widget',
                resolveAction,
                resolveCountedGroupRequest,
                renderField: renderNothing,
                renderCollectionList: renderNothing,
            })}
            {props.snapshot ? <WidgetSnapshotNote /> : null}
        </View>
    );
}
