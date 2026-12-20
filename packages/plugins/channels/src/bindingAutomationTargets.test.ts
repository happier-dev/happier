import { CONVERSATION_MANAGEMENT_ACTION_IDS_V1 } from '@happier-dev/channels-protocol/v1';
import { describe, expect, it } from 'vitest';
import { PluginError, type PluginServices } from '@happier-dev/plugin-sdk';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { CHANNELS_PLUGIN, PLUGIN_MANIFEST } from './manifest.js';

describe('Channels Workflow binding target selection', () => {
  it('reads one canonical paged inventory through the declared UI Action without filtering execution consequences', async () => {
    const page = {
      items: [
        { automationId: 'workflow-1', label: 'Disabled Workflow', execution: { targetType: 'execution_run', enabled: false } },
        { automationId: 'workflow-2', label: 'Session Workflow', execution: { targetType: 'new_session', enabled: true } },
        { automationId: 'workflow-3', label: 'Unconfigured Workflow', execution: { targetType: null, enabled: true } },
      ],
      nextCursor: 'workflow-3',
    };
    let requests = 0;
    // Host Actions are the daemon transport boundary; the plugin declaration and dispatch remain real.
    const actions = { async execute(action: string, input: unknown, options?: { signal?: AbortSignal }) {
      expect(action).toBe('automation.conversation.targets.list');
      expect(input).toEqual({ limit: 3, cursor: 'workflow-0' });
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      requests += 1;
      return page;
    } } as unknown as PluginServices['actions'];
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: { actions } });
    try {
      expect(await kit.invokeAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingAutomationTargetsList, { limit: 3, cursor: 'workflow-0' }, { surface: 'ui' }))
        .toEqual(page);
      expect(requests).toBe(1);
    } finally { await kit.dispose(); }
  });

  it('preserves a typed host refusal instead of reporting an empty selection', async () => {
    const refusal = new PluginError({ code: 'automation_conversation_caller_materialization_unavailable', message: 'Machine unavailable' });
    const actions = { async execute() { throw refusal; } } as unknown as PluginServices['actions'];
    const kit = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: CHANNELS_PLUGIN, services: { actions } });
    try {
      await expect(kit.invokeAction(CONVERSATION_MANAGEMENT_ACTION_IDS_V1.bindingAutomationTargetsList, {}, { surface: 'ui' })).rejects.toMatchObject({
        code: 'automation_conversation_caller_materialization_unavailable',
      });
    } finally { await kit.dispose(); }
  });
});
