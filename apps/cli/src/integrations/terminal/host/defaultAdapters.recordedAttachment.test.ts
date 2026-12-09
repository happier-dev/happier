import { dirname } from 'node:path';
import { expect, it } from 'vitest';

import { withHerdrApi } from '@/integrations/herdr/herdrApi.testkit';
import type { TerminalHostHandle } from './_types';
import { createDefaultTerminalHostAdapterInventory } from './defaultAdapters';

it.skipIf(process.platform === 'win32')('controls a recorded Herdr pane from the daemon inventory', async () => {
  await withHerdrApi(async ({ panes, socketPath }) => {
    const options = {
      happyHomeDir: dirname(socketPath), preference: 'auto', forExistingAttachments: true,
    } as const;
    const { adapters } = await createDefaultTerminalHostAdapterInventory(options);
    const handle: TerminalHostHandle = {
      kind: 'herdr', sessionName: 'default', socketPath, paneId: 'stale-pane-id', terminalId: 'terminal_1',
      attachMetadata: { attachStrategy: 'terminal_host', topology: 'shared', locality: 'same_machine', liveProbe: 'required' },
    };
    panes.add('managed');
    panes.add('unrelated');

    expect(adapters.herdr).toBeDefined();
    await adapters.herdr!.dispose(handle);

    expect([...panes]).toEqual(['unrelated']);
  });
});
