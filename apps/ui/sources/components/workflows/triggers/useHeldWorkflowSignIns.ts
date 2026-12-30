import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { readSessionModelSelectionProviderConnectionId } from '@happier-dev/protocol/providers/selection/v2';
import { listRefusedRunProvidersV1 } from '@happier-dev/protocol/workflows/workflowRunProvidersV1';
import { listWorkflowRunLentAccountsV1, readWorkflowStepAccountsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { changeHomeKeyUse, readHomeKeyUse } from '@/components/secrets/homeKeyUse';
import { readHomeName } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { useHomeCloudConsent } from '@/components/settings/connectedServices/account/useHomeCloudConsent';
import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { signInNeedsDevices, useSignInNeedingDevices } from '@/hooks/server/connectedServices/useSignInNeedingDevices';
import { getBundledAgentDeclaration, resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readAuthoredWorkflowSteps } from '@/sync/domains/workflows/workflowAuthoredSteps';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { readHeldSignInChoicesInContext } from '@/sync/ops/connectedAccounts/lendConnectedAccounts';
import { t } from '@/text';

type HeldStep = Readonly<{ name: string }> & Pick<ReturnType<typeof readAuthoredWorkflowSteps>[number]['selection'], 'agentTarget' | 'connectedServices' | 'modelSelection'>;
type Choices = Awaited<ReturnType<typeof readHeldSignInChoicesInContext>>;
/** A saved key of a Provider connection, and whether its owner lets the Home read it. `null`: the Home couldn't say. */
type ProviderKey = Readonly<{ resourceId: string; name: string; allowed: boolean | null }>;
const readProviderConnectionId = ({ modelSelection }: HeldStep) => modelSelection ? readSessionModelSelectionProviderConnectionId(modelSelection) : null;

/** Each Agent step with what it signs in with, as text: an edit that changes neither reads nothing again. */
export function readHeldWorkflowSteps(definition: Pick<WorkflowDefinitionV1, 'blocks' | 'defaults'> | undefined): string {
  const steps: HeldStep[] = !definition ? [] : readAuthoredWorkflowSteps(definition).flatMap(({ name, selection }) => {
    const { agentTarget, connectedServices, modelSelection } = selection;
    return agentTarget || connectedServices || modelSelection ? [{ name, agentTarget, connectedServices, modelSelection }] : [];
  });
  return JSON.stringify(steps);
}

async function readProviderKeys(account: LazyActionAccountContext, refs: readonly string[], signal: AbortSignal): Promise<ProviderKey[]> {
  if (refs.length === 0) return [];
  const { readSavedSecretCatalogLabelsInContext } = await import('@/sync/api/account/apiSavedSecretCatalog');
  const catalog = await readSavedSecretCatalogLabelsInContext(account, signal);
  return await Promise.all(refs.flatMap(ref => {
    const entry = catalog.ok ? catalog.resources.find(resource => 'ref' in resource && resource.ref === ref) : undefined;
    const parsed = parseSavedSecretRefV1(ref);
    if (parsed.kind !== 'shared_resource') return [];
    const { resourceId } = parsed;
    return [readHomeKeyUse(account.accountLifetime.scope, resourceId, signal).then(allowed => ({ resourceId, allowed,
      name: (entry && 'name' in entry ? entry.name : null) ?? t('secrets.catalog.unavailableName') }))];
  }));
}

/**
 * What the AI accounts and Providers of a Workflow still need before its Home can hold it: the first account or key its
 * owner hasn't allowed yet, a step whose account or Provider can't be used there at all, and a step whose Agent has no account.
 * `computerAccount` is the provider account its computer is made with, named when that can't carry a start while the
 * person's devices are off.
 */
export function useHeldWorkflowSignIns(scope: ServerAccountScope | null, stepsKey: string, computerAccount: QualifiedConnectedAccountRef | null) {
  const serverId = scope?.serverId ?? null;
  const { binding } = useMountedActionExecution(serverId);
  const computerSignInEnds = useSignInNeedingDevices(binding, computerAccount);
  const steps = React.useMemo(() => JSON.parse(stepsKey) as readonly HeldStep[], [stepsKey]);
  const [read, setRead] = React.useState<Readonly<{ steps: typeof steps; choices: Choices; missingKeys: readonly string[]; keys: readonly ProviderKey[] }> | null>(null);
  const [keyAnswers, answered] = React.useReducer((count: number) => count + 1, 0);
  const [keyPending, setKeyPending] = React.useState(false);
  React.useEffect(() => {
    if (!binding || steps.length === 0) return;
    const abort = new AbortController();
    const { signal } = abort;
    void (async () => {
      const { readHeldSignInChoicesInContext, readKeysHomeCannotHoldInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
      const account = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
      try {
        const choices = await readHeldSignInChoicesInContext(account, {
          // A default counts only where the step chose nothing, not even the Agent's own sign-in or a model of an own Provider.
          agentTargets: new Map(steps.flatMap(step => [step.agentTarget].flatMap(agentTarget => step.connectedServices === undefined && !readProviderConnectionId(step) && agentTarget?.kind === 'agent' ? [[buildBackendTargetKeyV2(agentTarget), agentTarget] as const] : []))),
          connectedServices: steps.flatMap(({ connectedServices }) => connectedServices ? [connectedServices] : []),
          providerConnectionIds: new Set(steps.flatMap(step => readProviderConnectionId(step) ?? [])),
        }, signal);
        const refs = choices?.providerKeyRefs ?? [];
        const missingKeys = await readKeysHomeCannotHoldInContext(account, refs, signal);
        const keys = await readProviderKeys(account, refs.filter(ref => !missingKeys.includes(ref)), signal);
        if (!signal.aborted) setRead({ steps, choices, missingKeys, keys });
      } finally {
        account.dispose();
      }
      // The save reads the same and refuses with the reason, so an unread choice only says nothing here.
    })().catch(() => {});
    return () => abort.abort();
  }, [binding, steps, keyAnswers]);
  const choices = binding && read?.steps === steps ? read.choices : undefined;

  const accountRefs = choices?.accounts;
  const targets = React.useMemo(() => accountRefs?.map((account, index) => ({
    key: String(index), target: { kind: 'account' as const, account },
  })) ?? [], [accountRefs]);
  const { presentationsByKey, accounts } = useQualifiedConnectedAccountTargetPresentations({ binding, targets });
  const [readyReads, setReadyReads] = React.useState<readonly Readonly<{
    binding: NonNullable<typeof binding>;
    account: QualifiedConnectedAccountRef;
    credentialRevision: string | null | undefined;
  }>[]>([]);
  const next = accountRefs?.map((account, index) => ({
    account, key: String(index),
    credentialRevision: accounts.find(row => sameQualifiedConnectedAccountRef(row.ref, account))?.credentialRevision,
  })).find(candidate => !readyReads.some(ready => ready.binding === binding
    && ready.credentialRevision === candidate.credentialRevision
    && sameQualifiedConnectedAccountRef(ready.account, candidate.account)));
  const nextAccount = next?.account ?? null;
  const consent = useHomeCloudConsent(binding?.scope, nextAccount, 'start', next?.credentialRevision);
  const ready = consent.snapshot?.ready === true;
  const credentialRevision = consent.snapshot?.credentialRevision;
  React.useEffect(() => {
    if (!ready || !nextAccount || !binding) return;
    setReadyReads(previous => [...previous.filter(result => result.binding === binding
      && !sameQualifiedConnectedAccountRef(result.account, nextAccount)), { binding, account: nextAccount, credentialRevision }]);
  }, [ready, nextAccount, binding, credentialRevision]);

  if (!choices) return { computerSignInEnds, unusableStep: null, stepWithoutProvider: null, stepWithoutAccount: null, ask: null };
  const { signIns } = choices;
  const uses = steps.map(step => {
    const chosen = readWorkflowStepAccountsV1(step, signIns);
    return { step, named: Object.values(chosen?.bindingsByServiceId ?? {}).filter(binding => binding.source !== 'native').length,
      own: chosen ? listWorkflowRunLentAccountsV1([chosen], signIns.pools) : [] };
  });
  // The Home keeps a copy only of a key: not of a subscription that has to be renewed, nor of somebody else's account.
  const refusedProviders = listRefusedRunProvidersV1(signIns.providers, read?.missingKeys ?? []);
  const withoutProvider = steps.find(step => refusedProviders.has(readProviderConnectionId(step) ?? ''));
  const key = read?.keys.find(({ allowed }) => allowed === false);
  const unusable = uses.find(({ named, own }) => own.length < named
    || own.some(ref => signInNeedsDevices(accounts, ref)));
  const withoutAccount = uses.find(({ named, step }) => named === 0 && !readProviderConnectionId(step) && step.agentTarget?.kind === 'agent'
    && Boolean(getBundledAgentDeclaration(resolveBundledAgentIdFromContributionIdentity(step.agentTarget.identity) ?? '')?.connectedAccounts?.length));
  return {
    computerSignInEnds,
    unusableStep: unusable?.step.name ?? null,
    stepWithoutProvider: withoutProvider?.name ?? null,
    stepWithoutAccount: withoutAccount?.step.name ?? null,
    ask: next && consent.snapshot && !consent.snapshot.ready && consent.canGrant ? {
      text: t('workflows.triggers.custody.accountAsk', { home: consent.home,
        account: presentationsByKey[next.key]?.accessibilityLabel ?? next.account.accountId }), pending: consent.pending,
      allow: () => { void consent.change('grant'); },
    } : key && binding ? {
      text: t('workflows.triggers.custody.providerKeyAsk', { home: readHomeName(binding.scope.serverId), key: key.name }), pending: keyPending,
      allow: () => {
        setKeyPending(true);
        void changeHomeKeyUse(binding.scope, key.resourceId, 'allow').then(answered).catch(() => {}).finally(() => setKeyPending(false));
      },
    } : null,
  };
}
