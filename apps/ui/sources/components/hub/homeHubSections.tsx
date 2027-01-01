import * as React from 'react';
import { View } from 'react-native';

import { AutomationsLatestRunsSection } from '@/components/automations/home/AutomationsLatestRunsSection';
import type { IconName } from '@/components/ui/icons/Icon';
import type { WidgetFrameStyle } from '@/components/widgets/frame/WidgetFrame';
import { t } from '@/text';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { useMeasuredNearViewport, type NearViewportTracker } from '@/components/widgets/nearViewport';

import { HubAttentionSection } from './HubAttentionSection';
import { useHasHomeArrived } from './homeArrival';
import { HomeCompletedBots } from './HomeCompletedBots';
import { HomeMorningBrief } from './HomeMorningBrief';
import { HomeWaitingDates } from './HomeWaitingDates';
import { HubComposerSection, type HubComposerSuggestionsPresentation } from './composer/HubComposerSection';
import { HubSetupSection } from './HubSetupSection';
import type { HubSectionProps } from './hubSectionProps';
import { HOME_HUB_BUILTIN_DEFINITIONS, type HomeHubBuiltinDefinition } from './layout/homeHubLayout';
import type { ReviewsListHostProps } from '@/components/reviews/ReviewsListHost';

/**
 * The app home's built-in section renderers and Customize metadata, in default order.
 * Plugin widgets join the layout from the installed widget inventory.
 */
export type HomeHubBuiltinSection = HomeHubBuiltinDefinition & Readonly<{
    /** Customize names each section with a glyph and where it comes from. */
    icon: IconName;
    description: () => string;
    render: (input: Readonly<{
        menu: React.ReactNode;
        placeholder: string;
        frameStyle: WidgetFrameStyle;
        viewport: NearViewportTracker;
        /** How the composer's suggestions stand here: Home decides it once, for the hero and for a moved composer. */
        composerSuggestions: HubComposerSuggestionsPresentation;
        /** Home knows computers but none is running (Get set up says what comes next). */
        machineStopped?: boolean;
        noSessionsYet?: boolean;
        /** A card's declared size where it landed (`resolveHomeHubCardPresentation`). */
        widgetPresentation?: HubSectionProps['widgetPresentation'];
    }>) => React.ReactNode;
}>;

const builtin = (id: string): HomeHubBuiltinDefinition => {
    const definition = HOME_HUB_BUILTIN_DEFINITIONS.find(section => section.id === id);
    if (!definition) throw new Error(`Unknown Home builtin: ${id}`);
    return definition;
};
// The props are named: the host's optional parameter would otherwise widen them to `object`.
const HomeReviewsList = retryableLazy<ReviewsListHostProps>(async () => ({
    default: (await import('@/components/reviews/ReviewsListHost')).ReviewsListHost,
}));

function HomeReviewsPreview({ viewport, menu }: Readonly<{ viewport: NearViewportTracker; menu: React.ReactNode }>) {
    const arrived = useHasHomeArrived();
    const presented = useLayoutPresentationActive();
    const previewRef = React.useRef<View>(null);
    const [opened, setOpened] = React.useState(false);
    const id = 'home-hub.section.reviews.preview';
    const { near, measure } = useMeasuredNearViewport(opened ? null : viewport, previewRef, presented, id);
    const visible = arrived && presented && near;

    React.useEffect(() => {
        if (visible && !opened) setOpened(true);
    }, [visible, opened]);

    // The preview has no rows to measure until it opens. Keep its anchor measurable,
    // then retain the rendered rows so scrolling away does not collapse the layout. The list owns its title: an
    // Account with no Reviews gets no section on Home (U7b D-7).
    return <View ref={previewRef} collapsable={false} testID={id} onLayout={opened ? undefined : measure} style={{ minHeight: 1 }}>
        {opened || visible ? <React.Suspense fallback={null}>
            <HomeReviewsList surface="hub" hubMenu={menu} />
        </React.Suspense> : null}
    </View>;
}

export const HOME_HUB_BUILTIN_SECTIONS: readonly HomeHubBuiltinSection[] = Object.freeze([
    {
        ...builtin('start'),
        icon: 'arrow-up',
        description: () => t('homeIndex.startDescription'),
        // The real New Session composer; it keeps its own placeholder, as on `/new`. What Bots finished
        // while the person was away follows the composer wherever it is placed (the hero places it itself).
        render: ({ composerSuggestions }) => <>
            <HubComposerSection suggestions={composerSuggestions} />
            <HomeCompletedBots />
            <HomeWaitingDates />
        </>,
    },
    {
        ...builtin('attention'),
        icon: 'bell',
        description: () => t('homeIndex.attentionDescription'),
        // The person's own brief follows what needs them, wherever that stands.
        render: ({ menu }) => <><HubAttentionSection menu={menu} /><HomeMorningBrief /></>,
    },
    {
        ...builtin('reviews'),
        icon: 'check-circle',
        description: () => t('homeSettings.groups.reviews'),
        render: ({ menu, viewport }) => <HomeReviewsPreview viewport={viewport} menu={menu} />,
    },
    {
        ...builtin('setup'),
        icon: 'check-circle',
        description: () => t('homeIndex.builtIn'),
        render: ({ menu, machineStopped, noSessionsYet }) => <HubSetupSection menu={menu} machineStopped={machineStopped} noSessionsYet={noSessionsYet} />,
    },
    {
        ...builtin('automations'),
        icon: 'tree-structure',
        description: () => t('navigation.automations'),
        render: ({ menu, frameStyle, widgetPresentation }) => <AutomationsLatestRunsSection menu={menu} frameStyle={frameStyle}
            {...(widgetPresentation ? { widgetPresentation } : {})} />,
    },
]);

const BUILTIN_BY_ID: ReadonlyMap<string, HomeHubBuiltinSection> = new Map(
    HOME_HUB_BUILTIN_SECTIONS.map((section) => [section.id, section]),
);

export function findHomeHubBuiltinSection(id: string): HomeHubBuiltinSection | null {
    return BUILTIN_BY_ID.get(id) ?? null;
}
