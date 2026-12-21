import { readHomeMonitorStoredAutomationDefinitionV1, type AutomationDefinitionDetail } from '../automations/automationApiV3.js';
import { StoredHealthCheckSourceConfigV1Schema, isHomeMonitorEventSourceV1, isMachineHealthCheckEventSourceV1 } from './healthCheckSourceV1.js';

export type SavedCheckPresenceV1 = 'present' | 'absent' | 'unavailable';
type PluginEvent = Extract<AutomationDefinitionDetail['triggers'][number], { kind: 'pluginEvent' }>;

/** A saved Check can be discovered before its first execution. */
export async function readSavedCheckPresenceV1(
  definitions: AsyncIterable<AutomationDefinitionDetail>,
  open: (definition: AutomationDefinitionDetail, trigger: PluginEvent) => Promise<Readonly<{ sourceConfig: unknown }>>,
  signal?: AbortSignal,
): Promise<SavedCheckPresenceV1> {
  let unreadable = false;
  for await (const definition of definitions) {
    signal?.throwIfAborted();
    for (const trigger of definition.triggers) {
      if (trigger.kind !== 'pluginEvent') continue;
      if (isHomeMonitorEventSourceV1(trigger)) {
        if (readHomeMonitorStoredAutomationDefinitionV1(trigger.triggerDefinitionEnvelope)) return 'present';
        unreadable = true;
      } else if (isMachineHealthCheckEventSourceV1(trigger)) {
        const stored = await open(definition, trigger).catch(() => null);
        signal?.throwIfAborted();
        if (!stored) {
          unreadable = true;
          continue;
        }
        const source = StoredHealthCheckSourceConfigV1Schema.safeParse(stored.sourceConfig);
        if (source.success && source.data.checks.length > 0) return 'present';
      }
    }
  }
  return unreadable ? 'unavailable' : 'absent';
}
