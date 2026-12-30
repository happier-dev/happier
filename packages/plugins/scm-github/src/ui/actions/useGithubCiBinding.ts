import { useMemo } from 'react';
import type { JsonValue, PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { ScmHostingRepositoryIdentityV1 } from '@happier-dev/plugin-sdk/scm';
import { createForgeCiAdapterV1 } from '@happier-dev/forge-ci/runtime';
import {
  useForgeCiReadsV1,
  type ForgeCiBindingV1,
} from '@happier-dev/forge-ci/ui';
import { usePluginHostApi, useSurfaceContext } from '@happier-dev/plugin-ui';
import {
  GITHUB_CI_ACTION_REFS_V1,
} from './model.js';
import { useGithubAccountChoiceV1 } from '../forge/githubAccountChoice.js';

const GITHUB_FORGE_NAME = 'GitHub';

/**
 * The one GitHub CI binding for a mounted surface (Actions page, PR Checks drill-down, rail, Overview): the single
 * L02 adapter over this plugin's CI Actions, invoked through the ordinary plugin/automation Action path,
 * and the shared read owner leased from the host's ephemeral scope. Every shared CI view takes this object; no
 * surface constructs a second adapter or read owner. User writes bind their exact Action at the physical control.
 */
export function useGithubCiBindingV1(
  /** Null reads nothing. */
  _repository: ScmHostingRepositoryIdentityV1 | null = null,
  options: Readonly<{
    /** The mounted renderer's existing cancellation lifetime. */
    signal?: AbortSignal;
    /** Account disclosure for repair and presentation; it does not select the native Action's credential. */
    account?: ConnectedAccountRef | null;
    accountLabel?: string | null;
    machineLabel?: string | null;
    fix?: ForgeCiBindingV1['fix'];
    fixAgentLabel?: string;
  }> = {},
): ForgeCiBindingV1 {
  const host = usePluginHostApi();
  const { target } = useSurfaceContext();
  const accountChoice = useGithubAccountChoiceV1();
  const adapter = useMemo(
    () =>
      createForgeCiAdapterV1({
        actionRefs: GITHUB_CI_ACTION_REFS_V1,
        invoke: (
          action: PluginContributionRef,
          input: JsonValue,
          invocation?: Readonly<{ signal?: AbortSignal }>,
        ) =>
          host.executeAction(action, input, invocation),
        }),
    [host],
  );
  // Separate supplied account disclosures, without treating them as credential
  // admission. The Action owns its actual purpose binding and native fallback.
  const accountKey = options.account
    ? JSON.stringify([options.account.service.pluginId, options.account.service.localId, options.account.accountId])
    : 'default';
  // Session purpose bindings can differ before either changes. The admitted
  // surface target is part of the invocation scope, not a credential selector.
  const targetKey = target.kind === 'session' ? ['session', target.sessionId]
    : target.kind === 'project' ? ['project', target.projectKey] : [target.kind];
  const repositoryKey = _repository === null ? null : [_repository.kind, _repository.deployment, _repository.repository];
  const reads = useForgeCiReadsV1({
    adapter,
    scopeKey: `github/${JSON.stringify([accountKey, targetKey, repositoryKey])}`,
    // Each read is an Account Action that admits itself. A Machine cannot watch one for a second admission.
    ...(_repository === null ? { readAuthority: null } : {}),
    ...(options.signal === undefined ? {} : { signal: options.signal }),
  });
  return useMemo<ForgeCiBindingV1>(
    () => ({
      reads,
      adapter,
      actionRefs: GITHUB_CI_ACTION_REFS_V1,
      about: {
        forgeName: GITHUB_FORGE_NAME,
        accountLabel: options.accountLabel ?? null,
        machineLabel: options.machineLabel ?? null,
        accountChoice,
      },
      account: options.account ?? null,
      ...(options.fix === undefined ? {} : { fix: options.fix, fixAgentLabel: options.fixAgentLabel }),
    }),
    [
      reads,
      adapter,
      options.account,
      options.accountLabel,
      options.machineLabel,
      accountChoice,
      options.fix,
      options.fixAgentLabel,
    ],
  );
}

/** The read owner alone, for surfaces that only list (the runs Collection's data model). */
export function useGithubCiReadsV1(
  options?: Parameters<typeof useGithubCiBindingV1>[0],
) {
  return useGithubCiBindingV1(options).reads;
}
