import { evaluateAutomationEventFilterV1 } from '../../automations/automationEventV1.js';
import type { AutomationActionOccurrenceEvidenceV1 } from '../../automations/automationActionOccurrenceV1.js';
import type { AutomationDefinitionDetail } from '../../automations/automationApiV3.js';
import type { AutomationActionTrigger } from '../../automations/automationActionTriggerV1.js';
import { readActionErrorCodeV1 } from '../actionErrorClassV1.js';
import type { ActionAutomationNoticeV1 } from '../actionExecutionResult.js';
import type { ActionAutomationPrepareMatchingV1, ActionAutomationSelectedTriggerV1 } from './actionAutomationAdmission.js';
import type { WorkflowTriggerActionsDependencies } from './workflowTriggerActions.js';
import type { ActionExecutorContext } from './types.js';

export function matchesOpenedActionAutomationTriggerV1(trigger: AutomationActionTrigger, evidence: AutomationActionOccurrenceEvidenceV1): boolean {
  return trigger.phase === evidence.phase && trigger.actionIds.includes(evidence.actionId)
    && evaluateAutomationEventFilterV1(trigger.filter ?? null, evidence);
}

/** Selected sources open once per invocation through their Account or shared Workflow owner. */
export function createActionAutomationPrivateMatchingV1(options: Readonly<{
  accountId: string;
  readDefinition(automationId: string, context: ActionExecutorContext): Promise<AutomationDefinitionDetail | null>;
  openTrigger: NonNullable<WorkflowTriggerActionsDependencies['openActionTrigger']>;
  readOwnDefinition?: NonNullable<WorkflowTriggerActionsDependencies['openOwnActionTrigger']>;
  /** Set on a computer that can't open this Account's rules: the only place its own ones are read from. */
  readCarriedDefinition?: (reference: ActionAutomationSelectedTriggerV1) => AutomationActionTrigger;
  readSharedDefinition?: NonNullable<WorkflowTriggerActionsDependencies['openSharedActionTrigger']>;
}>): ActionAutomationPrepareMatchingV1 {
  return async (selection, context) => {
    type Source = Readonly<{ row: AutomationDefinitionDetail }> | Readonly<{ reason: string }>;
    type Opened = Readonly<{ trigger: AutomationActionTrigger }> | Readonly<{ reason: string }>;
    const key = (row: ActionAutomationSelectedTriggerV1) => JSON.stringify([row.automationId, row.triggerId, row.triggerRevision]);
    const references = [...new Map([...selection.before, ...selection.after].map(row => [key(row), row])).values()];
    const openIndexedOwn = (row: ActionAutomationSelectedTriggerV1) =>
      row.ownerAccountId === options.accountId && row.ownDefinitionEnvelope !== undefined && options.readOwnDefinition;
    const sources = new Map(await Promise.all([...new Set(references
      .filter(row => row.ownerAccountId === options.accountId && !options.readCarriedDefinition && !openIndexedOwn(row)).map(row => row.automationId))]
      .map(async (automationId): Promise<readonly [string, Source]> => {
        try {
          const row = await options.readDefinition(automationId, context);
          return [automationId, row ? { row } : { reason: 'automationNotFound' }];
        } catch (error) {
          return [automationId, { reason: readActionErrorCodeV1(error) ?? 'action_failed' }];
        }
      })));
    const definitions = new Map(await Promise.all(references.map(async (reference): Promise<readonly [string, Opened]> => {
      if (reference.ownerAccountId !== options.accountId) {
        if (!options.readSharedDefinition) return [key(reference), { reason: 'content_unavailable' }];
        try { return [key(reference), { trigger: await options.readSharedDefinition(reference, context) }]; }
        catch (error) { return [key(reference), { reason: readActionErrorCodeV1(error) ?? 'action_failed' }]; }
      }
      const openOwn = options.readCarriedDefinition ?? openIndexedOwn(reference);
      if (openOwn) {
        try { return [key(reference), { trigger: await openOwn(reference) }]; }
        catch (error) { return [key(reference), { reason: readActionErrorCodeV1(error) ?? 'action_failed' }]; }
      }
      const source = sources.get(reference.automationId)!;
      if ('reason' in source) return [key(reference), source];
      const retained = source.row.triggers.find(trigger => trigger.id === reference.triggerId);
      if (!retained) return [key(reference), { reason: 'triggerNotFound' }];
      if (!source.row.enabled || !retained.enabled || retained.revision !== reference.triggerRevision
        || retained.kind !== 'action' || 'consentFor' in retained) return [key(reference), { reason: 'content_unavailable' }];
      try { return [key(reference), { trigger: await options.openTrigger(source.row, retained) }]; }
      catch (error) { return [key(reference), { reason: readActionErrorCodeV1(error) ?? 'action_failed' }]; }
    })));
    return async (evidence, selected) => {
      const matched: ActionAutomationSelectedTriggerV1[] = [];
      const notices: ActionAutomationNoticeV1[] = [];
      for (const row of selected) {
        const skip = (reason: string) => notices.push({ code: 'action_automation_skipped', reason,
          automationId: row.automationId, triggerId: row.triggerId, workflowId: row.workflowId });
        const value = definitions.get(key(row));
        const trigger = value && 'trigger' in value ? value.trigger : undefined;
        if (!trigger) {
          skip(value && 'reason' in value ? value.reason : 'content_unavailable');
          continue;
        }
        if (matchesOpenedActionAutomationTriggerV1(trigger, evidence)) matched.push(row);
        // A retained wait check needs a content-free outcome when its condition does not match.
        else if (row.phase === 'before' && row.mode === 'wait') skip('conditionNotMatched');
      }
      return { matched, notices };
    };
  };
}
