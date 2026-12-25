import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS, HappierCollectionListMark, HappierSelectionTileMarkSizeContext } from '@happier-dev/plugin-ui/presentation';
import type { PluginProjectionInstalledPackageV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';

import { usePluginPageIcon } from '@/components/plugins/shared/usePluginPageIcon';
import { Icon, ICON_SIZE, type IconName } from '@/components/ui/icons/Icon';
import { PageHeaderMarkIcon, PageHeaderMarkSlot } from '@/components/ui/layout/PageHeaderMarkSlot';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { useBundledPluginBrandPresentationResolution, useInstalledPluginBrandPresentation, type InstalledPluginBrandPresentation } from '@/components/plugins/shared/installedPluginBrandPresentation';
import { selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBindings } from '@/sync/domains/scope/useServerCredentialAccountScopes';

/** Generic plugin category chrome (package identities use the brand owner below). */
export const PLUGIN_GLYPH = 'puzzle-piece' as const;

type PluginMarkProps = Readonly<{
    title: string;
    pluginId?: string | null;
    /** The Agent this plugin contributes, when it has a known mark (projection `iconAgentId`). */
    iconAgentId?: string | null;
    /** `glyph`: drawn at a navigation or tree row's glyph size, bare beside the row's other glyphs. */
    size?: 'row' | 'page' | 'glyph';
    /** The glyph of the page this header names; without it, the plugin's own page says it. */
    pageIcon?: IconName;
    dimmed?: boolean;
    testID?: string;
    brand?: InstalledPluginBrandPresentation | null;
    installedPackage?: PluginProjectionInstalledPackageV2 | null;
    machineId?: string | null;
    serverId?: string | null;
}>;

/** The same packaged-brand/Agent identity in cards, rows and headers, without a backing tile. */
export const PluginMark = React.memo(function PluginMark(props: PluginMarkProps) {
    if (props.installedPackage?.source.kind === 'bundled' || (props.installedPackage?.brand?.state === 'available' && props.machineId)) {
        return <ResolvedPluginMark {...props} />;
    }
    return <PluginIdentityMark {...props} />;
});

/**
 * An installed package's packaged brand, read on one machine for one Home (or the active Account),
 * for any host chrome that shows that package's identity. Null until the mark is read or when it has none.
 */
export function useServerInstalledPluginBrand(input: Readonly<{
    installedPackage?: PluginProjectionInstalledPackageV2 | null;
    machineId?: string | null;
    serverId?: string | null;
}>): InstalledPluginBrandPresentation | null {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const activeHome = input.serverId
        ? selectActiveServerAccountScopeForServer(activeLifetime?.scope ?? null, input.serverId) !== null
        : true;
    // The applied Home already owns proven Account custody. Only routed Homes
    // need a credential read; resolving the active Home separately per mark
    // produces an asynchronous admission/render cascade when a shelf opens.
    const bindings = useServerCredentialAccountScopeBindings(!activeHome && input.serverId ? [input.serverId] : []);
    const credentialBinding = !activeHome && input.serverId ? bindings.values().next().value ?? null : null;
    const accountLifetime = activeHome ? activeLifetime : credentialBinding;
    const controller = React.useMemo(() => new AbortController(), [input.installedPackage, input.machineId, input.serverId, accountLifetime]);
    React.useEffect(() => () => controller.abort(), [controller]);
    return useInstalledPluginBrandPresentation({
        installedPackage: input.installedPackage,
        machineId: input.machineId,
        serverId: input.serverId,
        accountLifetime,
        ...(credentialBinding ? { credentialAccountScope: credentialBinding.scope } : {}),
        signal: controller.signal,
        isCurrent: () => !controller.signal.aborted && accountLifetime?.isCurrent() === true,
    });
}

function ResolvedPluginMark(props: PluginMarkProps) {
    const brand = useServerInstalledPluginBrand(props);
    return <PluginIdentityMark {...props} brand={brand} />;
}

/** The catalog row's bare logo inside its mark box (S10 catalogRow), so a plugin row's mark matches its neighbours'. */
const ROW_MARK_PX = 26;

function PluginIdentityMark(props: PluginMarkProps) {
    const bundled = useBundledPluginBrandPresentationResolution(props.installedPackage ? null : props.pluginId, props.title, props.iconAgentId);
    const brand = props.brand ?? bundled.presentation;
    const { theme } = useUnistyles();
    const page = props.size === 'page';
    // A row-sized mark in a tile's title-sized slot draws at the slot, bare, on the card's text edge.
    const tileSlotPx = React.useContext(HappierSelectionTileMarkSizeContext);
    const inTileSlot = (props.size ?? 'row') === 'row' && tileSlotPx !== null;
    const ownIcon = usePluginPageIcon(props.pluginId ?? props.installedPackage?.id, brand, bundled.resolving);
    const icon = page && props.pageIcon && (!brand || ownIcon) ? props.pageIcon : ownIcon;
    if (page && icon) return <PageHeaderMarkIcon name={icon} testID={props.testID} />;
    const pixelSize = page ? HAPPIER_PAGE_METRICS.pageHeaderMarkGlyphPx : props.size === 'glyph' ? ICON_SIZE.sm : inTileSlot ? tileSlotPx : ROW_MARK_PX;
    const mark = icon ? <Icon name={icon} size={pixelSize} color={theme.colors.text.primary} testID={props.testID} /> : <HappierBrandMark
        brand={brand ?? { displayName: props.title }}
        pixelSize={pixelSize}
        externallyLabelled testID={props.testID}
    />;
    if (props.size === 'glyph' || inTileSlot) return props.dimmed && inTileSlot ? <HappierCollectionListMark dimmed>{mark}</HappierCollectionListMark> : mark;
    if (page) {
        return (
            <PageHeaderMarkSlot testID={props.testID} size="page">
                {mark}
            </PageHeaderMarkSlot>
        );
    }
    return (
        <HappierCollectionListMark {...(props.dimmed ? { dimmed: true } : {})}>
            {mark}
        </HappierCollectionListMark>
    );
}
