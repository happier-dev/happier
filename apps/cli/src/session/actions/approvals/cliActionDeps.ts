import { parseActionExecuteFailure, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CliActionDepsParams } from '../cliActionDeps/types';
import type { logger } from '@/ui/logger';
import { isManagedRetainedControlInvocation, ManagedDeleteInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ActionExecutorContext, ActionExecutorDeps } from '@happier-dev/protocol';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { isMachineTerminalOpenOrRestartActionIdV1 } from '@happier-dev/protocol/actions/specs/machineTerminalActionIdsV1';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/executor/approvalPreparation';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readAdmittedRequesterAccessClassV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectRequesterSessionCredentialDisclosure } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import type { buildPluginInstallApprovalPreview } from '@/plugins/devLoop/installApprovalPreview';
import { readPluginInstallApprovalPendingReview } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { executePluginDevLoopAction } from '@/plugins/devLoop/actions';
import type { createMarketplaceIndexService } from '@/plugins/store/marketplace/service';
import { pluginInstallUsesAccountRegistry, type CliPluginAdministrationActionDeps } from '../cliActionDeps/pluginAdministration';

export type CliApprovalActionDeps = Pick<ActionExecutorDeps, 'buildApprovalPreview' | 'recordApprovalRetirementWarning'> & Readonly<{
  artifactApprovalStore: ReturnType<typeof createCliApprovalsArtifactStore> | null;
}>;
export function createCliApprovalActionDeps(
  params: Pick<CliActionDepsParams, 'happyHomeDir'> & Readonly<{
    requesterSessionBootstrap?: Pick<NonNullable<CliActionDepsParams['requesterSessionBootstrap']>, 'attribution' | 'isCurrent'>;
  }>,
  { approvalsStore, managedMachineReferences, normalizeStringValue, pluginInstallApprovalChangeServices, readPackageScriptName, readRecord, resolvePluginInstallWorkspaceRoot, resolvePluginInstallRegistry }: Readonly<{
    approvalsStore: ReturnType<typeof createCliApprovalsArtifactStore> | null;
    managedMachineReferences: NonNullable<ActionExecutorDeps["managedMachineReferences"]>;
    normalizeStringValue: (value: unknown) => string | null;
    pluginInstallApprovalChangeServices: CliPluginAdministrationActionDeps["pluginInstallApprovalChangeServices"];
    /** The name behind the script id in this terminal request; null when it can't be read. */
    readPackageScriptName: (input: unknown, context: ActionExecutorContext) => Promise<string | null>;
    readRecord: (value: unknown) => Record<string, unknown>;
    resolvePluginInstallWorkspaceRoot: CliPluginAdministrationActionDeps["resolvePluginInstallWorkspaceRoot"];
    resolvePluginInstallRegistry: CliPluginAdministrationActionDeps["resolvePluginInstallRegistry"];
  }>,
): CliApprovalActionDeps {
  const artifactApprovalStore = approvalsStore;
  return { artifactApprovalStore,
    ...(artifactApprovalStore ? { recordApprovalRetirementWarning: (warning: Readonly<{ artifactId?: string; code: string }>) => {
      void import('@/ui/logger').then(({ logger }) => {
        logger.warnLocalFile('[Approval retirement]', { ...(warning.artifactId ? { artifactId: warning.artifactId } : {}), code: warning.code });
      }).catch(() => undefined);
    } } : {}),
buildApprovalPreview: async ({ actionId, input, context, defaultPreview, machineReferences, preparedPluginInstallReview }) => {
      if (actionId === 'machines.managed.delete' && isManagedRetainedControlInvocation(actionId, input)) {
        const references = machineReferences ?? await managedMachineReferences({ input: ManagedDeleteInputV1Schema.parse(input),
          context, signal: context.signal });
        return { ...defaultPreview, machineReferences: references };
      }
      if (isMachineTerminalOpenOrRestartActionIdV1(actionId) && readRecord(readRecord(input).launch).kind === 'package_script') {
        const packageScript = await readPackageScriptName(input, context);
        return packageScript ? { ...defaultPreview, packageScript,
          summary: buildApprovalPreviewSummary(getActionSpec(actionId), input, { packageScript }) } : defaultPreview;
      }
      // A foreign requester's Machine-owned spawn names the custodian and class Home already admitted in the
      // signed binding; no requester Account carrier is needed and the daemon decides neither fact.
      const admitted = context.externalActionExecutionAuthorization?.binding;
      if (actionId === 'session.spawn_new' && admitted?.actionId === actionId && admitted.accountId !== admitted.custodianAccountId) {
        const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(input);
        if (parsed.success && parsed.data.executionTarget?.machineId === admitted.machineId) {
          const effectiveAccessClass = readAdmittedRequesterAccessClassV1(admitted);
          return { ...defaultPreview, requesterCredentialDisclosure: {
            ...projectRequesterSessionCredentialDisclosure({ disposition: 'ordinary_requester', accountId: admitted.accountId,
              machineId: admitted.machineId, custodian: { accountId: admitted.custodianAccountId, displayName: admitted.custodianDisplayName ?? '' },
              effectiveAccessClass }),
            effectiveAccessClass,
          } };
        }
      }
      if (actionId === 'session.spawn_new' && params.requesterSessionBootstrap
        && await params.requesterSessionBootstrap.isCurrent()) {
        const bootstrap = params.requesterSessionBootstrap;
        const parsed = SessionSpawnNewMachineActionInputV2Schema.safeParse(input);
        if (parsed.success && parsed.data.executionTarget?.serverId === bootstrap.attribution.serverId
          && parsed.data.executionTarget.machineId === bootstrap.attribution.machineId) {
          return { ...defaultPreview, requesterCredentialDisclosure: projectRequesterSessionCredentialDisclosure({
            disposition: 'ordinary_requester', accountId: bootstrap.attribution.accountId,
            machineId: bootstrap.attribution.machineId,
          }) };
        }
      }
      if (actionId === 'plugins.install') {
        const [{ buildPluginInstallApprovalPreview }, { executePluginDevLoopAction }] = await Promise.all([
          import('@/plugins/devLoop/installApprovalPreview'), import('@/plugins/devLoop/actions'),
        ]);
        if (preparedPluginInstallReview) {
          return await buildPluginInstallApprovalPreview({ input, defaultPreview, daemonEvaluation: preparedPluginInstallReview });
        }
        const installInput = readRecord(input);
        const requestedSource = readRecord(installInput.source);
        const developmentPathInstall = installInput.dev === true && installInput.dryRun !== true
          && installInput.kind !== 'archive' && installInput.kind !== 'npm'
          && requestedSource.kind !== 'marketplace' && requestedSource.kind !== 'installed';
        // Development preparation and its retained daemon review never consult
        // Session-relative trust policy, so avoid a Session metadata round trip.
        const workspaceRoot = developmentPathInstall
          ? undefined
          : await resolvePluginInstallWorkspaceRoot(input, context.signal);
        const marketplaceInstall = pluginInstallUsesAccountRegistry(requestedSource);
        const registryResult = marketplaceInstall ? await resolvePluginInstallRegistry(context) : null;
        if (registryResult && !registryResult.ok) return registryResult;
        const registry = registryResult?.registry ?? null;
        const evaluation = await executePluginDevLoopAction({
          actionId,
          input,
          happyHomeDir: params.happyHomeDir,
          workspaceRoot,
          // Preparing disclosure must not consume a native confirmation or an
          // Artifact decision. Only the admitted effect settles this review.
          context: { ...(context.signal ? { signal: context.signal } : {}),
            ...(context.actionCaller ? { actionCaller: context.actionCaller } : {}) },
        }, {
          ...pluginInstallApprovalChangeServices,
          ...(registry ? { marketplaceIndexService: (await import('@/plugins/store/marketplace/service')).createMarketplaceIndexService({
            happyHomeDir: params.happyHomeDir,
            registryHost: registry,
          }) } : {}),
        });
        const daemonEvaluation = readPluginInstallApprovalPendingReview({
          pluginInstall: { pendingReview: readRecord(evaluation).pendingReview },
        });
        if (!daemonEvaluation && installInput.dryRun !== true) {
          const failure = parseActionExecuteFailure(evaluation);
          if (failure) return failure;
          const result = readRecord(evaluation);
          if (result.ok === true && result.alreadyInstalled === true && result.change === undefined) {
            return { ok: true, result: evaluation } satisfies ActionExecuteResult;
          }
          const change = readRecord(result.change);
          const diagnostic = readRecord(Array.isArray(result.diagnostics) ? result.diagnostics[0] : null);
          const errorCode = normalizeStringValue(result.errorCode) ?? normalizeStringValue(change.code)
            ?? normalizeStringValue(diagnostic.code) ?? 'approval_context_unavailable';
          return { ok: false, errorCode,
            error: normalizeStringValue(result.error) ?? normalizeStringValue(diagnostic.message) ?? errorCode };
        }
        return await buildPluginInstallApprovalPreview({
          input,
          defaultPreview,
          workspaceRoot,
          ...(daemonEvaluation ? { daemonEvaluation } : {}),
        });
      }
      return defaultPreview;
    }
  };
}
