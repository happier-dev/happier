import * as React from 'react';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import type { PluginWorkflowContributionV1 } from '@happier-dev/protocol/plugins/manifest';
import { useUnistyles } from 'react-native-unistyles';

import { useCurrentUiContextLocalCommands, type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import type { InstalledPluginSettledSetupKind } from '../model/installedPluginSetup';
import { pluginListingAdds } from '../model/pluginContributionKindLabel';
import { browseCategoryTitle, describePluginContentCountRows, describePluginContentOmissions, describePluginGitRef, pluginGitRepositoryLabel } from '../model/pluginMarketplaceModel';
import type { PluginMarketplaceCatalogEntry } from '../readPluginMarketplaceCatalog';
import { BrowserExtensionListingFacts, type BrowserExtensionListingFactsProps } from './BrowserExtensionListingFacts';

function realmLabels(entry: PluginMarketplaceCatalogEntry): readonly string[] {
  return entry.executableRealms.map((realm) => {
    if (realm === 'daemon')
      return t('settingsPlugins.discover.executableRealm.daemon');
    if (realm === 'client')
      return t('settingsPlugins.discover.executableRealm.client');
    return t('settingsPlugins.discover.executableRealm.hostedWeb');
  });
}

function platformLabels(
  entry: PluginMarketplaceCatalogEntry,
): readonly string[] {
  return entry.platforms.map((platform) => {
    if (platform === 'darwin')
      return t('settingsPlugins.discover.platform.darwin');
    if (platform === 'linux')
      return t('settingsPlugins.discover.platform.linux');
    if (platform === 'windows')
      return t('settingsPlugins.discover.platform.windows');
    if (platform === 'web') return t('settingsPlugins.discover.platform.web');
    if (platform === 'ios') return t('settingsPlugins.discover.platform.ios');
    return t('settingsPlugins.discover.platform.android');
  });
}

/** A fact value from lower-case catalog fragments ("background service · app"). */
function describeCatalogFacts(values: readonly string[]): string {
  const joined = joinHappierFacts(...values);
  if (!joined) return t('settingsPlugins.installReviewSections.none');
  return joined.charAt(0).toLocaleUpperCase() + joined.slice(1);
}

/** One thing a listing adds, and the Setup step kind whose completion it can report. */
type PluginListingAddRow = Readonly<{ key: string; title: string; description?: string; setupKind?: InstalledPluginSettledSetupKind }>;

/**
 * What a listing adds, from its published manifest summary: a vendor package's own counts ("8 skills"), else the
 * kinds a Happier listing declares. The one projection behind What it adds and the install consent's "Uses".
 */
function projectPluginListingAddRows(entry: PluginMarketplaceCatalogEntry): readonly PluginListingAddRow[] {
  const counts = entry.vendorPlugin?.contentCounts;
  if (counts) return describePluginContentCountRows(counts).map(row => ({
    key: row.key, title: row.title, ...(row.key === 'mcpServers' ? { setupKind: 'mcpSignIn' as const } : {}),
  }));
  return pluginListingAdds(entry.contributions).map(add => ({
    key: add.key, title: add.title, description: add.description,
    ...(add.key === 'mcp' ? { setupKind: 'mcpSignIn' as const }
      : add.key === 'connectedAccounts' ? { setupKind: 'connectedAccount' as const }
        : add.key === 'machineRecipes' ? { setupKind: 'machineRecipe' as const } : {}),
  }));
}

/**
 * The install consent's sentence (lab ideas-1118-platform round 4, "Install is the consent"): what the plugin uses,
 * from the same projection What it adds shows, then where its code comes from when the vendor declared it. The folder
 * stays a published fact in Details. A listing that declares no contents says so rather than saying nothing.
 */
export function describePluginListingConsent(entry: PluginMarketplaceCatalogEntry): string {
  const uses = projectPluginListingAddRows(entry).map(row => row.title);
  const source = entry.gitSource
    ? [pluginGitRepositoryLabel(entry.gitSource.locator), describePluginGitRef(entry.gitSource.ref)].filter((part): part is string => part !== null).join(' · ')
    : null;
  if (uses.length > 0) {
    return source ? t('settingsPlugins.surfaces.listingUsesFrom', { uses: joinList(uses), source })
      : t('settingsPlugins.surfaces.listingUses', { uses: joinList(uses) });
  }
  return source ? t('settingsPlugins.surfaces.listingUnlistedFrom', { source }) : t('settingsPlugins.surfaces.listingUnlisted');
}

function settledAddLine(kind: InstalledPluginSettledSetupKind): string {
  switch (kind) {
    case 'connectedAccount': return t('settingsPlugins.surfaces.addsSettledConnected');
    case 'mcpSignIn': return t('settingsPlugins.surfaces.addsSettledSignedIn');
    case 'machineRecipe': return t('settingsPlugins.surfaces.addsSettledRecipe');
  }
}

/**
 * What a marketplace listing adds, from its published manifest summary. One owner for the Plugins listing page and
 * every Add flow that offers a plugin (Add an agent, P9 F6). Once installed, a kind whose Setup has settled reads
 * that live fact ("Signed in") in place of its declared line.
 */
export function PluginListingAddsSection(
  props: Readonly<{
    entry: PluginMarketplaceCatalogEntry;
    description?: string;
    testID?: string;
    /** Given only for an installed listing: its suggestions offer Use and the matching agent command. */
    onOpenSuggestedAutomation?: (automation: PluginSuggestedAutomation) => void | Promise<void>;
    /** The installed plugin's Setup kinds whose every step is done (from the Setup owner). */
    settledSetupKinds?: ReadonlySet<InstalledPluginSettledSetupKind>;
  }>,
) {
  const { entry, settledSetupKinds } = props;
  const vendor = entry.vendorPlugin;
  const rows = React.useMemo(() => projectPluginListingAddRows(entry), [entry]);
  const omissions = describePluginContentOmissions(vendor?.notImported);
  const automations = React.useMemo<readonly PluginSuggestedAutomation[]>(() => {
    const readText = createPluginLocalizedTextResolver({ projection: null });
    return (vendor?.suggestedAutomations ?? EMPTY_AUTOMATIONS).map(({ title, description, ...automation }) => ({
      ...automation, title: readText(entry.id, title),
      ...(description === undefined ? {} : { description: readText(entry.id, description) }),
    }));
  }, [entry.id, vendor?.suggestedAutomations]);
  const openSuggestion = props.onOpenSuggestedAutomation;
  const useLabel = t('settingsPlugins.surfaces.suggestedAutomationUse');
  // The explicit Use is also a mounted command, so an agent in this Window opens the same private draft.
  const commands = React.useMemo<readonly CurrentUiContextLocalCommand[]>(() => openSuggestion ? automations.map(automation => ({
    key: `plugin.listing.suggestion.use:${entry.sourceId}:${entry.id}:${automation.id}`,
    title: `${useLabel}: ${automation.title}`,
    invoke: () => openSuggestion(automation),
  })) : [], [automations, entry.id, entry.sourceId, openSuggestion, useLabel]);
  useCurrentUiContextLocalCommands(commands, { contextKey: `plugin.listing:${entry.sourceId}:${entry.id}` });
  const hasAdds = rows.length > 0 || omissions.length > 0;
  return (
    <>
      {hasAdds ? (
        <ItemGroup
          title={t('settingsPlugins.catalog.adds')}
          {...(props.description ? { description: props.description } : {})}
        >
          {rows.map((row, index) => {
            const settled = row.setupKind && settledSetupKinds?.has(row.setupKind) ? settledAddLine(row.setupKind) : null;
            const subtitle = settled ?? row.description;
            return (
              <Item
                key={row.key}
                testID={index === 0 && props.testID ? props.testID : `settings.plugins.listing.adds.${row.key}`}
                title={row.title}
                {...(subtitle ? { subtitle } : {})}
                mode="info"
                showChevron={false}
              />
            );
          })}
          {omissions.length > 0 ? (
            <Item testID="settings.plugins.listing.notImported" title={t('settingsPlugins.gitInstall.notImported')}
              subtitle={omissions.join(', ')} mode="info" showChevron={false} />
          ) : null}
        </ItemGroup>
      ) : null}
      {automations.length > 0 ? (
        <ItemGroup title={t('settingsPlugins.surfaces.suggestedAutomationsTitle')}>
          {automations.map((automation) => (
            <Item
              key={automation.id}
              testID={`settings.plugins.listing.suggestedAutomation.${automation.id}`}
              title={automation.title}
              {...(automation.description ? { subtitle: automation.description } : {})}
              mode="info"
              showChevron={false}
              accessoryLayout="adaptive"
              // Before install a suggestion only says when it becomes usable (lab ideas-1118-platform scene 2): its
              // draft would run against code that is not installed yet. Once installed, Use opens an unsaved draft in
              // the Workflow editor; nothing is saved until its Save.
              {...(openSuggestion ? {} : { detail: t('settingsPlugins.surfaces.suggestedAutomationAfterInstall') })}
              rightElement={openSuggestion ? (
                <RoundButton
                  testID={`settings.plugins.listing.suggestedAutomation.${automation.id}.use`}
                  size="small"
                  display="secondary"
                  title={useLabel}
                  accessibilityLabel={`${useLabel}: ${automation.title}`}
                  onPress={() => { void openSuggestion(automation); }}
                />
              ) : undefined}
            />
          ))}
        </ItemGroup>
      ) : null}
    </>
  );
}

/** A declared suggestion with its texts already read in the App's language. */
export type PluginSuggestedAutomation = Readonly<Omit<PluginWorkflowContributionV1, 'title' | 'description'> & { title: string; description?: string }>;
const EMPTY_AUTOMATIONS: readonly PluginWorkflowContributionV1[] = Object.freeze([]);

/**
 * A listing's published facts before install (where it runs, platforms, source, categories) and its links. A host
 * that frames these facts as the trust decision (the Add details) passes its own section title and description.
 */
type PluginCatalogListingFactsProps = Readonly<{
    entry: PluginMarketplaceCatalogEntry;
    title?: string;
    description?: string;
    testID?: string;
}>;

export function PluginListingFacts(props: PluginCatalogListingFactsProps | BrowserExtensionListingFactsProps) {
    return 'browserExtension' in props ? <BrowserExtensionListingFacts {...props} /> : <PluginCatalogListingFacts {...props} />;
}

function PluginCatalogListingFacts(props: PluginCatalogListingFactsProps) {
  const { theme } = useUnistyles();
  const { entry } = props;
  const pinnedRef = describePluginGitRef(entry.gitSource?.ref);
  const links = [
    {
      id: 'homepage',
      title: t('settingsPlugins.catalog.homepage'),
      url: entry.links.homepage,
    },
    {
      id: 'repository',
      title: t('settingsPlugins.catalog.repository'),
      url: entry.links.repository,
    },
    {
      id: 'support',
      title: t('settingsPlugins.catalog.support'),
      url: entry.links.support,
    },
    {
      id: 'universal',
      title: t('settingsPlugins.catalog.pluginPage'),
      url: entry.links.universal,
    },
  ].filter((link): link is typeof link & { url: string } => Boolean(link.url));
  return (
    <>
      <ItemGroup
        testID={props.testID}
        title={props.title ?? t('common.details')}
        {...(props.description ? { description: props.description } : {})}
      >
        {/* An undeclared fact (a content-only plugin runs nowhere of its own) has no row rather than "None". */}
        {entry.executableRealms.length > 0 ? (
          <Item
            title={t('settingsPlugins.surfaces.listingRunsIn')}
            detail={describeCatalogFacts(realmLabels(entry))}
            mode="info"
            showChevron={false}
          />
        ) : null}
        {entry.platforms.length > 0 ? (
          <Item
            title={t('settingsPlugins.surfaces.listingPlatforms')}
            detail={describeCatalogFacts(platformLabels(entry))}
            mode="info"
            showChevron={false}
          />
        ) : null}
        <Item
          title={t('settingsPlugins.surfaces.listingSource')}
          detail={entry.sourceTitle}
          mode="info"
          showChevron={false}
        />
        {/* What the vendor declared it installs from, shown as information; an undeclared ref stays absent. */}
        {entry.gitSource?.subdirectory ? (
          <Item testID="settings.plugins.listing.declaredFolder" title={t('settingsPlugins.surfaces.listingFolder')}
            detail={entry.gitSource.subdirectory} mode="info" showChevron={false} />
        ) : null}
        {pinnedRef ? (
          <Item testID="settings.plugins.listing.declaredRef" title={t('settingsPlugins.surfaces.listingPinnedTo')}
            detail={pinnedRef} mode="info" showChevron={false} />
        ) : null}
        {entry.categories.length > 0 ? (
          <Item
            title={t('settingsPlugins.surfaces.listingCategories')}
            detail={entry.categories.map(browseCategoryTitle).join(', ')}
            mode="info"
            showChevron={false}
          />
        ) : null}
      </ItemGroup>
      {links.length > 0 ? (
        <ItemGroup title={t('settingsPlugins.catalog.links')}>
          {links.map((link) => (
            <Item
              key={link.id}
              title={link.title}
              testID={`settings.plugins.listing.link.${link.id}`}
              rightElement={
                <Icon
                  name="arrow-square-out"
                  size={16}
                  color={theme.colors.text.secondary}
                />
              }
              showChevron={false}
              onPress={async () => {
                if (!(await openExternalUrl(link.url)))
                  Modal.alert(t('common.error'), t('common.requestFailed'));
              }}
            />
          ))}
        </ItemGroup>
      ) : null}
    </>
  );
}
