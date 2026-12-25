import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { collectWorkflowLeavesV1 } from '@happier-dev/protocol/workflows/workflowDestinationsV1';
import { listWorkflowRunLentAccountsV1, readWorkflowStepAccountsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { resolveWorkflowStepSelectionV1 } from '@happier-dev/protocol/workflows/workflowStepSelectionV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useHomeCloudConsent } from '@/components/settings/connectedServices/account/useHomeCloudConsent';
import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { signInNeedsDevices, useSignInNeedingDevices } from '@/hooks/server/connectedServices/useSignInNeedingDevices';
import { getBundledAgentDeclaration, resolveBundledAgentIdFromContributionIdentity } from '@/agents/catalog/catalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { workflowBlockCardName } from '@/sync/domains/workflows/workflowBlockLabel';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { readSignInChoicesInContext } from '@/sync/ops/connectedAccounts/lendConnectedAccounts';

type HeldStep = Readonly<{ name: string }> & Pick<ReturnType<typeof resolveWorkflowStepSelectionV1>['selection'], 'agentTarget' | 'connectedServices'>;
type Choices = Awaited<ReturnType<typeof readSignInChoicesInContext>>;

/** Each Agent step with what it signs in with, as text: an edit that changes neither reads nothing again. */
export function readHeldWorkflowSteps(definition: Pick<WorkflowDefinitionV1, 'blocks' | 'defaults'> | undefined): string {
  const steps: HeldStep[] = !definition ? [] : collectWorkflowLeavesV1(definition).flatMap(leaf => {
    if (leaf.kind !== 'step') return [];
    const { agentTarget, connectedServices } = resolveWorkflowStepSelectionV1({ defaults: definition.defaults, step: leaf.execution, purpose: 'authoring' }).selection;
    return agentTarget || connectedServices ? [{ name: workflowBlockCardName(leaf), agentTarget, connectedServices }] : [];
  });
  return JSON.stringify(steps);
}

/**
 * What the AI accounts of a Workflow still need before its Home can hold it: the first one its owner hasn't allowed yet,
 * a step whose account can't be used there at all, and a step whose Agent has none. `computerAccount` is the provider
 * account its computer is made with, named when that can't carry a start while the person's devices are off.
 */
export function useHeldWorkflowSignIns(scope: ServerAccountScope | null, stepsKey: string, computerAccount: QualifiedConnectedAccountRef | null) {
  const serverId = scope?.serverId ?? null;
  const { binding } = useMountedActionExecution(serverId);
  const computerSignInEnds = useSignInNeedingDevices(binding, computerAccount);
  const steps = React.useMemo(() => JSON.parse(stepsKey) as readonly HeldStep[], [stepsKey]);
  const [read, setRead] = React.useState<Readonly<{ steps: typeof steps; choices: Choices }> | null>(null);
  React.useEffect(() => {
    if (!binding || steps.length === 0) return;
    const abort = new AbortController();
    const { signal } = abort;
    void (async () => {
      const { readSignInChoicesInContext } = await import('@/sync/ops/connectedAccounts/lendConnectedAccounts');
      const account = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
      try {
        const choices = await readSignInChoicesInContext(account, {
          // A default counts only where the step chose nothing, not even the Agent's own sign-in.
          agentTargets: new Map(steps.flatMap(({ agentTarget, connectedServices }) => connectedServices === undefined && agentTarget?.kind === 'agent' ? [[buildBackendTargetKeyV2(agentTarget), agentTarget] as const] : [])),
          connectedServices: steps.flatMap(({ connectedServices }) => connectedServices ? [connectedServices] : []),
        }, '', signal);
        if (!signal.aborted) setRead({ steps, choices });
      } finally {
        account.dispose();
      }
      // The save reads the same and refuses with the reason, so an unread choice only says nothing here.
    })().catch(() => {});
    return () => abort.abort();
  }, [binding, steps]);
  const choices = binding && read?.steps === steps ? read.choices : undefined;

  const [allowed, setAllowed] = React.useState<readonly QualifiedConnectedAccountRef[]>([]);
  const next = choices?.accounts.find(ref => !allowed.some(known => sameQualifiedConnectedAccountRef(known, ref))) ?? null;
  const consent = useHomeCloudConsent(serverId, next, 'start');
  // Current, too: a copy of a key that was replaced since is asked for again.
  const held = consent.snapshot?.ready === true;
  React.useEffect(() => {
    if (held && next) setAllowed(previous => [...previous, next]);
  }, [held, next]);

  const targets = React.useMemo(() => next ? [{ key: 'next', target: { kind: 'account' as const, account: next } }] : [], [next]);
  const { presentationsByKey, accounts } = useQualifiedConnectedAccountTargetPresentations({ binding, targets, readAccounts: Boolean(choices?.accounts.length) });
  if (!choices) return { computerSignInEnds, unusableStep: null, stepWithoutAccount: null, ask: null };
  const { signIns } = choices;
  const uses = steps.map(step => {
    const chosen = readWorkflowStepAccountsV1(step, signIns);
    return { step, named: Object.values(chosen?.bindingsByServiceId ?? {}).filter(binding => binding.source !== 'native').length,
      own: chosen ? listWorkflowRunLentAccountsV1([chosen], signIns.pools) : [] };
  });
  // The Home keeps a copy only of a key: not of a subscription that has to be renewed, nor of somebody else's account.
  const unusable = uses.find(({ named, own }) => own.length < named
    || own.some(ref => signInNeedsDevices(accounts, ref)));
  const withoutAccount = uses.find(({ named, step }) => named === 0 && step.agentTarget?.kind === 'agent'
    && Boolean(getBundledAgentDeclaration(resolveBundledAgentIdFromContributionIdentity(step.agentTarget.identity) ?? '')?.connectedAccounts?.length));
  return {
    computerSignInEnds,
    unusableStep: unusable?.step.name ?? null,
    stepWithoutAccount: withoutAccount?.step.name ?? null,
    ask: next && consent.snapshot && !consent.snapshot.ready && consent.canGrant ? {
      account: presentationsByKey.next?.accessibilityLabel ?? next.accountId, home: consent.home, pending: consent.pending,
      allow: () => { void consent.change('grant'); },
    } : null,
  };
}
