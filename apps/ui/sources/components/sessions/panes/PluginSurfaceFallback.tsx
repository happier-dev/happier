import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierSkeletonRows } from '@happier-dev/plugin-ui/presentation';
import { CollectionLoadingRows } from '@happier-dev/plugin-ui/components';

import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { PluginMachineExecutionChipPlacePendingContext } from '@/components/settings/machines/pluginMachineExecutionChipFit';
import { PluginSurfacePageHeaderContext } from '@/components/plugins/shared/pluginSurfaceInteractionAvailability';
import { PluginAppPageEntryLoading } from '@/components/plugins/shared/PluginAppPageEntryLoading';
import { PluginSurfaceFailureSummaryContext, usePublishPluginSurfaceStateTitle } from '@/components/plugins/shared/pluginSurfaceStateTitle';
import { PageFrame } from '@/components/ui/layout/PageFrame';
import { usePageSurfaceStateSize, useSurfaceStateCardSize } from '@/components/ui/surfaces/surfaceStateSize';
import { useSidePaneTextEdgePx } from '@/components/ui/lists/listPresentation';
import { Typography } from '@/constants/Typography';
import { useClaimedHostFailureNotice } from '@/components/ui/surfaces/claimableSurfaceNotice';
import { useSurfaceStateQuietActions } from '@/components/ui/surfaces/surfaceStateSize';
import {
    SurfaceStateCard,
    type SurfaceStateAction,
    type SurfaceStateAccessibilitySemantics,
} from '@/components/ui/surfaces/SurfaceStateCard';
import { WidgetFrameLoadingBody } from '@/components/widgets/frame/WidgetFrameLoadingBody';
import { useIsWidgetFrameBody } from '@/components/widgets/frame/widgetFrameBody';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import {
    isPluginSurfaceCauseOutsidePlugin,
    resolvePluginSurfaceStatePresentation,
    type PluginSurfacePresentationState,
    type PluginSurfaceStatePresentation,
} from '@/sync/domains/surfaces/copy';
import { t } from '@/text';
import { reload } from '@/updates/useWebUiDeploymentFreshness';
import { getSyncSingleton } from '@/sync/runtime/getSyncSingleton';
import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';

type PluginSurfaceFallbackState = Extract<PluginSurfacePresentationState, 'loading' | 'unavailable'>;

type PluginSurfaceFallbackPresentationOptions = Readonly<{
    state?: PluginSurfaceFallbackState;
    reasonCode?: string | null;
    reason?: string;
}>;

/** Search only the human copy drawn by the unavailable card, never its diagnostic disclosure. */
export function projectPluginSurfaceFallbackFindText(
    options: PluginSurfaceFallbackPresentationOptions = {},
): readonly Readonly<{ id: string; text: string; format: 'plain' }>[] {
    const { card } = resolvePluginSurfaceStatePresentation({
        state: options.state ?? 'unavailable',
        reasonCode: options.reasonCode,
    });
    if (!card || card.kind === 'loading') return [];
    const reason = options.reason ?? card.reason;
    return [
        { id: 'structured-unavailable-title', text: card.title, format: 'plain' },
        ...(reason ? [{ id: 'structured-unavailable-reason', text: reason, format: 'plain' as const }] : []),
    ];
}

/** Destination-shaped placeholder: enough list rows to read as the page that is coming. */
const LOADING_SKELETON_ROWS = 4;
const READING_LINE_GEOMETRY = Object.freeze({ insetStart: 0, insetEnd: 0, glyphColumn: 0, gap: 0 });

/**
 * The one action-selection rule for every plugin surface state card. The
 * shared presentation owner classifies the reason; the caller supplies only
 * the callbacks it really owns:
 *
 * - a transient reason gets Retry, and only when `onRetry` is a real host
 *   retry for the failing phase — never a Manage detour;
 * - a configuration reason gets the route-owned management callback under the
 *   semantic label (Manage plugin / Update / Enable);
 * - a plugin only another person has gets the way to install it;
 * - an unclassified reason gets Retry only when the renderer offers one.
 * - an Account acquisition refusal joins Sync's existing Availability queue
 *   before retrying the optional renderer-local mount.
 *
 * At most one action is returned, so a card never competes with itself.
 */
export function resolvePluginSurfaceStateAction(input: Readonly<{
    recoveryAction: PluginSurfaceStatePresentation['recoveryAction'];
    onRetry?: () => void;
    manageAction?: SurfaceStateAction;
    /** Where the person can get the plugin; absent when the Store cannot have it. */
    onInstall?: () => void;
}>): SurfaceStateAction | undefined {
    const semantic = input.recoveryAction;
    if (semantic?.kind === 'retry' && semantic.retryTarget === 'accountAvailability') {
        return { label: semantic.label, onPress: () => {
            void getSyncSingleton().refreshPluginAccountAvailability()
                .then(() => input.onRetry?.())
                // The acquisition owner publishes the typed failed state.
                .catch(() => {});
        } };
    }
    if (semantic === null) {
        return input.onRetry ? { label: t('common.retry'), onPress: input.onRetry } : undefined;
    }
    if (semantic.kind === 'retry') {
        return input.onRetry ? { label: semantic.label, onPress: input.onRetry } : undefined;
    }
    if (semantic.kind === 'reloadApp') {
        return { label: semantic.label, onPress: reload };
    }
    if (semantic.kind === 'install') {
        return input.onInstall ? { label: semantic.label, onPress: input.onInstall } : undefined;
    }
    return input.manageAction
        ? { label: semantic.label, onPress: input.manageAction.onPress }
        : undefined;
}

export function PluginSurfaceFallback(props: Readonly<{
    testID: string;
    /** A compact control is already inside its one pressable; keep cause copy, omit nested actions. */
    statePresentation?: 'control';
    /** Factual host-owned phase; terminal unavailability remains the default. */
    state?: PluginSurfaceFallbackState;
    /** Raw host/runtime diagnostic; the shared presentation owner localizes it. */
    reasonCode?: string | null;
    /** Content-free host cause, disclosed only in Details. */
    diagnosticDetail?: string | null;
    /** Already-localized declaration text; never an untrusted runtime diagnostic. */
    reason?: string;
    /** Caller-owned plugin management route; shown only when management is the fix. */
    action?: SurfaceStateAction;
    /** Host-owned retry of the failing phase; shown only for transient reasons. */
    onRetry?: () => void;
    /** Dynamic mount states announce through the shared surface-state owner. */
    accessibilitySemantics?: SurfaceStateAccessibilitySemantics;
    /** Glyph-only decoration; semantic title and reason remain the shared owner's strings. */
    renderText?: (field: 'title' | 'reason', text: string) => React.ReactNode;
    /** The plugin's display name, so a whole-page card says which plugin failed. */
    subjectName?: string;
}>): React.ReactElement {
    const presentation = resolvePluginSurfaceStatePresentation({
        state: props.state ?? 'unavailable',
        reasonCode: props.reasonCode,
        subjectName: props.subjectName,
    });
    // On a plugin page route that has loaded nothing, the page keeps its identity (title, mark, the
    // route's Back) above the state, in the page column the loaded page will use, like the offline
    // state (`PluginSurfaceInteractionBoundary`). Mounted content resets this to null.
    const pageIdentity = React.useContext(PluginSurfacePageHeaderContext);
    const summaryTitle = React.useContext(PluginSurfaceFailureSummaryContext);
    const pageHeader = pageIdentity?.header;
    // A page route that loaded nothing is a page-level state: it takes the page step (and its failed scene).
    const pageStateSize = usePageSurfaceStateSize();
    // The placement this surface is mounted into: a line placement (a task's Notes) holds one reading line.
    const placementSize = useSurfaceStateCardSize();
    const card = presentation.card;
    if (!card) {
        throw new Error('plugin_surface_unavailable_presentation_missing_card');
    }
    // The host's line about this body (a widget's Machine notice) and this failure are one failure, said once.
    const hostNotice = useClaimedHostFailureNotice(card.kind !== 'loading', isPluginSurfaceCauseOutsidePlugin(props.reasonCode));
    const inWidget = useSurfaceStateQuietActions();
    const inWidgetFrame = useIsWidgetFrameBody();
    const title = hostNotice?.sentence ?? card.title;
    usePublishPluginSurfaceStateTitle(card.kind === 'loading' ? null : title);
    const action = card.kind === 'loading' ? undefined : hostNotice && hostNotice.action !== undefined
        ? hostNotice.action ?? undefined : resolvePluginSurfaceStateAction({
            recoveryAction: presentation.recoveryAction, onRetry: props.onRetry, manageAction: props.action,
        });
    const commands = useCurrentUiContextLocalCommands(action ? [{ key: 'recovery', title: action.label,
        invoke: async () => { await action.onPress(); } }] : [], { contextKey: props.testID, unbound: 'local' });
    if (props.statePresentation === 'control') {
        return <View>
            <SurfaceStateCard testID={props.testID} size="line" kind={card.kind}
                title={card.reason ?? card.title} accessibilitySemantics={card.accessibilitySemantics} />
            {props.reasonCode ? <View testID={`${props.testID}-diagnostic-${props.reasonCode}`}
                accessibilityElementsHidden importantForAccessibility="no-hide-descendants" /> : null}
        </View>;
    }
    if (card.kind === 'loading') {
        if (inWidgetFrame) return <View testID={props.testID}>
            <WidgetFrameLoadingBody testID={`${props.testID}-loading-skeleton`} accessibilityLabel={card.title} />
            <PluginSurfaceLoadingDiagnostic testID={props.testID} diagnosticCode={presentation.diagnosticCode} />
        </View>;
        const skeleton = (
            <PluginSurfaceLoadingSkeleton
                testID={props.testID}
                accessibilityLabel={card.title}
                diagnosticCode={presentation.diagnosticCode}
                shape={pageIdentity?.loadingFrame ?? (placementSize === 'line' ? 'line' : 'column')}
            />
        );
        const loadingHeader = pageHeader ? <PluginMachineExecutionChipPlacePendingContext.Provider value>
            {pageIdentity?.loadingHeader ?? pageHeader}
        </PluginMachineExecutionChipPlacePendingContext.Provider> : null;
        if (pageIdentity?.entryDismissHref != null) {
            return <PluginAppPageEntryLoading testID={props.testID} accessibilityLabel={card.title} header={loadingHeader}
                dismissHref={pageIdentity.entryDismissHref}>
                {skeleton}
            </PluginAppPageEntryLoading>;
        }
        if (!pageHeader) return skeleton;
        // A Collection page fills its content area under its toolbar; every other page sits in the page column.
        return pageIdentity?.loadingFrame === 'collection'
            ? <View style={{ flex: 1 }}>{loadingHeader}{skeleton}</View>
            : <PageFrame content="column" style={{ flex: 1 }}>{loadingHeader}{skeleton}</PageFrame>;
    }
    if (hostNotice?.replacement) return <>{pageHeader}{hostNotice.replacement}</>;
    return (
        <>
        {pageHeader}
        <SurfaceStateCard
            testID={props.testID}
            replacesContent
            kind={hostNotice ? 'unavailable' : card.kind}
            size={hostNotice && !inWidget ? 'line' : pageHeader ? pageStateSize : undefined}
            title={title}
            summaryTitle={summaryTitle}
            titleContent={props.renderText?.('title', title)}
            reason={hostNotice ? undefined : props.reason ?? card.reason}
            reasonContent={!hostNotice && (props.reason ?? card.reason) ? props.renderText?.('reason', (props.reason ?? card.reason)!) : undefined}
            diagnosticCode={presentation.diagnosticCode}
            diagnosticDetail={props.diagnosticDetail}
            action={action ? { ...action, onPress: () => { void commands.invoke('recovery'); } } : undefined}
            accessibilitySemantics={props.accessibilitySemantics ?? card.accessibilitySemantics}
        />
        </>
    );
}

/**
 * Loading is not a problem to explain: the placeholder takes the shape of the
 * list the plugin page will draw, with no copy and no action, and is announced
 * once as a busy region. Its reason stays on the testID marker for QA only.
 * In a line placement it is the one reading line the loaded surface draws there,
 * so nothing below it moves when the surface lands (delta check 38).
 */
function PluginSurfaceLoadingSkeleton(props: Readonly<{
    testID: string;
    accessibilityLabel: string;
    diagnosticCode: string | null;
    shape: 'column' | 'collection' | 'collection-detail' | 'line';
}>): React.ReactElement {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const reducedMotion = useReducedMotionPreference();
    const readingLine = Typography.variant('reading').lineHeight;
    const paneEdgePx = useSidePaneTextEdgePx();
    return (
        <View testID={props.testID} style={props.shape === 'line' ? undefined
            : { flex: 1, paddingTop: props.shape === 'column' ? pluginTheme.spacing.small : 0,
                // In a side pane the loaded list stands on the pane's text edge, so its stand-ins do too.
                paddingHorizontal: props.shape === 'column' && paneEdgePx !== undefined
                    ? Math.max(0, paneEdgePx - pluginTheme.spacing.medium) : 0 }}>
            {props.shape === 'line' ? (
                <HappierSkeletonRows
                    testID={`${props.testID}-loading-skeleton`}
                    rows={1}
                    lines={1}
                    rowHeight={readingLine}
                    lineHeights={[readingLine]}
                    // The line stands on the placement's own text edge: no glyph, no row inset.
                    geometry={READING_LINE_GEOMETRY}
                    theme={pluginTheme}
                    accessibilityLabel={props.accessibilityLabel}
                    reducedMotion={reducedMotion}
                />
            ) : props.shape !== 'column' ? (
                <CollectionLoadingRows
                    testID={`${props.testID}-loading-skeleton`}
                    rowGeometry={props.shape === 'collection-detail' ? 'list' : 'table'}
                    theme={pluginTheme}
                    accessibilityLabel={props.accessibilityLabel}
                    reducedMotion={reducedMotion}
                />
            ) : (
                <HappierSkeletonRows
                    testID={`${props.testID}-loading-skeleton`}
                    rows={LOADING_SKELETON_ROWS}
                    theme={pluginTheme}
                    accessibilityLabel={props.accessibilityLabel}
                    reducedMotion={reducedMotion}
                />
            )}
            <PluginSurfaceLoadingDiagnostic testID={props.testID} diagnosticCode={props.diagnosticCode} />
        </View>
    );
}

function PluginSurfaceLoadingDiagnostic(props: Readonly<{ testID: string; diagnosticCode: string | null }>): React.ReactElement | null {
    if (!props.diagnosticCode) return null;
    return <View
        testID={`${props.testID}-diagnostic-${props.diagnosticCode}`}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: 0, height: 0 }}
    />;
}
