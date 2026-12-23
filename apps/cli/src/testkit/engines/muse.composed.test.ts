import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { createMuseAgentRuntime } from '../../../../../packages/plugins/muse/src/agent/runtime';
import { readMuseRecord } from '../../../../../packages/plugins/muse/src/agent/nativeInput';
import { createMuseMspProcessFixture, readMuseLoginRecording, readMuseMspProcessAudit } from '../../../../../packages/plugins/muse/src/agent/testkit/mspProcess';
import { reloadConfiguration } from '@/configuration';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';
import { openSession, startRun } from './host';
import type { SimulatedEngine } from './types';

const model = 'meta/muse-wonder-1.0';
const message = 'The first message for the native engine.';
const reply = 'The native engine answered.';

async function withMuse(
  turnFailure: 'started-eof' | undefined,
  run: (engine: SimulatedEngine, readAudit: () => ReturnType<typeof readMuseMspProcessAudit>) => Promise<void>,
) {
  await withTempDir('happier-muse-engine-', async cwd => {
    const home = join(cwd, 'home');
    const auditPath = join(cwd, 'native-audit.json');
    await mkdir(home);
    const recording = readMuseRecord(await readMuseLoginRecording());
    if (!Array.isArray(recording.rows)) throw new Error('Missing native playback frames');
    const rows = recording.rows.map(row => {
      const entry = readMuseRecord(row);
      const message = readMuseRecord(entry.message);
      const params = readMuseRecord(message.params);
      const item = readMuseRecord(params.item);
      if (message.method === 'item/delta' && params.field === 'text') {
        return { ...entry, message: { ...message, params: { ...params, delta: reply } } };
      }
      if (message.method === 'item/completed' && item.kind === 'agentMessage') {
        return { ...entry, message: { ...message, params: { ...params, item: { ...item, text: reply } } } };
      }
      return row;
    });
    const native = await createMuseMspProcessFixture({ cwd, auditPath, recording: { ...recording, rows }, turnFailure });
    const lifetime = new AbortController();
    const env = { HOME: home, USERPROFILE: home, XDG_DATA_HOME: join(home, 'data') };
    const processBoundary = createStablePluginExecService({ ...native, environment: env, signal: lifetime.signal, isOccurrenceCurrent: () => true });
    const exec: typeof processBoundary = { ...processBoundary, clients: { ...processBoundary.clients,
      spawn: (spec, options) => processBoundary.clients.spawn(spec, { signal: options?.signal }),
    } };
    const unsupported = (): never => { throw new Error('This recorded MSP vector settles its own wire events'); };
    vi.stubEnv('HAPPIER_HOME_DIR', join(cwd, 'happier'));
    reloadConfiguration();
    try {
      await run({ agentId: 'muse', cwd, model, effort: null, effortOption: 'reasoning_effort', env,
        runtime: createMuseAgentRuntime(), services: { exec, logger: { debug() {}, info() {}, warn() {}, error() {} } },
        vendor: { prompts: [], steers: [], stops: 0, say: unsupported, finishTurn: unsupported,
          askForTool: unsupported, hitUsageLimit: unsupported, refuseStart: unsupported, loseNextAnswer: unsupported },
      }, () => readMuseMspProcessAudit(auditPath));
    } finally {
      lifetime.abort();
      vi.unstubAllEnvs();
      reloadConfiguration();
    }
  });
}

describe.each([['Session', openSession], ['background Run', startRun]] as const)('Muse as a %s', (_surface, start) => {
  it('sends the selected model and first message over MSP and projects the answer', async () => {
    await withMuse(undefined, async (engine, readAudit) => {
      const conversation = await start(engine, message);
      try {
        expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
        expect(conversation.shown()).toContain(reply);
        const audit = await readAudit();
        expect(audit.modelSelections).toEqual([{ providerId: 'meta', modelId: 'muse-wonder-1.0' }]);
        expect(JSON.stringify(audit.turnInputs)).toContain(message);
        expect(audit.turnInputs).toHaveLength(1);
      } finally { await conversation.dispose(); }
    });
  });

  it('reports the connection loss after a native turn starts and submits the message once', async () => {
    await withMuse('started-eof', async (engine, readAudit) => {
      const conversation = await start(engine, message);
      try {
        expect((await conversation.outcome()).status).toBe('failed');
        await vi.waitFor(async () => expect((await readAudit()).turnInputs).toHaveLength(1));
        expect(JSON.stringify((await readAudit()).turnInputs)).toContain(message);
      } finally { await conversation.dispose(); }
    });
  });
});
