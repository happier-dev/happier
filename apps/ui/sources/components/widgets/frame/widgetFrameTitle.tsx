import * as React from 'react';
import { View } from 'react-native';
import { isAnalyticsViewWidgetV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { HappierSkeletonBlock, happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useAppShellPluginUiProjection, type AppShellPluginUiProjectionValue } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useReducedMotionPreference } from '@/hooks/ui/useReducedMotionPreference';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { resolveWidgetInstanceTitle } from '@/components/widgets/widgetCatalog';
import type { MountedWidgetDefinitionV1 } from '@/sync/domains/widgets/useWidgetDefinition';

const NO_VIEWS: readonly string[] = [];
const selectTitleFacts = (value: AppShellPluginUiProjectionValue) =>
    ({ pluginUiProjection: value.pluginUiProjection, phase: value.phase, accountLifetime: value.accountLifetime,
        unavailableReasonCode: value.unavailableReasonCode, accountCensusPending: value.accountCensusPending,
        hasEstablishingMembers: value.hasEstablishingMembers });

/** The saved Data View a widget shows, or null for any other widget. */
export function readWidgetViewId({ definition, bindings }: WidgetInstanceV1): string | null {
    const { artifactId } = bindings;
    return definition.kind === 'installed' && isAnalyticsViewWidgetV1(definition.surface)
        && artifactId?.kind === 'value' && typeof artifactId.value === 'string' ? artifactId.value : null;
}

type ViewTitle = string | null | undefined;

export function useWidgetViewTitles(
    instances: readonly WidgetInstanceV1[], scope: ServerAccountScope | null, lifetime?: ServerAccountScopeLifetime,
): ReadonlyMap<string, ViewTitle> {
    const ids = React.useMemo(() => [...new Set(instances.flatMap(instance => {
        const id = instance.displayName === undefined ? readWidgetViewId(instance) : null;
        return id === null ? [] : [id];
    }))], [instances]);
    const titles = useArtifactTitleProjections(scope, ids, ids.length > 0, null, lifetime);
    return React.useMemo(() => new Map(ids.map((id, index) => [id, titles[index]])), [ids, titles]);
}

export function readWidgetViewTitle(instance: WidgetInstanceV1, titles: ReadonlyMap<string, ViewTitle>): ViewTitle {
    const id = readWidgetViewId(instance);
    return id === null ? null : titles.get(id);
}

export function widgetDescriptorWithViewTitle(candidate: Readonly<{ title: string }> | null | undefined, title: ViewTitle) {
    return title ? { title } : candidate;
}

/** Frame presentation over the title owner; the mounted body's existing read supplies its outcome. */
export function useWidgetFrameTitle(
    instance: WidgetInstanceV1, candidate: Readonly<{ title: string }> | null | undefined,
    suppliedViewTitle: string | null | boolean = false,
): Readonly<{
    title: string | React.ReactElement;
    /** The same name in words, for a menu, a field or a window; the widget's general name until it is known. */
    name: string;
    onDefinitionRead: (state: MountedWidgetDefinitionV1['state'], name?: string) => void;
}> {
    const inventory = useAppShellPluginUiProjection(selectTitleFacts);
    const { pluginUiProjection, phase, accountLifetime } = inventory;
    const [read, setRead] = React.useState<Readonly<{
        reference: WidgetInstanceV1['definition'];
        accountLifetime: AppShellPluginUiProjectionValue['accountLifetime'];
        state: MountedWidgetDefinitionV1['state'];
        name: string | undefined;
    }> | null>(null);
    const onDefinitionRead = React.useCallback((state: MountedWidgetDefinitionV1['state'], name?: string) => {
        setRead({ reference: instance.definition, accountLifetime, state, name });
    }, [instance.definition, accountLifetime]);
    const currentRead = read?.reference === instance.definition && read.accountLifetime === accountLifetime ? read : null;
    // A saved Data View is what its widget shows, so the card carries the view's name rather than the widget's general one.
    const viewId = instance.displayName === undefined ? readWidgetViewId(instance) : null;
    const localId = suppliedViewTitle === false ? viewId : null;
    const ids = React.useMemo(() => localId === null ? NO_VIEWS : [localId], [localId]);
    const [localTitle] = useArtifactTitleProjections(accountLifetime?.scope ?? null, ids, localId !== null, null, accountLifetime ?? undefined);
    const viewTitle = suppliedViewTitle === false ? localTitle : suppliedViewTitle === true ? undefined : suppliedViewTitle;
    const named = widgetDescriptorWithViewTitle(candidate, viewTitle);
    const title = viewId !== null && viewTitle === undefined && accountLifetime ? null : resolveWidgetInstanceTitle(instance, named, {
        definitionState: currentRead?.state ?? 'loading',
        ...(currentRead?.name !== undefined ? { fallbackTitle: currentRead.name } : {}),
        pluginUiProjection, projectionPending: phase === 'establishing', installationInventory: inventory,
    });
    return { title: title ?? <WidgetFrameTitleSkeleton />, name: resolveWidgetInstanceTitle(instance, named), onDefinitionRead };
}

/** The header's title line while the name is not known yet: it keeps the title's room, so arrival moves nothing. */
export function WidgetFrameTitleSkeleton(): React.ReactElement {
    const { theme } = useUnistyles();
    const reducedMotion = useReducedMotionPreference();
    return (
        <View accessible role="status" accessibilityLabel={t('common.loading')} style={styles.line}>
            <HappierSkeletonBlock width={96} height={10} radius={5} color={theme.colors.surface.skeleton} reducedMotion={reducedMotion} />
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    line: { justifyContent: 'center', height: happierPageTextMetrics('sectionTitle').lineHeight },
}));
