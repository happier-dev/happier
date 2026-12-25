import * as React from 'react';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { createAgentSettingsRoute } from '@/agents/catalog/agentSettingsRoutes';
import { getResolvedAgentCatalogEntries } from '@/agents/backendCatalog/agentCatalogProjection';
import { useOpenAgentBrowse } from '@/components/settings/agents/collection/AgentCollectionList';
import { useOpenMcpAddModal } from '@/components/settings/mcpServers/add/useOpenMcpAddModal';
import { newProviderRoute } from '@/components/settings/providers/collection/providerCollectionModel';
import { useOpenSkillAddModal } from '@/components/settings/skills/add/useOpenSkillAddModal';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { useOpenStoreListing } from '../StoreListing';
import { useOpenNewApp } from '@/components/projects/starters/newAppPresentation';
import { buildPluginsHomeRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { useStoreProjectScope } from '@/components/settings/plugins/model/useStoreProjectScope';
import { useStoreChosenMachine, useStoreMachineScope, useStoreBrowserProfileScope } from '@/components/settings/plugins/model/useStoreMachineScope';
import { useStoreDirectoryState } from '@/components/settings/plugins/model/usePluginsOpenItem';
import { useNavigationFocusReturn } from '@/utils/navigation/useNavigationFocusReturn';
import { getStoreKindBinding } from './storeKinds';

/** Every category/collection opens the same source-qualified Store list, retaining its existing scopes. */
export function useOpenStoreCategory() {
  const router = useRouter();
  const { project } = useStoreProjectScope();
  const machine = useStoreChosenMachine();
  const browserProfile = useStoreBrowserProfileScope();
  const directory = useStoreDirectoryState().state;
  const navigateWithFocusReturn = useNavigationFocusReturn();
  return React.useCallback((categoryId: string, catalogSourceId: string) => {
    const href = buildPluginsHomeRoute('app', { view: 'category', category: categoryId, catalogSourceId,
      project, machine, browserProfile, query: directory?.query, filters: directory?.filters });
    const result = runGuardedNavigation(() => navigateWithFocusReturn(() => router.pushRetainingCurrent(href as never)));
    if (result !== true) fireAndForget(result, { tag: 'useOpenStoreCategory' });
  }, [router, project, machine, browserProfile, directory, navigateWithFocusReturn]);
}

/** Declaration navigation uses the existing domain route owners, independent of a displayed title. */
export function resolveStoreContributionRoute(reference: Extract<MarketplaceCatalogReferenceV1, { type: 'providerContribution' | 'agentContribution' }>): string | null {
  if (reference.type === 'providerContribution') return newProviderRoute(reference.contributionKey);
  const entry = getResolvedAgentCatalogEntries({ enabledAgentIds: [] })
    .find(candidate => candidate.backendTargetKey === reference.targetKey);
  return entry ? createAgentSettingsRoute(entry) : null;
}

type StorePrimaryActionContext = Readonly<{
  openStore: ReturnType<typeof useOpenStoreListing>;
  openMcp: ReturnType<typeof useOpenMcpAddModal>;
  openSkill: ReturnType<typeof useOpenSkillAddModal>;
  openAgent: ReturnType<typeof useOpenAgentBrowse>;
  openNewApp: ReturnType<typeof useOpenNewApp>;
  /** The Machine this Store was opened for, if any. */
  machine: ReturnType<typeof useStoreMachineScope>;
  navigate: (href: string) => void;
}>;

export type StorePrimaryAction = (reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext) => void;

export function openStoreListingPrimaryAction(reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext): void {
  context.openStore(reference);
}

function selectedRegistryPointer(reference: Extract<MarketplaceCatalogReferenceV1, { type: 'registryItem' }>) {
  return { sourceId: reference.sourceId, itemId: reference.itemId, ...(reference.version ? { version: reference.version } : {}) };
}

export function openStoreMcpPrimaryAction(reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext): void {
  if (reference.type === 'registryItem') {
    context.openMcp({ modeKey: 'catalog', initialSelection: selectedRegistryPointer(reference) });
  }
}

export function openStoreSkillPrimaryAction(reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext): void {
  if (reference.type === 'registryItem') {
    context.openSkill({ modeKey: 'browse', initialSelection: selectedRegistryPointer(reference) });
  }
}

export function openStoreAgentPrimaryAction(reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext): void {
  if (reference.type === 'registryItem') {
    context.openAgent({ initialModeKey: 'browse', initialSelection: selectedRegistryPointer(reference) });
  } else {
    openStoreContributionPrimaryAction(reference, context);
  }
}

export function openStoreStarterPrimaryAction(reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext): void {
  if (reference.type === 'registryItem') context.openNewApp(selectedRegistryPointer(reference), context.machine);
}

export function openStoreContributionPrimaryAction(reference: MarketplaceCatalogReferenceV1, context: StorePrimaryActionContext): void {
  const href = reference.type === 'agentContribution' || reference.type === 'providerContribution'
    ? resolveStoreContributionRoute(reference) : null;
  if (href) context.navigate(href);
  else context.openStore(reference);
}

/** Curated choices and directory Add buttons use the same admitted kind's native entry. */
export function useStoreOpenReference(): (reference: MarketplaceCatalogReferenceV1) => void {
  const router = useRouter();
  const openMcp = useOpenMcpAddModal();
  const openSkill = useOpenSkillAddModal();
  const openAgent = useOpenAgentBrowse();
  const openStore = useOpenStoreListing();
  const openNewApp = useOpenNewApp();
  const machine = useStoreMachineScope(false);
  const navigate = React.useCallback((href: string) => {
    const result = runGuardedNavigation(() => router.push(href as never));
    if (result !== true) fireAndForget(result, { tag: 'useStoreOpenReference.contribution' });
  }, [router]);
  return React.useCallback(reference => {
    const primaryAction = getStoreKindBinding(reference)?.primaryAction ?? openStoreListingPrimaryAction;
    primaryAction(reference, { openMcp, openSkill, openAgent, openStore, openNewApp, machine, navigate });
  }, [openAgent, openMcp, openSkill, openStore, openNewApp, machine, navigate]);
}
