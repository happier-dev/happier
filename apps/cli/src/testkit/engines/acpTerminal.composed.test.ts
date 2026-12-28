import { expect, it, vi } from 'vitest';

import { getDaemonRuntimeContributionRegistry } from '@/plugins/projection/registry/builtIn/daemonRuntimeSnapshot';

import { withAntigravityEngine, withCodeBuddyEngine, withDevinEngine, withDroidEngine, withFxEngine, withKimiEngine } from './acp';
import { openSession } from './host';

it.each([
  ['Antigravity', withAntigravityEngine],
  ['CodeBuddy', withCodeBuddyEngine],
  ['Devin', withDevinEngine],
  ['Droid', withDroidEngine],
  ['FX', withFxEngine],
  ['Kimi', withKimiEngine],
] as const)('%s follows a reopened managed Session without advertising its own terminal', async (_label, withEngine) => {
  await withEngine(async engine => {
    const definition = getDaemonRuntimeContributionRegistry().agentDefinitionsById
      .get(engine.agentId)?.richDefinition?.definition;
    expect(definition?.capabilities.sessions).toBeDefined();
    expect.soft(definition?.capabilities.surfaces).not.toContain('terminal');

    const initial = await openSession(engine, 'First prompt');
    const retained = await (async () => {
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.say('First reply');
        await engine.vendor.finishTurn();
        expect(await initial.outcome()).toMatchObject({ status: 'completed' });
        const metadata = initial.readMetadata();
        if (!metadata) throw new Error('The opened Session must publish metadata');
        return metadata;
      } finally {
        await initial.dispose();
      }
    })();
    const legacyMetadata = {
      ...retained,
      agentRuntimeCapabilitiesV1: {
        ...retained.agentRuntimeCapabilitiesV1,
        localControl: { supported: true, topology: 'exclusive', attachStrategy: 'terminal_host' } as const,
      },
    };
    const reopened = await openSession(engine, 'Follow-up prompt', legacyMetadata);
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts[1]).toMatchObject({
        resumed: engine.vendor.prompts[0]?.conversation,
      }));
      await engine.vendor.say('Follow-up reply');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
      expect(reopened.shown()).toContain('Follow-up reply');
    } finally {
      await reopened.dispose();
    }
  });
});
