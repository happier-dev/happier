import * as React from 'react';

import { AutomationsLatestRunsSection } from '@/components/automations/home/AutomationsLatestRunsSection';
import type { IconName } from '@/components/ui/icons/Icon';
import type { WidgetFrameStyle } from '@/components/widgets/frame/WidgetFrame';
import { t } from '@/text';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';

import { HubAttentionSection } from './HubAttentionSection';
import { useHasHomeArrived } from './homeArrival';
import { HomeCompletedBots } from './HomeCompletedBots';
import { HubComposerSection, type HubComposerSuggestionsPresentation } from './composer/HubComposerSection';
import { HubSetupSection } from './HubSetupSection';
import type { HubSectionProps } from './hubSectionProps';
import { HOME_HUB_BUILTIN_DEFINITIONS, type HomeHubBuiltinDefinition } from './layout/homeHubLayout';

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
        /** How the composer's suggestions stand here: Home decides it once, for the hero and for a moved composer. */
        composerSuggestions: HubComposerSuggestionsPresentation;
        onMachineSetupOpenChange?: (open: boolean) => void;
        /** A card's declared size where it landed (`resolveHomeHubCardPresentation`). */
        widgetPresentation?: HubSectionProps['widgetPresentation'];
    }>) => React.ReactNode;
}>;

const builtin = (id: string): HomeHubBuiltinDefinition => {
    const definition = HOME_HUB_BUILTIN_DEFINITIONS.find(section => section.id === id);
    if (!definition) throw new Error(`Unknown Home builtin: ${id}`);
    return definition;
};
const HomeReviewsList = retryableLazy(async () => ({
    default: (await import('@/components/reviews/ReviewsListHost')).ReviewsListHost,
}));

function HomeReviewsPreview() {
    const arrived = useHasHomeArrived();
    return arrived ? <React.Suspense fallback={null}>
        <HomeReviewsList surface="hub" />
    </React.Suspense> : null;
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
        </>,
    },
    {
        ...builtin('attention'),
        icon: 'bell',
        description: () => t('homeIndex.attentionDescription'),
        render: ({ menu }) => <HubAttentionSection menu={menu} />,
    },
    {
        ...builtin('reviews'),
        icon: 'check-circle',
        description: () => t('homeSettings.groups.reviews'),
        render: ({ menu }) => <ItemGroup title={t('homeSettings.groups.reviews')} action={menu} density="compact">
            <HomeReviewsPreview />
        </ItemGroup>,
    },
    {
        ...builtin('setup'),
        icon: 'check-circle',
        description: () => t('homeIndex.builtIn'),
        render: ({ menu, onMachineSetupOpenChange }) => <HubSetupSection menu={menu} onMachineSetupOpenChange={onMachineSetupOpenChange} />,
    },
    {
        ...builtin('automations'),
        icon: 'timer',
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
