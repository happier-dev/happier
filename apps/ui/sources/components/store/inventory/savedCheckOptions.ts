import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { isHealthCheckEventSourceV1, isHomeMonitorEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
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
import { retainAutomationDefinitionDetailsDemand } from '@/sync/domains/automations/automationReadDemand';
import { storage } from '@/sync/domains/state/storage';

import { configuredCheckDefinitionKey, openConfiguredCheckContentAccess, readConfiguredCheckPrivateDetails } from './useConfiguredCheckDefinitions';

/** Use the current private Automation traversal, which can retain older rows until the terminal page. */
export async function readSavedCheckPresence(lifetime: ServerAccountScopeLifetime, signal?: AbortSignal): Promise<SavedCheckPresenceV1> {
  const active = captureActiveServerAccountScopeLifetime();
  if (!active || !lifetime.isCurrent() || !areServerAccountScopesEqual(active.scope, lifetime.scope)) return 'unavailable';
  const controller = new AbortController();
  const cancel = () => controller.abort();
  const retirement = lifetime.onRetire(cancel);
  const release = retainAutomationDefinitionDetailsDemand(active);
  signal?.addEventListener('abort', cancel);
  let reader: Promise<ReturnType<typeof createPluginEventAutomationPrivateDetailReader>> | undefined;
  try {
    signal?.throwIfAborted();
    const { sync } = await import('@/sync/sync');
    await sync.ensureAutomationsRead({ signal: controller.signal, settleOnFirstAttempt: true });
    async function* definitions() {
      const visited = new Set<string>();
      for (;;) {
        controller.signal.throwIfAborted();
        const state = storage.getState();
        if (state.automationDefinitionRead?.result.kind !== 'available') throw new Error('Automation definitions unavailable');
        for (const definition of Object.values(state.automationDefinitionTraversal?.automations ?? state.automations)) {
          if (definition.detail.kind !== 'available') throw new Error('Private Automation definition unavailable');
          if (visited.has(definition.id)) continue;
          visited.add(definition.id);
          yield definition.detail.value;
        }
        const cursor = state.automationDefinitionNextCursor;
        if (!cursor) return;
        const page = await sync.loadMoreAutomations(cursor);
        if (page.nextCursor === null && storage.getState().automationDefinitionNextCursor === cursor) {
          throw new Error('Automation definition continuation unavailable');
        }
      }
    }
    const result = await readSavedCheckPresenceV1(definitions(), async (definition, trigger) => {
      const access = await (reader ??= openConfiguredCheckContentAccess(lifetime, controller.signal).then(createPluginEventAutomationPrivateDetailReader));
      const detail = await access.read(createAutomationDefinitionFromDetail(definition), trigger.id);
      if (!detail) throw new Error('Saved Check definition unavailable');
      return detail.storedDefinition;
    }, controller.signal);
    return lifetime.isCurrent() && !controller.signal.aborted ? result : 'unavailable';
  } catch {
    return 'unavailable';
  } finally {
    release();
    retirement.dispose();
    signal?.removeEventListener('abort', cancel);
    await reader?.then(access => access.dispose(), () => undefined);
  }
}

type SavedServiceCheck = Readonly<{
  automationId: string;
  triggerId: string;
  sourceInstanceId?: string;
  automationName: string;
  savedName?: string;
  definition: ServiceCheckDefinitionFacts | null;
}>;

function readSavedServiceChecks(
  automations: readonly AutomationDefinition[],
  privateDetails: Awaited<ReturnType<typeof readConfiguredCheckPrivateDetails>>,
): readonly SavedServiceCheck[] {
  return automations.flatMap(native =>
    native.triggers.flatMap((trigger): SavedServiceCheck[] => {
      if (!isPluginEventAutomationTrigger(trigger) || !isHealthCheckEventSourceV1(trigger)) return [];
      const home = isHomeMonitorEventSourceV1(trigger);
      const placement = home ? readHealthCheckMonitorPlacementEditSeed(native, trigger.id, { mode: 'plain' }) : null;
      const detail = privateDetails[configuredCheckDefinitionKey(native.id, trigger.id)];
      const definitions = placement?.placement === 'home' ? [projectHomeServiceCheckDefinition(placement)]
        : detail ? readServiceCheckDefinitions(detail.storedDefinition) : null;
      if (definitions?.length === 0) return [];
      return [{
        automationId: native.id,
        triggerId: trigger.id,
        ...(detail ? { sourceInstanceId: detail.storedDefinition.sourceInstanceId } : {}),
        automationName: native.name,
        savedName: workflowTriggerDisplayNameV1(native),
        definition: definitions?.[0] ?? null,
      }];
    }),
  );
}

/** A Check whose private definition cannot be opened keeps its saved name. */
function presentSavedServiceCheckOptions(
  checks: readonly SavedServiceCheck[],
): readonly SavedHealthCheckOptionV1[] {
  return checks.map(({ automationName, savedName, definition, ...identity }) => {
    const { title } = serviceCheckTitle(definition, undefined, automationName);
    const description = definition?.targetLabel && title !== definition.targetLabel
      ? definition.targetLabel : title !== savedName ? savedName : null;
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
  try {
    const { sync } = await import('@/sync/sync');
    const definitions = await sync.ensureCompleteFocusedAutomationDetails(lifetime, { signal: controller.signal });
    controller.signal.throwIfAborted();
    if (!lifetime.isCurrent() || definitions === null)
      return {
        ok: false,
        errorCode: 'server_scope_mismatch',
        error: 'server_scope_mismatch',
      };
    const automations = definitions.map(createAutomationDefinitionFromDetail);
    const privateDetails = await readConfiguredCheckPrivateDetails(automations, () =>
      openConfiguredCheckContentAccess(lifetime, controller.signal));
    controller.signal.throwIfAborted();
    const savedChecks = readSavedServiceChecks(automations, privateDetails);
    const checks = args.scope === SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1
      ? savedChecks.filter(({ definition }) => definition?.keyFlow)
      : savedChecks;
    return { items: presentSavedServiceCheckOptions(checks) };
  } finally {
    retirement.dispose();
    signal?.removeEventListener('abort', abort);
  }
}
