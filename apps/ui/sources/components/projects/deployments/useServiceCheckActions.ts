import * as React from 'react';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { isHomeMonitorEventSourceV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';

import type { ManagedConfiguredCheckRow } from '@/components/store/inventory/managedOperationalInventory';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import type {
  HealthCheckMonitorPlacementEditSeed,
  PluginEventAutomationEditSeed,
} from '@/sync/domains/automations/pluginEventAutomationEditSeed';
import { refreshAccountPlan } from '@/sync/domains/plans/accountPlanResource';
import { isPluginEventAutomationTrigger } from '@/sync/domains/automations/automationTypes';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { removeWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';
import { writeHomeMonitorPlacement } from '@/sync/ops/plans/alwaysOnLookAfter';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { publishHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { readSavedCheckAgain } from './ServiceCheckPlacement';
import { readServiceCheckSettings, serviceCheckEnabled, serviceCheckShownDefinition, serviceCheckTitle } from './serviceCheckPresentation';
import { removeCheckFromSharedHealthSource } from './useDeploymentSavedChecks';

const k = 'projects.deployments.services' as const;
const h = 'projects.deployments.monitoring.homeCheck' as const;

export type ServiceCheckSeeds = Readonly<{
  seed: PluginEventAutomationEditSeed | null;
  placementSeed: HealthCheckMonitorPlacementEditSeed | null;
}>;

/** The check the Home runs by itself, when this is one. */
export function homeCheckOf(row: ManagedConfiguredCheckRow | null) {
  return row?.definitionFacts.kind === 'available' ? row.definitionFacts.home ?? null : null;
}

/** The Machine that can take one check out of a source holding several; null when only the whole source can go. */
export function sharedCheckWatcherMachineId(row: ManagedConfiguredCheckRow): string | null {
  const trigger = row.native.observationOnly ? row.native.triggers.find(candidate => candidate.id === row.triggerId) : undefined;
  return isPluginEventAutomationTrigger(trigger) && trigger.observation?.kind === 'checkpointedPull'
    ? trigger.observation.watcher?.machineId ?? null : null;
}

/**
 * Pause and delete a saved check, the same from its page, the pane beside the list and its row's menu. The page hands
 * over the saved settings it already read; a row reads them when Delete is pressed.
 */
export function useServiceCheckActions(row: ManagedConfiguredCheckRow | null, options: Readonly<{
  checkId?: string | null;
  seeds?: ServiceCheckSeeds;
  accountLifetime?: ServerAccountScopeLifetime | null;
  /** The check's settings are being saved: neither runs until that is done. */
  blocked?: boolean;
  onDeleted?: () => void;
}> = {}) {
  const [pendingPaused, setPendingPaused] = React.useState<boolean | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const busy = pendingPaused !== null || deleting || options.blocked === true;
  const captureLifetime = () => options.accountLifetime === undefined ? captureActiveServerAccountScopeLifetime() : options.accountLifetime;
  const setPaused = async (paused: boolean) => {
    const lifetime = captureLifetime();
    if (busy || !row || !lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setPendingPaused(paused);
    try {
      const { automationId, triggerId } = row;
      const trigger = row.native.triggers.find(candidate => candidate.id === triggerId);
      const revision = row.native.templateVersion;
      if (isPluginEventAutomationTrigger(trigger) && isHomeMonitorEventSourceV1(trigger)) {
        // Turned off as a whole: turning it on through this trigger leaves its other triggers off.
        const resumeWhole = (savedRevision: number) =>
          writeAccountTriggerEnabled({ automationId, revision: savedRevision }, AutomationTriggerIdSchema.parse(trigger.id), true, lifetime);
        if (!paused && !row.native.enabled && trigger.enabled) {
          await resumeWhole(revision);
          return;
        }
        const target = { automationId, triggerId: AutomationTriggerIdSchema.parse(trigger.id), expectedRevision: trigger.revision };
        const home = homeCheckOf(row);
        const seed = !paused && !home ? (await sync.getHealthCheckEditAndPlacementSeed(automationId, triggerId, undefined, { accountLifetime: lifetime }))?.placementSeed : null;
        const definition = home?.definition ?? (seed?.placement === 'home' ? seed.definition : undefined);
        if (!lifetime.isCurrent()) return;
        if (!paused && !definition) {
          void Modal.alert(t('workflows.triggers.section.saveFailed'), t(`${k}.checkEditSourceUnreachable`));
          return;
        }
        const result = await writeHomeMonitorPlacement(lifetime.scope,
          paused || !definition ? { ...target, placement: 'disabled' } : { ...target, placement: 'server', definition });
        if (result.kind !== 'succeeded') {
          throw new WorkflowActionError({ rawCode: result.failure.code, message: result.failure.code ?? result.failure.kind,
            rawDetails: result.failure.details });
        }
        if (lifetime.isCurrent()) {
          await readSavedCheckAgain(lifetime, automationId);
          void refreshAccountPlan({ serverId: lifetime.scope.serverId });
          // Saving the placement advanced the set by one and dropped its arming, so the whole is turned on after it.
          if (!paused && !row.native.enabled && lifetime.isCurrent()) await resumeWhole(revision + 1);
        }
      } else {
        await writeAccountTriggerEnabled({ automationId, revision }, AutomationTriggerIdSchema.parse(triggerId), !paused, lifetime);
      }
    } catch (error) {
      if (lifetime.isCurrent() && !isTeamActionApprovalPendingError(error)) {
        void Modal.alert(t('workflows.triggers.section.saveFailed'), resolveWorkflowProblemPresentation(error).message);
      }
    } finally {
      setPendingPaused(null);
    }
  };
  const remove = async () => {
    const lifetime = captureLifetime();
    if (busy || !row || !lifetime?.isCurrent() || !areServerAccountScopesEqual(lifetime.scope, row.scope)) return;
    setDeleting(true);
    try {
      const home = homeCheckOf(row);
      const checkId = options.checkId ?? null;
      const read = options.seeds ? null : await sync.getHealthCheckEditAndPlacementSeed(row.automationId, row.triggerId, undefined, { accountLifetime: lifetime });
      const seed = options.seeds ? options.seeds.seed : read?.editSeed ?? null;
      const placementSeed = options.seeds ? options.seeds.placementSeed : read?.placementSeed ?? null;
      if (!lifetime.isCurrent()) return;
      const settings = readServiceCheckSettings(seed, checkId);
      const shown = serviceCheckShownDefinition(row.definitionFacts, checkId);
      const definition = shown.kind === 'available' ? shown.definition : null;
      const saved = home ? { triggerId: home.triggerId, name: definition?.targetLabel ?? row.native.name }
        : seed && settings ? { triggerId: seed.triggerId, name: settings.address ?? serviceCheckTitle(definition,
          row.definitionFacts.kind === 'available' ? row.definitionFacts.environmentNames : undefined, settings.label).title } : null;
      if (!saved) {
        void Modal.alert(t(`${k}.deleteCheck`), t(`${k}.checkEditSourceUnreachable`));
        return;
      }
      const confirmDelete = (body: string) => Modal.confirm(t(`${k}.deleteCheck`), body, { confirmText: t('common.delete'), destructive: true });
      if (home || settings?.sourceCheckCount === 1) {
        // The computer's source that waited for this check goes with it, unless it holds more.
        const source = placementSeed?.placement === 'home' ? placementSeed.machineSource : undefined;
        const waiting = source?.cameFrom && !source.enabled && source.config.checks.length <= 1 && !source.config.alerts ? source.triggerId : null;
        // An observation-only Automation with no other trigger can be withdrawn as a whole.
        const withdrawAutomation = row.native.observationOnly
          && row.native.triggers.every(trigger => trigger.id === saved.triggerId || trigger.id === waiting);
        const confirmed = await confirmDelete(
          !withdrawAutomation && row.native.workflowDefinitionId ? `${saved.name}\n\n${t(`${h}.deleteKeepsWorkflow`)}` : saved.name);
        if (!confirmed || !lifetime.isCurrent()) return;
        if (withdrawAutomation) {
          await removeWorkflowTrigger({ automationId: row.automationId }, { accountLifetime: lifetime, confirmed: true });
        } else {
          for (const triggerId of waiting === null ? [saved.triggerId] : [waiting, saved.triggerId]) {
            await removeWorkflowTrigger({ automationId: row.automationId, triggerId }, { accountLifetime: lifetime });
          }
        }
      } else {
        const machineId = sharedCheckWatcherMachineId(row);
        if (!machineId || !settings || !await confirmDelete(saved.name) || !lifetime.isCurrent()) return;
        const outcome = await removeCheckFromSharedHealthSource(lifetime, {
          automationId: row.automationId, triggerId: saved.triggerId, checkId: settings.run.check.checkId, machineId,
        });
        if (outcome.status !== 'removed') return;
      }
      if (!lifetime.isCurrent()) return;
      publishHomeAccountChange(lifetime.scope.serverId, [row.automationId], { changeKinds: ['automation'] });
      options.onDeleted?.();
    } catch (error) {
      if (lifetime.isCurrent() && !(error instanceof WorkflowActionError && (error.rawCode === 'approval_canceled' || error.approval))) {
        void Modal.alert(t(`${k}.deleteCheck`), resolveWorkflowProblemPresentation(error).message);
      }
    } finally {
      setDeleting(false);
    }
  };
  const enabled = pendingPaused === null ? row !== null && serviceCheckEnabled(row) : !pendingPaused;
  const pauseLabel = row?.sourceHasSiblingChecks
    ? t(enabled ? `${h}.pauseSource` : `${h}.resumeSource`)
    : t(enabled ? `${h}.pause` : `${h}.resume`);
  const pausedLabel = row?.sourceHasSiblingChecks ? t(`${h}.sourcePaused`) : t(`${k}.paused`);
  return { busy, enabled, pauseLabel, pausedLabel, setPaused, remove };
}
