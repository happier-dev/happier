import * as React from 'react';
import { View } from 'react-native';
import { HappierDataValuesMenuContext } from '@happier-dev/plugin-ui/presentation';
import { PluginUiScrollActivityProvider, type PluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import { resolveHomeHubCardPresentation } from '@/components/hub/HomeHubSectionList';
import { useIsFocused } from '@/components/appShell/workspace/destinationRoute';
import { WorkspaceLocalChromeContext } from '@/components/appShell/workspace/WorkspaceRouteHostingContext';
import { useLayoutPresentationActive, usePresentedValue } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';

import { useAppShellPluginUiProjection, useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { WidgetSurface, type WidgetSurfaceProps } from '@/components/widgets/surface/WidgetSurface';
import type { WidgetInputBindingsV1, WidgetSizeV1, WidgetInstanceV1, WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { stableJsonStringify } from '@/utils/json/stableJsonStringify';
import { useMeasuredNearViewport } from '@/components/widgets/nearViewport';
import { isBuiltinWidgetSwitchedOff, readWidgetFrameCaptionNamed, readWidgetFrameSourcePolicy, readWidgetHomeFrameHold, readWidgetSourcePluginName, widgetCandidateHoldsHtml, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { useAtmosphereMoments } from '@/components/atmosphere/atmosphereMoments';
import { t } from '@/text';

import { useActivateAppDestination, useCompactAppDestinations, type CompactAppPluginDestination } from '@/components/appShell/destinations/compactAppDestinationCatalog';
import { WidgetFrame, type WidgetFrameProps, type WidgetFrameStyle } from '@/components/widgets/frame/WidgetFrame';
import { useWidgetFramePlacementDemand, WidgetFrameInstanceIdContext } from '@/components/widgets/frame/widgetFrameDemand';
import { useWidgetFrameTitle } from '@/components/widgets/frame/widgetFrameTitle';
import { useWidgetBodyLastHeight } from '@/components/widgets/frame/widgetFrameBody';
import { useWidgetInstanceBindingLabel } from '@/components/widgets/surface/useWidgetInstanceBindingLabel';
import { useWidgetCarriedIdentity } from '@/components/widgets/surface/widgetCarriedIdentity';
import { WidgetFrameBodyCaptionContext, WidgetFrameBodyIdentityContext, WidgetFrameBodyMetaContext, type WidgetFrameBodyIdentity } from '@/components/widgets/frame/widgetFrameBodyCaption';
import { widgetGroupFollowSource } from '@/components/widgets/group/widgetGroupInputs';
import { useIsTablet } from '@/utils/platform/responsive';
import { EntityDropSettledFeedback, type EntityDropSettledMatch } from '@/components/ui/treeDragDrop/ui/EntityDropSettledFeedback';
import { useSessionSurfaceEntityDrag, useSessionSurfaceCarriedStyle, SessionSurfaceEntityDragHandle, SessionSurfaceEntityTargetFeedback, type SessionSurfaceEntityBinding } from '@/components/sessions/board/SessionSurfaceEntityDrag';


/**
 * One plugin widget on Home, in the host widget frame: the widget's mark, title and plugin, the
 * section menu, the widget's `content` presentation as the body, and "Open <plugin>" when the plugin
 * has one page to open. The plugin's body draws its own rows and states (loading, empty, error,
 * stale); the frame keeps their room.
 *
 * Its body is built while Home is visible and the section is near the viewport;
 * otherwise it keeps its place (the height it last had) and holds no plugin execution, Host API
 * binding or subscription. A hidden retained Home keeps the body it last presented, without live demand.
 * The widget's data lives inside that body, so a change there re-renders
 * this section alone — never the hub or its sibling sections.
 */
export const HubWidgetSection = React.memo(function HubWidgetSection(props: Readonly<{
    widget?: WidgetCandidate;
    instance: WidgetInstanceV1;
    size?: WidgetSizeV1;
    /** Alone in its row of a two-up grid: it presents at its full-row size (same height), the saved size untouched. */
    ownsRow?: boolean;
    /** In Home's row of three smalls: it presents at its column's regular height, the saved size untouched. */
    inRowOfThree?: boolean;
    /** Leads Home's cards on its own row (58d AF1): full width at its content's height, the saved size untouched. */
    leads?: boolean;
    menu: React.ReactNode;
    /** The menu's owner takes the exact values of the card's charts as entries; absent, a chart draws its own line. */
    lendValues?: React.ContextType<typeof HappierDataValuesMenuContext>;
    accessory?: React.ReactNode;
    /** Card or plain: this section's override, else Home's Appearance default (resolved by the slot). */
    frameStyle: WidgetFrameStyle;
    /** The page's scroll host; without one the body is always built. */
    tracker: PluginUiScrollActivityTracker | null;
    testID: string;
    /** While renaming, the field takes the title's place. */
    titleEditor?: React.ReactElement | null;
    /** The card's repair line opens this copy's Edit inputs (lab dagent ST). */
    onRepairInputs?: () => void;
    entityDrag?: SessionSurfaceEntityBinding;
    /** Inside a group: drawn plain with no hairline of its own; the group draws the dividers. */
    grouped?: boolean;
    /**
     * A page section hosts this widget (Settings › Overview): the section draws the title, the sheet
     * and any link row, so the frame draws no header, mark, source or footer of its own, sizes to its
     * body (a page is content height: no reserved empty rows) and keeps its content on the rows' edge.
     */
    sectionHost?: boolean;
    /** The move handle shows (Home is being customized); in view mode a hover pointer drags the card itself. */
    showGrip?: boolean;
    preview?: boolean;
    groupBindings?: WidgetInputBindingsV1;
    /** It follows its group's value: the source line says so instead of naming the plugin. */
    followSource?: Readonly<{ value: string; wide: boolean; /** The group's own header names the value: this widget does not repeat it. */ groupNamesValue: boolean }>;
}>) {
    const localChrome = React.useContext(WorkspaceLocalChromeContext);
    const prepainting = props.preview === true || localChrome !== null;
    const focused = useIsFocused();
    const presented = useLayoutPresentationActive();
    const phone = !useIsTablet();
    const descriptor = props.widget ?? null;
    // Only the plugin's name: the projection's other facts never redraw this card.
    const pluginName = useAppShellPluginUiProjection(value => readWidgetSourcePluginName(value.pluginUiProjection, descriptor))
        ?? t('sessionBoard.item.pluginUnavailable.title');
    const { title: frameTitle, onDefinitionRead } = useWidgetFrameTitle(props.instance, descriptor);
    // Copies are named by what they are bound to, in the source slot (lab dbind H, N1).
    const bindingLabel = useWidgetInstanceBindingLabel(props.instance, descriptor);
    const definition = props.instance.definition;
    const { holdsFootprint, keepsTitle } = readWidgetHomeFrameHold(definition);
    // A card whose body names what it shows never says its binding or plugin in that place first.
    const bodyNamesSource = readWidgetFrameSourcePolicy(definition, HOME_OWNER) === 'bodyCaption';
    const defaultCaption = definition.kind === 'builtin' && definition.id === 'usage_capacity'
        ? t('usage.board.plans.capacityCaption')
        : bodyNamesSource ? null : bindingLabel ?? (descriptor && definition.kind !== 'builtin' ? pluginName : null);
    // Until the body names it, the line it will fill keeps its room.
    const holdsCaption = bodyNamesSource && defaultCaption === null
        && readWidgetFrameCaptionNamed(definition, props.instance.bindings, false);
    // The body may name what it shows ("Tokens by agent · last 7 days"), as it does in every area.
    const [bodyCaption, setBodyCaption] = React.useState<string | null>(null);
    // …and may say its one live fact in the header's meta slot ("1 needs you").
    const [bodyMeta, setBodyMeta] = React.useState<React.ReactNode>(null);
    // …and, when nobody named the widget, its name and mark ("CPU", not the generic "Metric").
    const [bodyIdentity, setBodyIdentity] = React.useState<WidgetFrameBodyIdentity | null>(null);
    const lentIdentity = props.instance.displayName == null && !keepsTitle ? bodyIdentity : null;
    // A built-in withdrawn by its own switch (Your Home's atmosphere moment) keeps its place in the layout, undrawn.
    const switchedOff = isBuiltinWidgetSwitchedOff(props.instance.definition, useAtmosphereMoments());
    const followed = props.followSource?.value;
    const groupNamesValue = props.followSource?.groupNamesValue === true;
    const roomy = props.followSource?.wide === true || phone;
    const groupFollowSource = React.useMemo(
        () => followed && !groupNamesValue ? widgetGroupFollowSource(followed, roomy) : undefined,
        [followed, groupNamesValue, roomy],
    );
    // A widget whose plugin is not here says that once, in its body.
    const source = groupNamesValue ? bodyCaption ?? undefined
        : groupFollowSource ?? bodyCaption ?? defaultCaption ?? undefined;
    const savedSize = props.size ?? 'medium';
    // Carried, the card keeps its mark and says its source and the size it keeps (lab wgdnd 1).
    const carried = useWidgetCarriedIdentity({ kind: 'widget', mark: descriptor?.icon ?? 'squares-four',
        source: typeof source === 'string' || source === undefined ? source : source.text, size: savedSize });
    const entityDrag = React.useMemo(() => props.entityDrag ? { ...props.entityDrag, ...carried } : null, [carried, props.entityDrag]);
    const drag = useSessionSurfaceEntityDrag(focused ? entityDrag : null);
    const carriedStyle = useSessionSurfaceCarriedStyle(drag);
    const sectionRef = React.useRef<View>(null);
    const { near, measured, measure } = useMeasuredNearViewport(props.tracker, sectionRef, presented, props.instance.id);
    const lastBodyHeight = useWidgetBodyLastHeight();
    // A hidden retained tab keeps the body it last showed (its demand withdraws with presentation), so
    // showing the tab again rebuilds nothing.
    const active = usePresentedValue(presented && near);
    const demandBuiltinId = definition.kind === 'builtin' ? definition.id
        : descriptor?.authoredDefinition?.body.kind === 'builtin' ? descriptor.authoredDefinition.body.id : undefined;
    useWidgetFramePlacementDemand(props.instance.id, demandBuiltinId,
        prepainting || switchedOff || !presented ? false : measured ? active : null);
    // Home's one placement rule (built-in cards present through it too).
    const widgetPresentation = React.useMemo(() => resolveHomeHubCardPresentation(savedSize, {
        ownsRow: props.ownsRow === true, inRowOfThree: props.inRowOfThree === true, leads: props.leads === true,
    }, descriptor?.sizeDeclaration), [savedSize, props.ownsRow, props.inRowOfThree, props.leads, descriptor?.sizeDeclaration]);
    const { size } = widgetPresentation;

    const { onBodyLayout } = lastBodyHeight;

    const body = React.useMemo(() => ({
        kind: 'content' as const,
        children: active && !prepainting ? (
            // Fills the frame's body room so a state replacing the body sits balanced in the card.
            <View testID={`${props.testID}.body`} onLayout={onBodyLayout} style={{ flexGrow: 1 }}>
                <WidgetFrameBodyCaptionContext.Provider value={setBodyCaption}>
                <WidgetFrameBodyMetaContext.Provider value={setBodyMeta}>
                <WidgetFrameBodyIdentityContext.Provider value={keepsTitle ? null : setBodyIdentity}>
                    <PluginUiScrollActivityProvider tracker={props.tracker}>
                        <HappierDataValuesMenuContext.Provider value={props.lendValues ?? null}>
                        <WidgetFrameInstanceIdContext.Provider value={props.instance.id}>
                            <HubWidgetBody widget={descriptor ?? undefined} instance={props.instance} groupBindings={props.groupBindings} size={size} onRepairInputs={props.onRepairInputs} onDefinitionRead={onDefinitionRead} testID={`${props.testID}.widget`} />
                        </WidgetFrameInstanceIdContext.Provider>
                        </HappierDataValuesMenuContext.Provider>
                    </PluginUiScrollActivityProvider>
                </WidgetFrameBodyIdentityContext.Provider>
                </WidgetFrameBodyMetaContext.Provider>
                </WidgetFrameBodyCaptionContext.Provider>
            </View>
        ) : (
            // The body's last height, so leaving and returning never moves the page.
            <View testID={`${props.testID}.deferred`} style={{ minHeight: lastBodyHeight.read() }} />
        ),
    }), [active, prepainting, lastBodyHeight, onBodyLayout, onDefinitionRead, props.testID, descriptor, props.instance, props.groupBindings, props.onRepairInputs, props.tracker, props.lendValues, size, keepsTitle]);

    const settledMatch = React.useMemo<EntityDropSettledMatch>(() => ({
        item: item => item.kind === 'home-section' && item.sectionId === props.instance.id,
    }), [props.instance.id]);
    if (switchedOff) return null;
    const pluginId = props.sectionHost ? undefined : props.widget?.surface?.pluginId;
    const frame = (
        <WidgetFrame
            testID={`${props.testID}.frame`}
            frameStyle={props.frameStyle}
            placement="home"
            widgetPresentation={widgetPresentation}
            {...(props.sectionHost ? { title: null } : {
                mark: lentIdentity?.mark ?? descriptor?.icon ?? 'squares-four',
                title: props.titleEditor ?? lentIdentity?.title ?? frameTitle,
                source,
                ...(holdsCaption ? { sourcePlacement: 'below' as const, sourceHeld: true } : {}),
                meta: bodyMeta,
            })}
            grouped={props.grouped === true || props.sectionHost === true}
            fill
            // A page section sizes to its body like a Home card does, though it draws grouped.
            bodyHeight={props.sectionHost ? 'content' : holdsFootprint ? 'footprint' : undefined}
            {...(props.entityDrag && props.showGrip ? { leading: <SessionSurfaceEntityDragHandle drag={drag} title={props.entityDrag.title} testID={`${props.testID}.move`} /> } : {})}
            menu={props.menu}
            accessory={props.accessory}
            livePicture={widgetCandidateHoldsHtml(descriptor)}
            body={body}
        />
    );
    return (
        <View ref={node => { sectionRef.current = node; drag.ref(node); }} collapsable={false} testID={props.testID} onLayout={() => { measure(); drag.onLayout(); }} style={[styles.cell, carriedStyle]}>
            {/* A released move that came back keeps its one line under this card, where it was let go. */}
            <EntityDropSettledFeedback runtime={drag.runtime} match={settledMatch} fill testID={`${props.testID}.drop-feedback`}>
                {pluginId ? <PluginWidgetPageFooter pluginId={pluginId} pluginName={pluginName} frame={frame} /> : frame}
            </EntityDropSettledFeedback>
            <SessionSurfaceEntityTargetFeedback drag={drag} testID={`${props.testID}.drop`} />
        </View>
    );
});

/** Only an installed plugin card can lead to an App page. */
function PluginWidgetPageFooter({ pluginId, pluginName, frame }: Readonly<{
    pluginId: string;
    pluginName: string;
    frame: React.ReactElement<WidgetFrameProps>;
}>) {
    const destinations = useCompactAppDestinations();
    const activate = useActivateAppDestination();
    const footer = React.useMemo<WidgetFrameProps['footer']>(() => {
        const pages = destinations.filter((destination): destination is CompactAppPluginDestination =>
            destination.kind === 'plugin' && destination.container === 'appPage'
            && destination.destination.pluginId === pluginId && destination.availability === 'available');
        const page = pages.length === 1 ? pages[0] : undefined;
        return page ? { kind: 'open', label: t('homeWidgets.open', { destination: pluginName }), onPress: () => { activate(page); } } : null;
    }, [activate, destinations, pluginId, pluginName]);
    return React.cloneElement(frame, { footer });
}

/** The mounted body: the one installed-widget arm, against the app shell's plugin projection. */
function HubWidgetBody(props: Readonly<{ widget?: WidgetCandidate; instance: WidgetInstanceV1; groupBindings?: WidgetInputBindingsV1; size: WidgetSizeV1; onRepairInputs?: (() => void) | undefined; onDefinitionRead?: WidgetSurfaceProps['onDefinitionRead']; testID: string }>) {
    const runtime = useAppShellPluginUiProjectionCurrentness();
    const accountScope = useActiveServerAccountScope();
    const scope = React.useMemo<WidgetSurfaceRefV1 | null>(() => accountScope
        ? { ...accountScope, owner: HOME_OWNER } : null, [accountScope]);
    if (!scope) return null;
    return (
        <WidgetSurface
            scope={scope}
            instance={props.instance}
            descriptor={props.widget ?? null}
            providedContext={EMPTY_CONTEXT}
            groupBindings={props.groupBindings}
            recordRevision={stableJsonStringify(props.instance)}
            presentation="content"
            size={props.size}
            appRuntime={runtime}
            onDefinitionRead={props.onDefinitionRead}
            {...(props.onRepairInputs ? { onRepairInputs: props.onRepairInputs } : {})}
            testID={props.testID}
        />
    );
}

const EMPTY_CONTEXT = Object.freeze({});
const HOME_OWNER = Object.freeze({ kind: 'home' } as const);

const styles = {
    // The frame fills its grid cell, so cards in one row share a height.
    cell: { flexGrow: 1 },
} as const;
