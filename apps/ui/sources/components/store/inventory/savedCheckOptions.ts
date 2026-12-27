import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isHealthCheckEventSourceV1, isHealthCheckSourceMovedToHomeV1, isHomeMonitorEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { readSavedCheckPresenceV1, type SavedCheckPresenceV1 } from '@happier-dev/protocol/deployments/savedCheckPresenceV1';
import { workflowTriggerDisplayNameV1 } from '@happier-dev/protocol/workflows/workflowStepLabel';
import {
  SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1,
  type SavedHealthCheckOptionV1,
  type SavedHealthChecksListInputV1,
  type SavedHealthChecksListResultV1,
} from '@happier-dev/protocol/inputs/savedHealthCheckOptions';

import {
  projectHomeServiceCheckDefinition,
  readServiceCheckDefinitions,
  serviceCheckTitle,
  type ServiceCheckDefinitionFacts,
} from '@/components/projects/deployments/serviceCheckPresentation';
import { createAutomationDefinitionFromDetail } from '@/sync/domains/automations/automationDefinitionProjection';
import {
  isPluginEventAutomationTrigger,
  type AutomationDefinition,
} from '@/sync/domains/automations/automationTypes';
import {
  createPluginEventAutomationPrivateDetailReader,
  readHealthCheckMonitorPlacementEditSeed,
} from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { listAutomationDefinitionDetails } from '@/sync/api/automations/apiAutomations';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

import { configuredCheckDefinitionKey, openConfiguredCheckContentAccess, readConfiguredCheckPrivateDetails } from './useConfiguredCheckDefinitions';

/** Query saved Checks directly through the server filter without retaining global private-detail demand. */
export async function readSavedCheckPresence(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal): Promise<SavedCheckPresenceV1> {
  const active = captureActiveServerAccountScopeLifetime();
  if (!active || !lifetime.isCurrent() || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return 'unavailable';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const retirement = lifetime.onRetire(cancel);
  signal?.addEventListener('abort', cancel);
  let reader: Promise<ReturnType<typeof createPluginEventAutomationPrivateDetailReader>> | undefined;
  let account: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext')['captureLazyActionAccountContext']>> | undefined;
  try {
    signal?.throwIfAborted();
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    account = await captureLazyActionAccountContext(lifetime.scope.serverId, controller.signal, undefined, lifetime.scope);
    const capturedAccount = account;
    let sawUnavailableRow = false;
    async function* definitions() {
      let cursor: string | null = null;
      do {
        controller.signal.throwIfAborted();
        const page = await listAutomationDefinitionDetails(
          capturedAccount.credentials,
          {
            healthCheckSources: { includeHomeMonitors: true },
            ...(cursor ? { cursor } : { limit: 1 }),
          },
          capturedAccount,
        );
        if (page.unavailableAutomations?.length) sawUnavailableRow = true;
        yield* page.automations;
        cursor = page.nextCursor;
      } while (cursor);
    }
    const result = await readSavedCheckPresenceV1(definitions(), async (definition, trigger) => {
      const access = await (reader ??= openConfiguredCheckContentAccess(lifetime, controller.signal, capturedAccount).then(createPluginEventAutomationPrivateDetailReader));
      const detail = await access.read(createAutomationDefinitionFromDetail(definition), trigger.id);
      if (!detail) throw new Error('Saved Check definition unavailable');
      return detail.storedDefinition;
    }, controller.signal);
    const resolved = result === 'absent' && sawUnavailableRow ? 'unavailable' : result;
    return lifetime.isCurrent() && !controller.signal.aborted ? resolved : 'unavailable';
  } catch {
    return 'unavailable';
  } finally {
    retirement.dispose();
    signal?.removeEventListener('abort', cancel);
    await reader?.then(access => access.dispose(), () => undefined);
    account?.dispose();
  }
}

type SavedServiceCheck = Readonly<{
  automationId: string;
  triggerId: string;
  checkId?: string;
  sourceInstanceId?: string;
  automationName: string;
  savedName?: string;
  definition: ServiceCheckDefinitionFacts | null;
  /** The Machine that runs it; null while the Home runs it or none is named. */
  watcherMachineId: string | null;
}>;

function readSavedServiceChecks(
  automations: readonly AutomationDefinition[],
  privateDetails: Awaited<ReturnType<typeof readConfiguredCheckPrivateDetails>>,
): readonly SavedServiceCheck[] {
  return automations.flatMap(native =>
    native.triggers.flatMap((trigger): SavedServiceCheck[] => {
      if (!isPluginEventAutomationTrigger(trigger) || !isHealthCheckEventSourceV1(trigger)
        || isHealthCheckSourceMovedToHomeV1(trigger, native.triggers)) return [];
      const home = isHomeMonitorEventSourceV1(trigger);
      const placement = home ? readHealthCheckMonitorPlacementEditSeed(native, trigger.id, { mode: 'plain' }) : null;
      const detail = privateDetails[configuredCheckDefinitionKey(native.id, trigger.id)];
      const definitions = placement?.placement === 'home' ? [projectHomeServiceCheckDefinition(placement)]
        : detail ? readServiceCheckDefinitions(detail.storedDefinition) : null;
      const multiple = (definitions?.length ?? 0) > 1;
      return (definitions ?? [null]).map(definition => ({
        automationId: native.id,
        triggerId: trigger.id,
        ...(multiple && definition ? { checkId: definition.checkId } : {}),
        ...(detail ? { sourceInstanceId: detail.storedDefinition.sourceInstanceId } : {}),
        automationName: native.name,
        savedName: workflowTriggerDisplayNameV1(native),
        definition,
        watcherMachineId: 'watcher' in trigger.observation ? trigger.observation.watcher?.machineId ?? null : null,
      }));
    }),
  );
}

/** A Check whose private definition cannot be opened keeps its saved name. One its reader's Machine can't open names the Machine it runs on. */
function presentSavedServiceCheckOptions(
  checks: readonly SavedServiceCheck[],
  collectorMachineId?: string,
): readonly SavedHealthCheckOptionV1[] {
  return checks.map(({ automationName, savedName, definition, watcherMachineId, ...identity }) => {
    const { title } = serviceCheckTitle(definition, undefined, automationName);
    const description = definition?.targetLabel && title !== definition.targetLabel
      ? definition.targetLabel : title !== savedName ? savedName : null;
    if (collectorMachineId !== undefined && watcherMachineId !== null && watcherMachineId !== collectorMachineId) {
      const machine = getMachineDisplayName(storage.getState().machines[watcherMachineId] ?? { id: watcherMachineId, absence: 'unlisted' });
      return { ...identity, label: title, description: `${t('projects.deployments.runsOn')}: ${machine}`, disabled: true };
    }
    return { ...identity, label: title, ...(description ? { description } : {}) };
  }).sort((left, right) => left.label.localeCompare(right.label));
}

/**
 * Every page of the active Account's saved Checks, read the way the Checks list reads them (the private Automation page
 * under definition demand, then the Account's material), held only for this read.
 */
export async function listSavedServiceCheckOptions(
  args: SavedHealthChecksListInputV1,
  signal: AbortSignal | undefined,
): Promise<SavedHealthChecksListResultV1 | ActionExecuteFailure> {
  const lifetime = captureActiveServerAccountScopeLifetime();
  if (
    !lifetime ||
    !areServerProfileIdentifiersEquivalent(
      lifetime.scope.serverId,
      args.serverId,
    )
  ) {
    return {
      ok: false,
      errorCode: 'server_scope_mismatch',
      error: 'server_scope_mismatch',
    };
  }
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort', abort);
  const retirement = lifetime.onRetire(abort);
  let account: Awaited<ReturnType<typeof import('@/sync/ops/actions/actionAccountContext')['captureLazyActionAccountContext']>> | undefined;
  try {
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    account = await captureLazyActionAccountContext(lifetime.scope.serverId, controller.signal, undefined, lifetime.scope);
    const capturedAccount = account;
    const definitions = [];
    let cursor: string | null = null;
    do {
      controller.signal.throwIfAborted();
      const page = await listAutomationDefinitionDetails(
        capturedAccount.credentials,
        {
          healthCheckSources: { includeHomeMonitors: true },
          ...(cursor ? { cursor } : {}),
        },
        capturedAccount,
      );
      definitions.push(...page.automations);
      cursor = page.nextCursor;
    } while (cursor);
    controller.signal.throwIfAborted();
    if (!lifetime.isCurrent())
      return {
        ok: false,
        errorCode: 'server_scope_mismatch',
        error: 'server_scope_mismatch',
      };
    const automations = definitions.map(createAutomationDefinitionFromDetail);
    const privateDetails = await readConfiguredCheckPrivateDetails(automations, () =>
      openConfiguredCheckContentAccess(lifetime, controller.signal, capturedAccount));
    controller.signal.throwIfAborted();
    const savedChecks = readSavedServiceChecks(automations, privateDetails);
    const checks = args.scope === SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1
      ? savedChecks.filter(({ definition }) => definition?.keyFlow
        && (args.environmentId === undefined || definition.keyFlow.environmentId === args.environmentId))
      : savedChecks;
    return { items: presentSavedServiceCheckOptions(checks, args.collectorMachineId) };
  } finally {
    retirement.dispose();
    signal?.removeEventListener('abort', abort);
    account?.dispose();
  }
}
