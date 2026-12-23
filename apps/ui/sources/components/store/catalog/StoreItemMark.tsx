import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import { parseBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';
import type { RegistryAssetPackPayloadV1, Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';

import { resolveCatalogAgentIdForBackendTarget } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { AgentIcon } from '@/agents/registry/AgentIcon';
import { hasAgentIconMark, type AgentId } from '@/agents/catalog/catalog';
import {
  hasBundledPluginBrandMark,
  useBundledPluginBrandPresentation,
} from '@/components/plugins/shared/installedPluginBrandPresentation';
import { SkillKindGlyph } from '@/components/settings/skills/SkillKindGlyph';
import { BOTS_GLYPH } from '@/components/sessions/bots/botsGlyph';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { resolvePluginUiIconName } from '@/components/plugins/surfaces/iconToken/resolvePluginUiIconToken';
import {
  HappierBrandMark,
  type HostCatalogMark,
} from '@/components/ui/media/HappierBrandMark';
import { ProviderIcon } from '@/providers/connection/ProviderIcon';

import { StorePackPicture } from '../StoreAssetPackGallery';
import type { StoreKind } from './storeKinds';

/** Each kind's glyph for Store navigation, Discover kind tiles and non-plugin items without artwork. */
type StoreMarkKind = StoreKind | 'designTemplate' | 'workflow' | Wave2CommunityArtifactKindV1;

export const STORE_KIND_GLYPHS: Readonly<Record<StoreMarkKind | 'bot', IconName>> =
  {
    app: 'rocket-launch',
    theme: 'palette',
    designSystem: 'stack',
    designTemplate: 'layout',
    workflow: 'tree-structure',
    asset: 'image',
    pet: 'paw-print',
    browserExtension: 'globe',
    mcpServer: 'plug',
    skill: 'book-open',
    agent: 'robot',
    provider: 'cube',
    plugin: 'squares-four',
    software: 'desktop',
    starter: 'folder-plus',
    bot: BOTS_GLYPH,
    botTemplate: BOTS_GLYPH,
    prompt: 'file-text',
    promptBundle: 'folders',
    role: 'user-circle',
    launchProfile: 'rocket-launch',
    board: 'kanban',
    crew: 'users',
    widget: 'squares-four',
    approvalProfile: 'shield-check',
    projectSetup: 'folder-plus',
  };

/** A glyph stands at 20 in a mark column (S10 §5.2), smaller only where the column is; a page header draws its own size. */
const GLYPH_PX = 20;
const glyphSize = (size: number) =>
  size >= HAPPIER_PAGE_METRICS.pageHeaderMarkSlotPx ? HAPPIER_PAGE_METRICS.pageHeaderMarkGlyphPx : Math.min(size, GLYPH_PX);

/**
 * What every Store surface knows about an item's identity without a per-item read. A surface passes the facts it
 * holds; the same item yields the same facts on Discover, a kind page, Search and its listing.
 */
export type StoreMarkFacts = Readonly<{
  kind: StoreMarkKind;
  title: string;
  /** Artwork its listing admitted (a registry item's icon). */
  brand?: HostCatalogMark | null;
  /** A selected pack already carries its members in the exact listing payload. */
  packArtwork?: RegistryAssetPackPayloadV1['items'][number];
  providerContributionKey?: string | null;
  providerIcon?: React.ComponentProps<typeof ProviderIcon>['icon'];
  agentId?: AgentId | null;
  /** A bundled plugin that declares the item (a software recipe): its packaged brand, when it ships one. */
  bundledPluginId?: string | null;
  /** The item's own declared glyph (a software descriptor's `icon`), drawn when it has no artwork, before its kind glyph. */
  iconToken?: string | null;
  /** A catalog listing (a registry item), as opposed to something installed without a catalog origin. */
  listing?: boolean;
}>;

const hasArtwork = (
  brand: HostCatalogMark | null | undefined,
): brand is HostCatalogMark =>
  Boolean(brand && (brand.bytes || brand.light || brand.dark));

/** The facts a catalog reference carries by itself (Discover, job cards). */
export function storeMarkFactsOfReference(
  kind: StoreKind,
  title: string,
  reference: MarketplaceCatalogReferenceV1,
): StoreMarkFacts {
  switch (reference.type) {
    case 'providerContribution':
      return {
        kind,
        title,
        providerContributionKey: reference.contributionKey,
      };
    case 'agentContribution': {
      let agentId: AgentId | null = null;
      try {
        const target = parseBackendTargetKeyV2(reference.targetKey);
        agentId = target.kind === 'backend' ? resolveCatalogAgentIdForBackendTarget(target) : null;
      } catch {
        agentId = null;
      }
      return { kind, title, agentId };
    }
    case 'software':
      return {
        kind,
        title,
        bundledPluginId:
          'pluginId' in reference.value ? reference.value.pluginId : null,
      };
    case 'registryItem':
      return { kind, title, listing: true };
  }
}

/** Whether the item draws its own artwork rather than its kind glyph (a strip of marks shows only real ones). */
export function storeItemHasArtwork(facts: StoreMarkFacts): boolean {
  return (
    Boolean(facts.providerContributionKey) ||
    Boolean(facts.agentId) ||
    hasArtwork(facts.brand) ||
    Boolean(facts.packArtwork) ||
    hasBundledPluginBrandMark(
      facts.bundledPluginId ?? null,
      facts.title,
    )
  );
}

/**
 * A Store item's one mark wherever it is listed: its own artwork (a Provider's or Agent's packaged mark, the
 * artwork its listing admits, a bundled plugin's brand). Plugins use the shared brand renderer's fallback,
 * matching their Settings identity; other kinds without artwork use their kind glyph.
 */
export function StoreItemMark(
  props: Readonly<{ facts: StoreMarkFacts; size: number }>,
): React.ReactElement {
  const { theme } = useUnistyles();
  const { facts, size } = props;
  const bundled = useBundledPluginBrandPresentation(
    facts.bundledPluginId ?? null,
    facts.title,
  );
  if (facts.providerContributionKey) {
    return (
      <ProviderIcon
        contributionKey={facts.providerContributionKey}
        icon={facts.providerIcon ?? null}
        size={size}
        color={theme.colors.text.secondary}
      />
    );
  }
  // An Agent without a packaged mark of its own (Muse) shows its plugin's brand, else the kind glyph, never a blank.
  if (facts.agentId && hasAgentIconMark(facts.agentId, theme))
    return (
      <AgentIcon
        agentId={facts.agentId}
        size={size}
        color={theme.colors.text.primary}
      />
    );
  if (facts.packArtwork)
    return <StorePackPicture asset={facts.packArtwork} size={{ width: size, height: size }} testID="store.asset.mark" />;
  const art = hasArtwork(facts.brand) ? facts.brand : bundled;
  // A plugin, or an App listing without artwork, stands on its name's initial: in a list of apps the kind glyph
  // repeated on every row says nothing about which app it is (DR4 D9). An App with no catalog origin keeps its glyph.
  if (art || facts.kind === 'plugin' || (facts.kind === 'app' && facts.listing === true))
    return <HappierBrandMark brand={art ?? { displayName: facts.title }} pixelSize={size} externallyLabelled />;
  if (facts.kind === 'skill')
    return <SkillKindGlyph size={glyphSize(size)} />;
  return (
    <Icon
      name={facts.iconToken ? resolvePluginUiIconName(facts.iconToken) : STORE_KIND_GLYPHS[facts.kind]}
      size={glyphSize(size)}
      color={theme.colors.text.secondary}
    />
  );
}
