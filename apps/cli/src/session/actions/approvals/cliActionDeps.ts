import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { CliActionDepsParams } from '../cliActionDeps/types';
import type { logger } from '@/ui/logger';
import { ManagedDeleteInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ActionExecutorDeps } from '@happier-dev/protocol';
import { createExecutionRunHostActionApprovalDecision } from '@happier-dev/protocol/actions/executionRunHostActionApprovalDecision';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readAdmittedRequesterAccessClassV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectRequesterSessionCredentialDisclosure } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createCliApprovalsArtifactStore } from '@/session/actions/approvals/artifactStore';
import type { buildPluginInstallApprovalPreview } from '@/plugins/devLoop/installApprovalPreview';
import { readPluginInstallApprovalPendingReview } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import type { executePluginDevLoopAction } from '@/plugins/devLoop/actions';
import type { createMarketplaceIndexService } from '@/plugins/store/marketplace/service';
import { pluginInstallUsesAccountRegistry, type CliPluginAdministrationActionDeps } from '../cliActionDeps/pluginAdministration';

export type CliApprovalActionDeps = Pick<ActionExecutorDeps, 'buildApprovalPreview' | 'recordApprovalRetirementWarning' | 'executionRunHostActionApprovalReplay'> & Readonly<{
  artifactApprovalStore: ReturnType<typeof createCliApprovalsArtifactStore> | null;
}>;
export function createCliApprovalActionDeps(
  params: Pick<CliActionDepsParams, 'happyHomeDir'> & Readonly<{
    requesterSessionBootstrap?: Pick<NonNullable<CliActionDepsParams['requesterSessionBootstrap']>, 'attribution' | 'isCurrent'>;
  }>,
  { approvalsStore, managedMachineReferences, normalizeStringValue, pluginInstallApprovalChangeServices, readRecord, resolvePluginInstallWorkspaceRoot, resolvePluginInstallRegistry }: Readonly<{
    approvalsStore: ReturnType<typeof createCliApprovalsArtifactStore> | null;
    managedMachineReferences: NonNullable<ActionExecutorDeps["managedMachineReferences"]>;
    normalizeStringValue: (value: unknown) => string | null;
    pluginInstallApprovalChangeServices: CliPluginAdministrationActionDeps["pluginInstallApprovalChangeServices"];
    readRecord: (value: unknown) => Record<string, unknown>;
    resolvePluginInstallWorkspaceRoot: CliPluginAdministrationActionDeps["resolvePluginInstallWorkspaceRoot"];
    resolvePluginInstallRegistry: CliPluginAdministrationActionDeps["resolvePluginInstallRegistry"];
  }>,
): CliApprovalActionDeps {
  const artifactApprovalStore = approvalsStore;
  return { artifactApprovalStore,
    ...(approvalsStore ? { executionRunHostActionApprovalReplay: createExecutionRunHostActionApprovalDecision({
      read: artifactId => approvalsStore.executionRunHostActionApprovalsGet({ artifactId }),
      update: args => approvalsStore.executionRunHostActionApprovalsUpdate(args),
    }) } : {}),
    ...(artifactApprovalStore ? { recordApprovalRetirementWarning: (warning: Readonly<{ artifactId?: string; code: string }>) => {
      void import('@/ui/logger').then(({ logger }) => {
        logger.warnLocalFile('[Approval retirement]', { ...(warning.artifactId ? { artifactId: warning.artifactId } : {}), code: warning.code });
      }).catch(() => undefined);
    } } : {}),
buildApprovalPreview: async ({ actionId, input, context, defaultPreview, machineReferences }) => {
      if (actionId === 'machines.managed.delete') {
        const references = machineReferences ?? await managedMachineReferences({ input: ManagedDeleteInputV1Schema.parse(input),
          context, signal: context.signal });
        return { ...defaultPreview, machineReferences: references };
      }
      // A foreign requester's Machine-owned spawn names the custodian and class Home already admitted in the
      // signed binding; no requester Account carrier is needed and the daemon decides neither fact.
      const admitted = context.externalActionExecutionAuthorization?.binding;
      if (actionId === 'session.spawn_new' && admitted?.actionId === actionId && admitted.accountId !== admitted.custodianAccountId) {
        const parsed = SessionSpawnNewActionInputV2Schema.safeParse(input);
        if (parsed.success && parsed.data.executionTarget?.machineId === admitted.machineId) {
          return { ...defaultPreview, requesterCredentialDisclosure: {
            ...projectRequesterSessionCredentialDisclosure({ disposition: 'ordinary_requester', accountId: admitted.accountId,
              machineId: admitted.machineId, custodian: { accountId: admitted.custodianAccountId, displayName: admitted.custodianDisplayName ?? '' } }),
            effectiveAccessClass: readAdmittedRequesterAccessClassV1(admitted),
          } };
        }
      }
      if (actionId === 'session.spawn_new' && params.requesterSessionBootstrap
        && await params.requesterSessionBootstrap.isCurrent()) {
        const bootstrap = params.requesterSessionBootstrap;
        const parsed = SessionSpawnNewActionInputV2Schema.safeParse(input);
        if (parsed.success && parsed.data.executionTarget?.serverId === bootstrap.attribution.serverId
          && parsed.data.executionTarget.machineId === bootstrap.attribution.machineId) {
          return { ...defaultPreview, requesterCredentialDisclosure: projectRequesterSessionCredentialDisclosure({
            disposition: 'ordinary_requester', accountId: bootstrap.attribution.accountId,
            machineId: bootstrap.attribution.machineId,
          }) };
        }
      }
      if (actionId === 'plugins.install') {
        const installInput = readRecord(input);
        const requestedSource = readRecord(installInput.source);
        const developmentPathInstall = installInput.dev === true && installInput.dryRun !== true
          && installInput.kind !== 'archive' && installInput.kind !== 'npm'
          && requestedSource.kind !== 'marketplace' && requestedSource.kind !== 'installed';
        const marketplaceInstall = pluginInstallUsesAccountRegistry(requestedSource);
        // Overlap independent module imports with workspace-root and registry resolution.
        // Settle all promises before rejecting in deterministic sequential order.
        const [
          previewModSettled,
          actionsModSettled,
          workspaceRootSettled,
          registrySettled,
          marketplaceServiceModSettled,
        ] = await Promise.allSettled([
          import('@/plugins/devLoop/installApprovalPreview'),
          import('@/plugins/devLoop/actions'),
          // Development preparation and its retained daemon review never consult
          // Session-relative trust policy, so avoid a Session metadata round trip.
          developmentPathInstall
            ? Promise.resolve(undefined)
            : resolvePluginInstallWorkspaceRoot(input, context.signal),
          marketplaceInstall
            ? resolvePluginInstallRegistry(context)
            : Promise.resolve(null),
          marketplaceInstall
            ? import('@/plugins/store/marketplace/service')
            : Promise.resolve(null),
        ]);
        if (previewModSettled.status === 'rejected') throw previewModSettled.reason;
        if (actionsModSettled.status === 'rejected') throw actionsModSettled.reason;
        if (workspaceRootSettled.status === 'rejected') throw workspaceRootSettled.reason;
        if (registrySettled.status === 'rejected') throw registrySettled.reason;
        const { buildPluginInstallApprovalPreview } = previewModSettled.value;
        const { executePluginDevLoopAction } = actionsModSettled.value;
        const workspaceRoot = workspaceRootSettled.value;
        const registryResult = registrySettled.value;
        if (registryResult && !registryResult.ok) return registryResult;
        const registry = registryResult?.registry ?? null;
        if (registry && marketplaceServiceModSettled.status === 'rejected') {
          throw marketplaceServiceModSettled.reason;
        }
        const marketplaceIndexService = registry
          ? marketplaceServiceModSettled.status === 'fulfilled' && marketplaceServiceModSettled.value
            ? marketplaceServiceModSettled.value.createMarketplaceIndexService({
                happyHomeDir: params.happyHomeDir,
                registryHost: registry,
              })
            : (await import('@/plugins/store/marketplace/service')).createMarketplaceIndexService({
                happyHomeDir: params.happyHomeDir,
                registryHost: registry,
              })
          : undefined;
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
          ...(marketplaceIndexService ? { marketplaceIndexService } : {}),
        });
        const daemonEvaluation = readPluginInstallApprovalPendingReview({
          pluginInstall: { pendingReview: readRecord(evaluation).pendingReview },
        });
        if (!daemonEvaluation && installInput.dryRun !== true) {
          const failure = parseActionExecuteFailure(evaluation);
          if (failure) return failure;
          const result = readRecord(evaluation);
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
