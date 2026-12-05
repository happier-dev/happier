import * as React from 'react';
import { useOptionalPluginUiScrollActivityTracker } from '@happier-dev/plugin-ui/advanced';
import {
    proposeWidgetInputDefaultBindingsV1,
    type WidgetInstanceV1,
    type WidgetSizeV1,
} from '@happier-dev/protocol/widgets';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { CountedDisclosureItem } from '@/components/ui/lists/CountedDisclosureItem';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { readWidgetDescriptor } from '@/components/widgets/widgetCatalog';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';

import { HubWidgetSection } from './HubWidgetSection';

/** The built-in widgets the lighter hub (Settings › Overview) shows as sections, at Home's default size. */
export type HubBuiltinWidgetId = 'usage_capacity';

/**
 * One built-in widget as a page section outside Home's layout (lab H1 Machines and Usage): the same
 * widget body and states Home mounts, at its declared default size, while the section is expanded.
 * It sits inside the page's own sheet. It is not part of the Account's
 * Home layout and has no menu. (Machines composes its own rows from the fleet model: OverviewMachinesSection.)
 */
export const HubBuiltinWidgetSection = React.memo(function HubBuiltinWidgetSection(props: Readonly<{
    id: HubBuiltinWidgetId;
    size?: WidgetSizeV1;
    testID: string;
}>) {
    const locale = usePreferredLanguage();
    const widget = React.useMemo(
        () => readWidgetDescriptor(null, { kind: 'builtin', id: props.id }),
        [locale, props.id],
    );
    const instance = React.useMemo<WidgetInstanceV1 | null>(() => {
        return widget ? {
            v: 1,
            id: `hub:builtin:${props.id}`,
            definition: { kind: 'builtin', id: props.id },
            bindings: proposeWidgetInputDefaultBindingsV1(widget),
        } : null;
    }, [widget, props.id]);
    const tracker = useOptionalPluginUiScrollActivityTracker();
    if (!widget || !instance) return null;
    return (
        <ItemGroup>
            <CountedDisclosureItem title={widget.title} testID={`${props.testID}.disclosure`}>
                <SectionContentRow showDivider={false}>
                    <HubWidgetSection
                        widget={widget}
                        instance={instance}
                        size={props.size ?? widget.sizeDeclaration.defaultSize}
                        menu={null}
                        frameStyle="plain"
                        sectionHost
                        tracker={tracker}
                        testID={props.testID}
                    />
                </SectionContentRow>
            </CountedDisclosureItem>
        </ItemGroup>
    );
});
