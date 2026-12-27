import {
    HAPPIER_EMPTY_STATE_FRAME,
    HAPPIER_SCENE_ART_METRICS,
    HAPPIER_STATE_LINE_METRICS,
    HAPPIER_STATE_SIZE_METRICS,
    HappierInfoState,
    HappierStateLine,
    HappierSurfaceStateFit,
    resolveHappierScene,
    resolveHappierSceneArtSize,
    type HappierSceneInput,
    type HappierStateSize,
    useHappierHitArea,
} from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { Pressable, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { KeyHint } from '@/components/ui/keyboard/KeyHint';
import { CenteredInfoTile } from '@/components/ui/lists/CenteredInfoTile';
import { PAGE_LIST_METRICS } from '@/components/ui/lists/pageListMetrics';
import { PageContentColumn } from '@/components/ui/lists/PageContentColumn';
import { BareSectionLineEdge, useListPresentation } from '@/components/ui/lists/listPresentation';
import { useIsInsideItemSection } from '@/components/ui/lists/sectionLeadingColumn';
import { SceneArt } from '@/components/ui/surfaces/SceneArt';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { useDeviceType } from '@/utils/platform/responsive';

type SceneArtSize = React.ComponentProps<typeof SceneArt>['size'];


/** The one thing to do about an empty page: create the first item, connect, sign in. */
export type EmptyStatePrimaryAction = Readonly<{
    shortcutCommandId?: React.ComponentProps<typeof RoundButton>['shortcutCommandId'];
    /** Already-translated verb ("New Team", "Create token"). */
    label: string;
    onPress: () => void | Promise<unknown>;
    disabled?: boolean;
    busy?: boolean;
    testID?: string;
    /** The keyboard shortcut that does the same thing, drawn as a keycap inside the button. */
    shortcut?: string;
}>;

type EmptyStateProps = Readonly<{
    /**
     * The state's glyph, drawn at the empty-state size and colour. It stands alone: never in a tile or
     * a ring. The `line` layout draws it small and quiet in the row's leading column.
     */
    iconName?: IconName;
    /** A caller-drawn glyph (a spinner, a group of brand marks) when `iconName` cannot express it. */
    icon?: React.ReactNode;
    /**
     * The Daybreak scene drawn in the glyph's place on a `page` or `centered` state (plugin-ui scene
     * registry): a built-in scene id or a defined scene, constant across renders. `line` and `inline`
     * states keep their glyph.
     */
    scene?: HappierSceneInput;
    sceneTestID?: string;
    /** Whether the scene may play its one-shot rise (false for a surface the viewer is not looking at). */
    animationEnabled?: boolean;
    /** Already-translated title string. */
    title: string;
    /** A loading state's words: one quiet line rather than a title (`SurfaceStateCard kind="loading"`). */
    quietTitle?: boolean;
    /** Optional glyph decoration; the original title remains available as semantic copy. */
    titleContent?: React.ReactNode;
    /** Already-translated supporting copy: one line saying what would be here and why. */
    subtitle?: React.ReactNode;
    /**
     * The page's one primary action, rendered as the primary button. In the `line` layout it is a quiet
     * inline link after the sentence instead.
     */
    primaryAction?: EmptyStatePrimaryAction;
    /**
     * A second way forward beside the primary action (for example, opening the setting that would let
     * everyone do this): the same size, in the secondary (bordered) style, moving beneath it when the
     * column is too narrow for both. Only rendered with a `primaryAction` or a custom `action` (a menu's
     * trigger), except in the `line` layout, where it is a second inline link.
     */
    secondaryAction?: EmptyStatePrimaryAction;
    /** A way out beside a page or centred state’s two recovery actions. */
    additionalAction?: EmptyStatePrimaryAction;
    /**
     * A quieter second door for someone who doesn't know which way to take yet ("Not sure where to start?" ·
     * Describe your app): the question, then one bordered button with a sparkle, a group's step beneath the action
     * row. Page and centred layouts only, and only beside a way forward.
     */
    prompt?: Readonly<{ question: string; action: EmptyStatePrimaryAction }>;
    /**
     * Why this viewer cannot take the page's main action, and who can ("Only administrators of Studio
     * can create Teams…"). Shown in the action's place instead of leaving a dead end.
     */
    actionUnavailableReason?: string;
    /** A custom call-to-action below the copy, for states whose action is not one button. */
    action?: React.ReactNode;
    /**
     * `add` frames the state with a dashed outline: an invitation to add something to a collection.
     * Use it only for adding; a plain empty or unavailable state stays `default`.
     */
    variant?: 'default' | 'add';
    /**
     * - `page`: a whole page or pane with nothing in it — glyph, title, purpose and one primary action,
     *   in the content column with the page's spacing.
     * - `line`: one quiet line inside a list, rail or sheet, on the rows' edge.
     * - `inline`: mark, copy and action on one line among other sheets (wraps when narrow).
     * - `centered`: the compact centred column for panes and cards (`SurfaceStateCard`).
     */
    layout?: 'page' | 'line' | 'inline' | 'centered';
    /**
     * `page` only: this page has no header of its own, so the state's title is the page's level-one heading even
     * inside a page column (where a page normally starts with its `PageHeader`).
     */
    namesPage?: boolean;
    /**
     * `centered` only: the container's size step (pane, details, page, phone), which sets the measure,
     * glyph and type. `SurfaceStateCard` passes its container's size here.
     */
    size?: HappierStateSize;
    /** `line` only: the row is waiting for its answer, so it leads with the quiet spinner a loading state line draws. */
    lineLoading?: boolean;
    /** `line` only: `menu` when the line sits among a menu's rows; it takes the menu row's height and glyph column. */
    lineDensity?: 'menu';
    testID?: string;
    titleTestID?: string;
    subtitleTestID?: string;
    actionTestID?: string;
    paddingHorizontal?: number;
    /** A containing sheet may already own the inline state's inset. */
    paddingVertical?: number;
}>;

/** Half the gap between two line links: a finger reaches each one without padding that moves its words. */
const LINE_LINK_HIT_REACH = { left: 8, right: 8 } as const;

const EmptyStateLineLink = React.memo(function EmptyStateLineLink(props: Readonly<{ link: EmptyStatePrimaryAction }>) {
    // The link draws as its text line; a finger reaches the touch target through the shared hit area
    // (sideways half the gap to the next link).
    const hitArea = useHappierHitArea({ restingStyle: () => null, hitReach: LINE_LINK_HIT_REACH });
    return (
        <Pressable
            testID={props.link.testID}
            accessibilityRole="button"
            accessibilityLabel={props.link.label}
            accessibilityState={{ disabled: props.link.disabled === true || props.link.busy === true, busy: props.link.busy }}
            disabled={props.link.disabled || props.link.busy}
            onPress={() => { void props.link.onPress(); }}
            hitSlop={hitArea.hitSlop}
            onLayout={hitArea.onLayout}
            style={stylesheet.lineLink}
        >
            {hitArea.frame}
            <Text testID={props.link.testID === undefined ? undefined : `${props.link.testID}:label`} style={stylesheet.lineLinkLabel}>{props.link.label}</Text>
        </Pressable>
    );
});

/**
 * The app's one empty state: a calm glyph (no tile), a title, one line of purpose and one primary
 * action — or, when the viewer cannot act, why and who can. i18n is the caller's responsibility: pass
 * already-translated strings.
 *
 * The centred column and the action slot's offset are the shared presentation owner (UI-T27), which
 * the plugin loading/empty/error states render too; {@link CenteredInfoTile} supplies core's
 * Unistyles typography.
 */
export const EmptyState = React.memo((props: EmptyStateProps) => {
    const { theme } = useUnistyles();
    const frame = props.variant === 'add' ? stylesheet.addFrame : null;
    // On a page the state is the page's content: it takes the column the header and sheets share,
    // unless a section (`ItemGroup`) around it already sits in that column.
    const inSection = useIsInsideItemSection();
    const inPageColumn = useListPresentation() === 'page' && !inSection;
    // A phone page stretches its ways forward to the column, as every phone state does (the phone size step).
    const phone = useDeviceType() === 'phone';
    const compactRoom = React.useContext(HappierSurfaceStateFit) === 'compact';

    if (props.layout === 'line') {
        // In a list line the ways forward are quiet inline links, never buttons: the rows around it
        // stay the content. On a page or in a list they follow their sentence (beneath it once the sentence
        // needs the row), never at the far end of a wide column; a menu or catalog row keeps them on its end.
        const lineLinks = [props.primaryAction, props.secondaryAction].filter(
            (entry): entry is EmptyStatePrimaryAction => entry !== undefined,
        );
        const lineAction = lineLinks.length > 0 ? (
            <View style={stylesheet.lineLinks}>
                {lineLinks.map((link) => (
                    <EmptyStateLineLink key={link.label} link={link} />
                ))}
            </View>
        ) : props.action;
        // Lab 0 "N": a line may lead with its kind's glyph (a ring while loading, a warning while failed),
        // small and quiet on the rows' edge. The shared line keeps the size given here.
        const lineGlyph = props.lineLoading ? (
            <ActivitySpinner
                testID={props.testID ? `${props.testID}-loading-spinner` : undefined}
                size={HAPPIER_STATE_LINE_METRICS.glyphPx - 2}
                color={theme.colors.text.tertiary}
            />
        ) : props.icon ?? (props.iconName
            ? <Icon name={props.iconName} size={HAPPIER_STATE_LINE_METRICS.glyphPx} color={theme.colors.text.tertiary} />
            : undefined);
        const sentence = typeof props.subtitle === 'string' ? props.subtitle : undefined;
        // The one in-list line (`HappierStateLine`), which the plugin line states draw too; core binds its
        // own Text (so the reader's type scale applies), glyphs and links.
        return (
            <BareSectionLineEdge enabled={props.lineDensity === undefined}>
            <HappierStateLine
                testID={props.testID}
                icon={lineGlyph}
                action={lineAction ?? undefined}
                actionPlacement={props.lineDensity === undefined ? 'after' : undefined}
                density={props.lineDensity}
            >
                <Text testID={props.titleTestID} style={stylesheet.lineText}>
                    {props.title}
                    {sentence ? ' · ' : null}
                    {sentence ? <Text testID={props.subtitleTestID} style={stylesheet.lineText}>{sentence}</Text> : null}
                </Text>
            </HappierStateLine>
            </BareSectionLineEdge>
        );
    }

    const sizeMetrics = props.size ? HAPPIER_STATE_SIZE_METRICS[props.size] : null;
    const roomySceneSize = props.scene ? resolveHappierSceneArtSize({ size: props.size, layout: props.layout ?? 'centered' }) : null;
    // A card holding one row of body has room for the scene's preview size beside its words, not a pane's.
    const sceneSize: SceneArtSize | null = roomySceneSize && compactRoom ? 'thumb' : roomySceneSize;
    const glyph = sceneSize && props.scene ? (
        <EmptyStateScene
            scene={props.scene}
            size={sceneSize}
            still={props.animationEnabled === false}
            testID={props.sceneTestID ?? (props.testID ? `${props.testID}-scene` : undefined)}
        />
    ) : props.icon ?? (props.iconName
        ? <Icon name={props.iconName} size={sizeMetrics?.glyphPx ?? ICON_SIZE.xl} color={theme.colors.text.secondary} />
        : null);
    const primaryButton = props.primaryAction ? (
        <RoundButton
            testID={props.primaryAction.testID}
            shortcutCommandId={props.primaryAction.shortcutCommandId}
            size="normal"
            title={props.primaryAction.label}
            accessibilityLabel={props.primaryAction.label}
            disabled={props.primaryAction.disabled}
            loading={props.primaryAction.busy}
            action={() => Promise.resolve(props.primaryAction!.onPress())}
            trailing={props.primaryAction.shortcut ? <KeyHint label={props.primaryAction.shortcut} tone="onFill" /> : undefined}
        />
    ) : null;
    // The second way forward pairs with whichever leads: the primary button, or a custom action such as a menu's trigger.
    const leadAction = primaryButton ?? (props.actionUnavailableReason ? null : props.action ?? null);
    const actionContent = leadAction && props.secondaryAction ? (
        <View style={stylesheet.actionRow}>
            {leadAction}
            {[props.secondaryAction, props.additionalAction].map((action) => action ? (
                <RoundButton
                    key={action.testID ?? action.label}
                    testID={action.testID}
                    size="normal"
                    display="secondary"
                    title={action.label}
                    accessibilityLabel={action.label}
                    disabled={action.disabled}
                    loading={action.busy}
                    action={() => Promise.resolve(action.onPress())}
                />
            ) : null)}
        </View>
    ) : primaryButton ? primaryButton : props.actionUnavailableReason ? (
        <Text style={stylesheet.unavailableReason}>{props.actionUnavailableReason}</Text>
    ) : props.action;
    const promptContent = props.prompt && leadAction && props.layout !== 'inline' ? (
        <View style={stylesheet.actionGroup}>
            {actionContent}
            <View style={stylesheet.prompt}>
                <Text style={stylesheet.promptQuestion}>{props.prompt.question}</Text>
                <RoundButton
                    testID={props.prompt.action.testID}
                    size="normal"
                    display="secondary"
                    title={props.prompt.action.label}
                    accessibilityLabel={props.prompt.action.label}
                    disabled={props.prompt.action.disabled}
                    loading={props.prompt.action.busy}
                    leading={<Icon name="sparkle" size={ICON_SIZE.sm} color={theme.colors.text.primary} />}
                    action={() => Promise.resolve(props.prompt!.action.onPress())}
                />
            </View>
        </View>
    ) : null;

    if (props.layout === 'inline') {
        return (
            <View testID={props.testID} style={[stylesheet.inline, frame, props.paddingHorizontal != null ? { paddingHorizontal: props.paddingHorizontal } : null, props.paddingVertical != null ? { paddingVertical: props.paddingVertical } : null]}>
                {glyph ? <View style={stylesheet.inlineMark}>{glyph}</View> : null}
                {/* The mark keeps its own column; the copy and its action wrap within the rest, so an action that
                    moves beneath the copy (a phone, a narrow pane) stands on the copy's edge, not under the mark. */}
                <View style={stylesheet.inlineBody}>
                    <View style={stylesheet.inlineCopy}>
                        <Text testID={props.titleTestID} style={stylesheet.inlineTitle}>{props.titleContent ?? props.title}</Text>
                        {props.subtitle ? (
                            <Text testID={props.subtitleTestID} style={stylesheet.inlineSubtitle}>{props.subtitle}</Text>
                        ) : null}
                    </View>
                    {actionContent !== null && actionContent !== undefined ? (
                        <View testID={props.actionTestID}>{actionContent}</View>
                    ) : null}
                </View>
            </View>
        );
    }

    const page = props.layout === 'page';
    const state = (
        <HappierInfoState
            testID={frame || page ? undefined : props.testID}
            actionTestID={props.actionTestID}
            action={promptContent ?? actionContent}
            size={page ? phone ? 'phone' : undefined : props.size}
        >
            <CenteredInfoTile
                size={page ? undefined : props.size}
                quietTitle={props.quietTitle}
                icon={glyph}
                iconGap={sceneSize ? HAPPIER_SCENE_ART_METRICS[sceneSize].gapPx : undefined}
                title={props.title}
                titleContent={props.titleContent}
                description={props.subtitle ?? null}
                titleTestID={props.titleTestID}
                descriptionTestID={props.subtitleTestID}
                // A page state alone in its page, or in a page with no header, names that page; under a page's own header it heads a section.
                headingLevel={page ? (inPageColumn && !props.namesPage) || inSection ? 2 : 1 : undefined}
                paddingHorizontal={props.paddingHorizontal}
                paddingVertical={page ? HAPPIER_EMPTY_STATE_FRAME.pageTilePaddingVertical : undefined}
                // The page's hero headline; a state inside a section's sheet stays at the section's scale.
                type={page && !inSection ? HAPPIER_EMPTY_STATE_FRAME.pageType : undefined}
            />
        </HappierInfoState>
    );
    if (page) {
        const pageState = (
            <View testID={props.testID} style={[stylesheet.page, inSection ? stylesheet.pageInSection : null, frame ? stylesheet.pageAdd : null]}>
                {state}
            </View>
        );
        return inPageColumn ? <PageContentColumn>{pageState}</PageContentColumn> : pageState;
    }
    return frame ? <View testID={props.testID} style={[stylesheet.centeredFrame, frame]}>{state}</View> : state;
});

EmptyState.displayName = 'EmptyState';

/** The scene in the state's mark slot; resolved once per scene, drawn by the app's scene renderer. */
const EmptyStateScene = React.memo(function EmptyStateScene(props: Readonly<{
    scene: HappierSceneInput;
    size: SceneArtSize;
    still: boolean;
    testID?: string;
}>) {
    const scene = React.useMemo(() => resolveHappierScene(props.scene, props.size), [props.scene, props.size]);
    return <SceneArt scene={scene} size={props.size} still={props.still} testID={props.testID} />;
});

const stylesheet = StyleSheet.create((theme) => ({
    // The frames are the shared empty-state owner's (the plugin `EmptyState` draws the same).
    addFrame: {
        ...HAPPIER_EMPTY_STATE_FRAME.add,
        borderColor: theme.colors.border.default,
    },
    centeredFrame: { ...HAPPIER_EMPTY_STATE_FRAME.centeredAdd },
    page: { ...HAPPIER_EMPTY_STATE_FRAME.page },
    // A section around the state already puts it on the sheets' edges, one section gap down.
    pageInSection: { marginHorizontal: 0, marginTop: 0 },
    // Lab E1: the dashed "add something here" frame, only for an invitation to add.
    pageAdd: {
        ...HAPPIER_EMPTY_STATE_FRAME.pageAdd,
        borderColor: theme.colors.border.default,
    },
    // Primary then secondary on one line, centred; a column too narrow for both puts the secondary beneath.
    actionRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'center',
        alignItems: 'center',
        gap: theme.space.s8,
    },
    // Journey-deploy empty: the action row, then the question-led group a section step below it.
    actionGroup: { alignItems: 'center', gap: theme.space.s24 },
    prompt: { alignItems: 'center', gap: theme.space.s6 },
    promptQuestion: {
        ...Typography.variant('meta'),
        color: theme.colors.text.secondary,
        textAlign: 'center',
    },
    unavailableReason: {
        ...Typography.default(),
        ...HAPPIER_EMPTY_STATE_FRAME.unavailableReason,
        color: theme.colors.text.secondary,
    },
    // The line's sentence, at the shared line's type step, in core's typography.
    lineText: {
        ...Typography.default(),
        ...HAPPIER_STATE_LINE_METRICS.text,
        color: theme.colors.text.secondary,
    },
    lineLinks: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s16,
    },
    // No padding of its own: its words start on the line's text edge when it wraps beneath them (the hit area
    // gives a finger its reach).
    lineLink: {
        justifyContent: 'center',
    },
    // A quiet inline link: primary ink with an underline, not a button and not an accent colour.
    lineLinkLabel: {

        ...Typography.variant('body'),

        color: theme.colors.text.primary,
        textDecorationLine: 'underline',
    },
    inline: {
        flexDirection: 'row',
        alignItems: 'center',
        columnGap: theme.space.s16,
        paddingVertical: theme.space.s16,
        paddingHorizontal: PAGE_LIST_METRICS.rowPaddingHorizontalPx + 2,
    },
    inlineMark: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    inlineBody: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        columnGap: theme.space.s16,
        rowGap: theme.space.s12,
    },
    inlineCopy: {
        flexGrow: 1,
        flexShrink: 1,
        flexBasis: 220,
        gap: theme.space.s2,
    },
    inlineTitle: {

        ...Typography.variant('label'),

        color: theme.colors.text.primary,
    },
    inlineSubtitle: {

        ...Typography.variant('body'),

        color: theme.colors.text.secondary,
    },
}));
