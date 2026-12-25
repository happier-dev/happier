import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { Switch } from '@/components/ui/forms/Switch';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Typography } from '@/constants/Typography';
import { HomeHubLayoutIntentSchema } from '@happier-dev/protocol/home';
import { EntityFlatReorderList, EntityFlatReorderRow, settleEntityReorderWrite, entityReorderPreview, entityReorderRefused, type EntityFlatReorderBinding } from '@/components/ui/treeDragDrop/ui/EntityFlatReorder';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { resolveWidgetInstanceTitle, type WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { WidgetFrameTitleSkeleton } from '@/components/widgets/frame/widgetFrameTitle';
import { useAppShellPluginUiProjection, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { normalizeWidgetSizeForSurfaceV1, resolveWidgetSizeChoicesV1 } from '@happier-dev/protocol/widgets';
import { WidgetSizeControl } from '@/components/widgets/frame/WidgetSizeControl';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { t, usePreferredLanguage } from '@/text';

import { findHomeHubBuiltinSection } from '../homeHubSections';
import { homeChildTitle, homeHubSectionTitle } from '../homeHubSectionTitles';
import type { HomeHubSection } from './homeHubLayout';
import { useHomeHubLayout, type HomeHubLayout } from './useHomeHubLayout';
import { WIDGET_GROUP_ICON, resolveWidgetGroupCopyPositions, resolveWidgetGroupNamesAmong, type WidgetGroupCopyPosition } from '@/components/widgets/group/widgetGroupMenu';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { HomeReachabilityGate } from '@/components/navigation/connectionStatus/HomeReachabilityGate';
import { useHomeHubLayoutWritePending, useHomeHubSectionVisibilityPending } from './useHomeHubArtifactLayout';

type EditorRow = Readonly<{ id: string; section: HomeHubSection<WidgetCandidate>; title: string | null }>;
const selectTitleFacts = (value: AppShellPluginUiProjectionValue) =>
    ({ pluginUiProjection: value.pluginUiProjection, phase: value.phase });

/**
 * Home's sections as one list: the built-in sections and the widgets plugins offer, each named with
 * its source. A grip moves a section with drag, staged keyboard or the chooser; a switch shows or
 * hides it; "Start a session" and "Needs your attention" are always shown. Dismissed setup steps
 * come back from the last row. Everything is saved on the Account, so the page behind updates
 * live. Home's Customize bar ("Sections") and Settings → Appearance render this one editor.
 *
 * A group is one row here, to reorder. Its name, width and ⋯ belong to its bar on the page.
 */
export const HomeLayoutEditor = React.memo(function HomeLayoutEditor(props: Readonly<{
    title?: string;
    /** `popover`: the list opened from Home's Customize bar, headed by its own title, Reset and purpose line. */
    presentation?: 'section' | 'popover';
}>) {
    const layout = useHomeHubLayout();
    const isWriting = useHomeHubLayoutWritePending();
    const scope = useActiveServerAccountScope();
    const language = usePreferredLanguage();
    const { pluginUiProjection, phase } = useAppShellPluginUiProjection(selectTitleFacts);
    const projectionPending = phase === 'establishing';
    const previousRowsRef = React.useRef<Map<string, EditorRow>>(new Map());
    const rows: readonly EditorRow[] = React.useMemo(() => {
        void language;
        const previousById = previousRowsRef.current;
        const nextById = new Map<string, EditorRow>();
        const nextRows = layout.sections.map(section => {
            const title = section.kind === 'widget'
                ? resolveWidgetInstanceTitle(section.instance, section.widget, { pluginUiProjection, projectionPending })
                : homeHubSectionTitle(section);
            const prev = previousById.get(section.id);
            const unchanged = prev !== undefined
                && prev.title === title
                && prev.section.kind === section.kind
                && prev.section.hidden === section.hidden
                && prev.section.hideable === section.hideable
                && (section.kind === 'group'
                    ? prev.section.kind === 'group' && prev.section.children.length === section.children.length
                    : section.kind === 'widget'
                        ? prev.section.kind === 'widget' && prev.section.size === section.size && prev.section.widget === section.widget
                        : true);
            const entry: EditorRow = unchanged ? prev : { id: section.id, section, title };
            nextById.set(section.id, entry);
            return entry;
        });
        previousRowsRef.current = nextById;
        return nextRows;
    }, [layout.sections, pluginUiProjection, projectionPending, language]);
    // Resolve every group's copy position and disambiguated name once per layout (O(G)).
    const previousCopiesRef = React.useRef<Map<string, WidgetGroupCopyPosition | null>>(new Map());
    const groupCopies = React.useMemo(() => {
        const groupRows = rows.flatMap(entry => entry.section.kind === 'group' ? [{ id: entry.id, title: entry.title ?? '' }] : []);
        const raw = resolveWidgetGroupCopyPositions(groupRows, entry => entry.title);
        const previousById = previousCopiesRef.current;
        const retained = new Map<string, WidgetGroupCopyPosition | null>();
        for (const [id, next] of raw) {
            const prev = previousById.get(id);
            if (prev === next || (prev && next && prev.index === next.index && prev.total === next.total)) {
                retained.set(id, prev);
            } else {
                retained.set(id, next);
            }
        }
        previousCopiesRef.current = retained;
        return retained;
    }, [rows]);
    // A group's name among the groups that share it, the label its rows, chooser and dock all use.
    const previousPlacedRef = React.useRef<readonly Readonly<{ id: string; title: string }>[]>([]);
    const placed = React.useMemo(() => {
        void language;
        const childTitle = homeChildTitle(layout.sections);
        const groupNames = resolveWidgetGroupNamesAmong(layout.items, childTitle);
        const next = rows.map(({ section, title }) => ({
            id: section.id,
            title: section.kind === 'group' ? (groupNames.get(section.group.id) ?? title ?? t('common.loading')) : title ?? t('common.loading'),
        }));
        const prev = previousPlacedRef.current;
        if (prev.length === next.length && prev.every((entry, index) => entry.id === next[index]!.id && entry.title === next[index]!.title)) {
            return prev;
        }
        previousPlacedRef.current = next;
        return next;
    }, [layout.sections, layout.items, rows, language]);
    const onSetHidden = useEventCallback((...[id, hidden]: Parameters<HomeHubLayout['setHidden']>) => layout.setHidden(id, hidden));
    const onSetSize = useEventCallback((...[id, size]: Parameters<HomeHubLayout['setSize']>) => layout.setSize(id, size));
    const projectMove = useEventCallback((...[sectionId, position]: Parameters<NonNullable<EntityFlatReorderBinding['projectMove']>>) => {
        try { return layout.projectMove(sectionId, position); }
        catch { return null; }
    });
    const executeMove = useEventCallback(async (...[effect]: Parameters<EntityFlatReorderBinding['execute']>): ReturnType<EntityFlatReorderBinding['execute']> => {
        if (!scope) return { status: 'refused', reason: { code: 'reorder_scope_unavailable', message: t('entityDragDrop.reasons.gone') } };
        const input = effect.input;
        const intent = HomeHubLayoutIntentSchema.safeParse(input && typeof input === 'object' && 'intent' in input ? input.intent : undefined);
        if (effect.actionId !== 'home.hub.layout.update' || !intent.success || intent.data.kind !== 'move_to') {
            return { status: 'refused', reason: { code: 'reorder_invalid_intent', message: t('entityDragDrop.reasons.gone') } };
        }
        const move = intent.data;
        return settleEntityReorderWrite(() => layout.moveTo(move.sectionId, move.position));
    });
    const binding = React.useMemo<EntityFlatReorderBinding>(() => ({
        scope, kind: 'home-section', items: placed,
        getItem: (id) => scope && placed.some(item => item.id === id) ? { kind: 'home-section', scope, sectionId: id } : null,
        getSourceId: (item) => item.kind === 'home-section' ? item.sectionId : null,
        projectMove,
        resolve: (sectionId, position) => {
            if (!scope) return entityReorderRefused('reorder_scope_unavailable');
            const ids = placed.map(item => item.id);
            const next = projectMove(sectionId, position);
            if (!next) return entityReorderRefused('reorder_member_gone');
            if (next.every((id, index) => id === ids[index])) return entityReorderRefused('same-position');
            return { status: 'allowed', effect: { actionId: 'home.hub.layout.update', input: { intent: { kind: 'move_to', sectionId, position } }, preview: entityReorderPreview(position, placed) } };
        },
        execute: executeMove,
    }), [executeMove, placed, projectMove, scope]);

    // These in-place events keep failures in the mounted queue-owned error/retry controls below.
    const confirmReset = async () => {
        if (await Modal.confirm(t('homeIndex.resetConfirmTitle'), t('homeIndex.resetConfirmBody'), {
            confirmText: t('homeIndex.reset'), destructive: true,
        })) await layout.reset();
    };
    const reset = (
        <SectionActionButton
            testID="home-layout.reset"
            title={t('homeIndex.reset')}
            icon="arrow-arc-left"
            disabled={layout.isDefault}
            onPress={() => { void confirmReset().catch(() => {}); }}
        />
    );
    const popover = props.presentation === 'popover';

    return (
        <>
            {popover ? (
                <View style={styles.popoverHeader}>
                    <View style={styles.popoverTitleRow}>
                        <Text style={styles.popoverTitle} accessibilityRole="header">{t('homeIndex.sections')}</Text>
                        {reset}
                    </View>
                    <Text style={styles.popoverDescription}>{t('homeIndex.customizeDescription')}</Text>
                </View>
            ) : null}
        <ItemGroup
            // In the popover the rows sit on the popover's own surface, at list density (lab I6).
            {...(popover ? { surface: 'none' as const, density: 'compact' as const } : {
                title: props.title ?? t('homeIndex.customizeTitle'),
                description: t('homeIndex.customizeDescription'),
                action: reset,
            })}
        >
            {isWriting && scope ? <HomeReachabilityGate variant="line" relevantServerIds={[scope.serverId]}>{null}</HomeReachabilityGate> : null}
            {layout.status === 'error' ? (
                <SurfaceStateCard
                    testID="home-layout.save-error"
                    kind="error"
                    size="line"
                    title={resolveActionExecutionFailureMessage({ ok: false, errorCode: layout.errorCode }, t('common.error'))!}
                    diagnosticCode={layout.errorCode}
                    action={{ label: t('common.retry'), onPress: layout.retry, testID: 'home-layout.retry', disabled: isWriting }}
                    secondaryAction={layout.canCancelFailedIntent ? {
                        label: t('common.cancel'), onPress: layout.cancelFailedIntent, testID: 'home-layout.cancel',
                        disabled: isWriting,
                    } : undefined}
                    accessibilitySemantics="alert"
                />
            ) : null}
            <EntityFlatReorderList binding={binding} testID="home-layout.reorder" alwaysOrganizing>
                {rows.map((row, index) => (
                    <EditorRowView
                        key={row.id}
                        row={row}
                        copy={groupCopies.get(row.id) ?? null}
                        setHidden={onSetHidden}
                        setSize={onSetSize}
                        projectionPending={projectionPending}
                        showDivider={index < rows.length - 1 || layout.hiddenSetupStepCount > 0}
                    />
                ))}
            </EntityFlatReorderList>
            {layout.hiddenSetupStepCount > 0 ? (
                <Item
                    testID="home-layout.hiddenSetupSteps"
                    title={t('homeIndex.hiddenSetupSteps')}
                    detail={t('homeIndex.showAgain', { count: layout.hiddenSetupStepCount })}
                    showChevron={false}
                    onPress={() => layout.showHiddenSetupSteps().catch(() => {})}
                />
            ) : null}
        </ItemGroup>
        </>
    );
});

function rowIcon(row: EditorRow): IconName {
    if (row.section.kind === 'group') return WIDGET_GROUP_ICON;
    if (row.section.kind === 'widget') return row.section.widget?.icon ?? 'squares-four';
    return findHomeHubBuiltinSection(row.section.id)?.icon ?? 'squares-four';
}

function rowSubtitle(row: EditorRow, copy: WidgetGroupCopyPosition | null, projectionPending: boolean): string {
    if (row.section.kind === 'group') {
        const count = row.section.children.length;
        return copy ? t('widgetFrame.groupCopyOf', { count, ...copy }) : t('widgetFrame.groupCount', { count });
    }
    if (row.section.kind === 'widget') return row.section.widget?.pluginName
        ?? t(projectionPending ? 'common.loading' : 'sessionBoard.item.pluginUnavailable.title');
    return findHomeHubBuiltinSection(row.section.id)?.description() ?? t('homeIndex.builtIn');
}

const EditorRowView = React.memo(function EditorRowView(props: Readonly<{
    row: EditorRow;
    copy: WidgetGroupCopyPosition | null;
    setHidden: HomeHubLayout['setHidden'];
    setSize: HomeHubLayout['setSize'];
    projectionPending: boolean;
    showDivider: boolean;
}>) {
    const { theme } = useUnistyles();
    const { row, setHidden, setSize } = props;
    const title = row.title ?? t('common.loading');
    const alwaysShown = !row.section.hideable;
    // A pressed switch shows its new value at once and its row waits (the reorder owner's treatment) until the
    // Account acknowledges. A press while one is waiting is ignored: the switch always shows the one intent in
    // flight, so a queued second press can never land later and flip the row back.
    const requestedHidden = useHomeHubSectionVisibilityPending(row.id);
    const pending = requestedHidden !== undefined;
    const shown = !(requestedHidden ?? row.section.hidden);
    const setShown = (next: boolean) => {
        if (pending) return;
        void setHidden(row.id, !next).catch(() => {});
    };
    const sizeChoices = row.section.kind === 'widget' ? resolveWidgetSizeChoicesV1('home', row.section.widget?.sizeDeclaration) : null;
    const size = row.section.kind === 'widget' && row.section.widget && sizeChoices?.defaultSize ? (
        <WidgetSizeControl surface="home" sizes={sizeChoices.sizes}
            size={normalizeWidgetSizeForSurfaceV1('home', row.section.size, row.section.widget?.sizeDeclaration)!}
            onSet={next => { void setSize(row.id, next).catch(() => {}); }}
            testID={`home-layout.${row.id}.size`} />
    ) : null;
    const content = (renderHandle: (testID?: string) => React.ReactNode) => (
        <>
            {/* The grip centres on the row's own title and subtitle, never between the row and its size control. */}
            <View style={styles.row}>
                <View style={styles.grip}>{renderHandle(`home-layout.${row.id}.grip`)}</View>
                <View style={styles.item}>
                    <Item
                        testID={`home-layout.${row.id}`}
                        title={row.title ?? <WidgetFrameTitleSkeleton />}
                        subtitle={rowSubtitle(row, props.copy, props.projectionPending)}
                        icon={<Icon name={rowIcon(row)} />}
                        showChevron={false}
                        showDivider={props.showDivider && size === null}
                        rightElement={alwaysShown ? (
                            // The lock alone: a word here would take the title's room ("Needs your attent…"); hover or
                            // focus says it, and assistive tech reads it.
                            <Tooltip testID={`home-layout.${row.id}.locked`} label={t('homeIndex.alwaysShown')} style={styles.locked}>
                                <Icon name="lock" size={ICON_SIZE.xs} color={theme.colors.text.tertiary} />
                            </Tooltip>
                        ) : (
                            <Switch
                                testID={`home-layout.${row.id}.shown`}
                                accessibilityLabel={`${t('settingsOverview.homeShowSection')}: ${title}`}
                                value={shown}
                                onValueChange={setShown}
                            />
                        )}
                    />
                </View>
            </View>
            {size ? <View style={[styles.size, props.showDivider ? styles.sizeDivided : null]}>{size}</View> : null}
        </>
    );
    return <EntityFlatReorderRow id={row.id} pending={pending}>{({ renderHandle }) => content(renderHandle)}</EntityFlatReorderRow>;
});

const styles = StyleSheet.create((theme) => ({
    popoverHeader: {
        paddingHorizontal: theme.space.s16,
        paddingTop: theme.space.s12,
        paddingBottom: theme.space.s4,
        gap: theme.space.s4,
    },
    popoverTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: theme.space.s12,
    },
    popoverTitle: {
        ...Typography.default('semiBold'),
        ...happierPageTextMetrics('sectionTitle'),
        color: theme.colors.text.primary,
    },
    popoverDescription: {
        ...Typography.default(),
        ...happierPageTextMetrics('sectionDescription'),
        color: theme.colors.text.secondary,
    },
    row: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    // Under its row, on the row's text column.
    size: {
        paddingLeft: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
        paddingRight: PAGE_LIST_METRICS.rowPaddingHorizontalPx,
        paddingBottom: theme.space.s12,
    },
    sizeDivided: {
        borderBottomWidth: StyleSheet.hairlineWidth,
        borderBottomColor: theme.colors.border.subtle,
    },
    grip: {
        alignSelf: 'stretch',
        alignItems: 'center',
        justifyContent: 'center',
    },
    item: {
        flex: 1,
        minWidth: 0,
    },
    locked: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
}));
