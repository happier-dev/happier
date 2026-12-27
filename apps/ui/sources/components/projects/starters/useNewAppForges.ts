import * as React from 'react';
import {
  validateDeploySuggestionV1,
  type DeploySuggestionCatalogV1,
} from '@happier-dev/protocol/deployments/suggestions/deploySuggestionsV1';
import { DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1 } from '@happier-dev/protocol/projects/starters/createV1';
import type { ScmHostingRepositoryDescribePublishTargetsResponse } from '@happier-dev/protocol/scm';
import type { ScmHostingProviderKind } from '@happier-dev/protocol/scm/pullRequests';

import { resolveSourceControlPublishRepositoryRemediation } from '@/components/workspaces/scm/update/resolveSourceControlPublishRepositoryRemediation';
import { useDaemonScmContributionCatalog } from '@/scm/registry/useDaemonScmContributionCatalog';
import { readDeploySuggestionCatalog } from '@/execution/llmTasks/suggestDeploySetup';
import { serverAccountScopedResourceKey, serverAccountScopeKeySuffix, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { machineScmHostingRepositoryDescribePublishTargets } from '@/sync/ops/scm/machineScm';

import type { NewAppAutoChosen } from './auto/useNewAppAutoSuggestions';

type PublishTarget = Extract<
  ScmHostingRepositoryDescribePublishTargetsResponse,
  { success: true }
>['targets'][number];

export function forgePublishTargetKey(target: PublishTarget): string {
  return `${target.provider.id}\u0000${target.provider.baseUrl}\u0000${target.owner}\u0000${target.ownerKind}`;
}

/** Where the new repository would go on one forge, as the Machine's SCM owner describes it. */
export type ForgeOwnerFact =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{
      kind: 'ready';
      owner: string;
      target: PublishTarget;
      targets: readonly PublishTarget[];
      selectedTargetKey: string;
    }>
  | Readonly<{ kind: 'needsAccount' | 'unavailable'; providerName: string | null; providerId?: string; code?: string }>;

export type NewAppForge = Readonly<DeploySuggestionCatalogV1['forges'][number]>;

const LOADING: ForgeOwnerFact = Object.freeze({ kind: 'loading' });
const UNAVAILABLE: ForgeOwnerFact = Object.freeze({ kind: 'unavailable', providerName: null });
const NO_FORGES: readonly NewAppForge[] = Object.freeze([]);

/**
 * Code lives on (journey-deploy F5). The offered forges come from the catalog snapshot (`forges`): a suggested setup
 * keeps only forges its validator still admits with the suggested target; a starter picked by hand reads just the
 * publisher projection, since no target is chosen yet. Describe the chosen forge on entry, and the
 * remaining offered forges when the picker opens.
 */
export function useNewAppForges(
  params: Readonly<{
    scope: ServerAccountScope | null;
    machineId: string | null;
    homeDir: string | null;
    active: boolean;
    suggestion: NewAppAutoChosen | null;
  }>,
) {
  const { scope, machineId, homeDir, active, suggestion } = params;
  const catalogKey = scope ? serverAccountScopeKeySuffix(scope) : null;
  const [ownCatalog, setOwnCatalog] = React.useState<Readonly<{
    key: string;
    catalog: DeploySuggestionCatalogV1 | null;
    code: string | null;
  }> | null>(null);
  const catalogRead = React.useRef<string | null>(null);
  const retryCatalog = React.useCallback(() => {
    if (!active || suggestion || !scope || !catalogKey || catalogRead.current === catalogKey) return;
    catalogRead.current = catalogKey;
    const settle = (catalog: DeploySuggestionCatalogV1 | null, code: string | null) => {
      if (catalogRead.current !== catalogKey) return;
      if (code) catalogRead.current = null;
      setOwnCatalog({ key: catalogKey, catalog, code });
    };
    void readDeploySuggestionCatalog({ serverId: scope.serverId, expectedAccountId: scope.accountId,
      input: { projection: 'forges' } }).then((listed) => {
      if (listed.kind === 'failed') settle(null, listed.code);
      else settle(listed.catalog, listed.catalog.issues?.find(issue => issue.section === 'forges')?.code ?? null);
    }, (error: unknown) => {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      settle(null, typeof code === 'string' ? code : 'action_failed');
    });
  }, [active, catalogKey, scope, suggestion]);
  React.useEffect(retryCatalog, [retryCatalog]);

  const ownRead = ownCatalog?.key === catalogKey ? ownCatalog : null;
  const catalog = suggestion?.catalog ?? ownRead?.catalog;
  const forges = React.useMemo((): readonly NewAppForge[] => {
    if (!catalog) return NO_FORGES;
    if (!suggestion) return catalog.forges;
    const { recommendation } = suggestion;
    return catalog.forges.filter(
      (forge) =>
        validateDeploySuggestionV1(
          {
            recommendations: [
              { ...recommendation, repositoryProviderKind: forge.providerKind },
            ],
          },
          catalog,
        ).recommendations.length === 1,
    );
  }, [catalog, suggestion]);

  const [picked, setPicked] = React.useState<string | null>(null);
  const offered = (kind: string | null | undefined): kind is ScmHostingProviderKind =>
    Boolean(kind) && forges.some((forge) => forge.providerKind === kind);
  const suggested = suggestion?.recommendation.repositoryProviderKind;
  // Before the snapshot arrives, the default forge stands alone (GitHub is the default, decision 6).
  const chosen = !catalog
    ? DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1
    : offered(picked)
      ? picked
      : offered(suggested)
        ? suggested
        : offered(DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1)
          ? DEFAULT_PROJECT_REPOSITORY_PROVIDER_KIND_V1
          : (forges[0]?.providerKind ?? null);

  const [owners, setOwners] = React.useState<
    Readonly<Record<string, ForgeOwnerFact>>
  >({});
  const [selectedTargetKeys, setSelectedTargetKeys] = React.useState<
    Readonly<Record<string, string>>
  >({});
  const [probes] = React.useState(() => ({ current: new Map<string, number>() }));
  // Each account's Machine describes its own forge owners. Switching back reuses that account's facts.
  const keyOf = React.useCallback((providerKind: string) => scope
    ? serverAccountScopedResourceKey(scope, machineId ?? '', homeDir ?? '', providerKind)
    : '', [homeDir, machineId, scope]);

  const describe = React.useCallback(
    (providerKind: ScmHostingProviderKind) => {
      const key = keyOf(providerKind);
      if (!scope || !machineId || !homeDir) {
        setOwners((current) => ({
          ...current,
          [key]: UNAVAILABLE,
        }));
        return;
      }
      const probe = (probes.current.get(key) ?? 0) + 1;
      probes.current.set(key, probe);
      setOwners((current) =>
        current[key]?.kind === 'ready'
          ? current
          : { ...current, [key]: LOADING },
      );
      const settle = (fact: ForgeOwnerFact) => {
        if (probes.current.get(key) === probe)
          setOwners((current) => ({ ...current, [key]: fact }));
      };
      void machineScmHostingRepositoryDescribePublishTargets(machineId, {
        cwd: homeDir,
        providerKind,
      }, scope)
        .then((response) => {
          // The Git panel's publish owner decides what a describe answer needs; New app reads the same verdict.
          const targets = response.success ? response.targets : [];
          const target =
            targets.find((candidate) => candidate.isDefault) ??
            targets[0] ??
            null;
          const verdict = resolveSourceControlPublishRepositoryRemediation({
            targetsResponse: response,
            selectedTarget: target,
            publishFailure: null,
          });
          const providerName = target?.provider.displayName ?? null;
          if (target && verdict.authState !== null && !verdict.authUnavailable) {
            settle({
              kind: 'ready',
              owner: target.owner,
              target,
              targets,
              selectedTargetKey: forgePublishTargetKey(target),
            });
            return;
          }
          const code = response.success ? undefined
            : typeof response.actionErrorCode === 'string' ? response.actionErrorCode : response.errorCode;
          const kind = verdict.action !== null || (response.success && !verdict.authState) ? 'needsAccount' : 'unavailable';
          settle({ kind, providerName, ...(target ? { providerId: target.provider.id } : {}), ...(code ? { code } : {}) });
        })
        .catch(() => settle(UNAVAILABLE));
    },
    [homeDir, keyOf, machineId, scope],
  );

  const probeOnce = React.useCallback((providerKind: ScmHostingProviderKind) => {
    if (active && !probes.current.has(keyOf(providerKind))) describe(providerKind);
  }, [active, describe, keyOf]);
  React.useEffect(() => {
    if (chosen) probeOnce(chosen);
  }, [chosen, probeOnce]);
  const probeAll = React.useCallback(() => {
    for (const forge of forges) probeOnce(forge.providerKind);
  }, [forges, probeOnce]);

  const markNeedsAccount = React.useCallback(() => {
    if (chosen)
      setOwners((current) => ({
        ...current,
        [keyOf(chosen)]: { kind: 'needsAccount', providerName: null },
      }));
  }, [chosen, keyOf]);
  const recheck = React.useCallback(() => {
    if (chosen) describe(chosen);
  }, [chosen, describe]);

  const resolveOwnerFact = React.useCallback(
    (providerKind: string): ForgeOwnerFact | undefined => {
      const key = keyOf(providerKind);
      const fact = owners[key];
      if (!fact || fact.kind !== 'ready') return fact;
      const pickedKey = selectedTargetKeys[key];
      if (!pickedKey || pickedKey === fact.selectedTargetKey) return fact;
      const selected = fact.targets.find(
        (candidate) => forgePublishTargetKey(candidate) === pickedKey,
      );
      if (!selected) return fact;
      return {
        ...fact,
        owner: selected.owner,
        target: selected,
        selectedTargetKey: pickedKey,
      };
    },
    [keyOf, owners, selectedTargetKeys],
  );
  const chooseTarget = React.useCallback(
    (targetKey: string) => {
      if (!chosen) return;
      const key = keyOf(chosen);
      setSelectedTargetKeys((current) =>
        current[key] === targetKey ? current : { ...current, [key]: targetKey },
      );
    },
    [chosen, keyOf],
  );
  const owner = React.useMemo(
    () => (chosen ? (resolveOwnerFact(chosen) ?? LOADING) : UNAVAILABLE),
    [chosen, resolveOwnerFact],
  );

  const scm = useDaemonScmContributionCatalog({
    machineId: active && owner.kind === 'needsAccount' ? machineId : null,
    serverId: scope?.serverId,
  });
  const hostingProviders = owner.kind !== 'needsAccount' || scm.state !== 'fresh' ? []
    : scm.hostingProviders.filter(provider => provider.kind === chosen && (!owner.providerId || provider.id === owner.providerId));
  const setupService = hostingProviders.length === 1 ? hostingProviders[0]?.authService : null;

  return {
    forges,
    chosen,
    setupService,
    catalogFailure: suggestion ? null : ownRead?.code ?? null,
    retryCatalog,
    owner,
    ownerOf: resolveOwnerFact,
    choose: setPicked,
    chooseTarget,
    probeAll,
    recheck,
    markNeedsAccount,
  };
}
