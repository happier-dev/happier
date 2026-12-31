import { expect, it, vi } from 'vitest';

import {
  computeSessionConfigOptionControlsFromOverride,
  resolveSessionConfigOptionOverridesFromMetadata,
} from '@happier-dev/agents';
import { readAcpConfigOptionIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { createModelIntentMetadataCasCandidate } from '@happier-dev/agents/session/state/metadataWriters';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import type { ComposerOptionsInputV1 } from '@happier-dev/protocol/embed';
import { findCurrentSessionModel } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { resolveForkInheritedOverridesFromMetadata } from '@/session/fork/resolveForkInheritedOverridesFromMetadata';

import { withClaudeEngine } from './claude';
import { createRunParentSession, type EngineConversation, openSession, startRun } from './host';

const models = [
  { value: 'default', resolvedModel: 'claude-opus-5-6' },
  { value: 'opus', resolvedModel: 'claude-opus-5-6' },
  { value: 'fable', resolvedModel: 'claude-fable-5-2', supportsFastMode: true },
  { value: 'claude-opus-5-5', resolvedModel: 'claude-opus-5-5', supportsFastMode: true },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5' },
] as const;
const speed = 'service_tier';
const claudeTarget = { kind: 'backend', backendId: 'claude' } as const;

function readDisplayedSpeed(metadata: ComposerOptionsInputV1 | null) {
  const configOptions = findCurrentSessionModel(metadata?.sessionModelsV1)?.modelOptions ?? null;
  return computeSessionConfigOptionControlsFromOverride({
    agentId: claudeTarget.backendId,
    configOptions,
    overrides: resolveSessionConfigOptionOverridesFromMetadata({ metadata, configOptions }),
  })?.find(({ option }) => option.id === speed);
}

it('uses the offered speed on the next Claude Session message even without a control reply, and keeps it after reopening', async () => {
  await withClaudeEngine(async engine => {
    let session = await openSession({ ...engine, effortOption: speed, effort: null }, 'First');
    const finish = async (count: number, expected: string) => {
      await vi.waitFor(() => expect(engine.vendor.readPromptSpeeds()).toHaveLength(count));
      expect(engine.vendor.readPromptSpeeds().at(-1)).toBe(expected);
      await engine.vendor.say('The answer.');
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await finish(1, 'standard');
      await vi.waitFor(() => expect(session.shownChoice().effort).toBe('standard'));
      engine.vendor.withholdSpeedReply();
      await session.chooseEffort('fast');
      await session.send('Second');
      await finish(2, 'fast');
      await vi.waitFor(() => expect(session.shownChoice().effort).toBe('fast'));
      expect(engine.vendor.processes).toHaveLength(1);
      session = await session.reopen('Third');
      await finish(3, 'fast');
      await vi.waitFor(() => expect(readDisplayedSpeed(session.readMetadata())).toMatchObject({
        effectiveValue: 'fast', isPending: false, option: { currentValue: 'fast' },
      }));
      const fork = resolveForkInheritedOverridesFromMetadata(session.readMetadata(), claudeTarget);
      expect(readDisplayedSpeed(fork.metadata)).toMatchObject({
        effectiveValue: 'fast', isPending: false,
        option: { currentValue: 'fast', description: expect.stringMatching(/Claude subscription.*usage credits/i) },
      });
      await session.chooseEffort('standard');
      await session.send('Fourth');
      await finish(4, 'standard');
    } finally {
      await session.dispose();
    }
  }, false, { initializeModels: models });
});

it('reopens a Claude Session at Standard after changing to another model that offers Fast', async () => {
  await withClaudeEngine(async engine => {
    let session = await openSession({ ...engine, effortOption: speed, effort: null }, 'First');
    const finish = async (count: number, expected: string) => {
      await vi.waitFor(() => expect(engine.vendor.readPromptSpeeds()).toHaveLength(count));
      expect(engine.vendor.readPromptSpeeds().at(-1)).toBe(expected);
      await engine.vendor.say('The answer.');
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await finish(1, 'standard');
      await vi.waitFor(() => expect(session.shownChoice().effort).toBe('standard'));
      await session.chooseEffort('fast');
      await session.send('Opted in');
      await finish(2, 'fast');

      const metadata = session.readMetadata();
      const choice = readAcpConfigOptionIntentFromMetadata(metadata ?? {}, speed);
      if (!choice) throw new Error('The App did not store the Fast choice');
      const modelId = 'claude-fable-5-2';
      await session.readSessionClient().updateMetadata(createModelIntentMetadataCasCandidate({
        selection: { agentTargetKey: buildBackendTargetKeyV2(claudeTarget), providerConnectionId: null, modelId },
        nowMs: () => choice.updatedAt + 1,
      }).update);
      const priorProcessCount = engine.vendor.processes.length;
      session = await session.reopen('After changing the model');
      await finish(3, 'standard');
      expect(engine.vendor.processes).toHaveLength(priorProcessCount + 1);
      expect(engine.vendor.prompts.at(-1)?.model).toBe(modelId);
      await vi.waitFor(() => expect(readDisplayedSpeed(session.readMetadata())).toMatchObject({
        effectiveValue: 'standard', isPending: false, option: { currentValue: 'standard' },
      }));
    } finally {
      await session.dispose();
    }
  }, false, { initializeModels: models });
});

it.each([
  { model: 'claude-opus-5-5', expected: 'fast' },
  { model: 'claude-haiku-5-5', expected: 'standard' },
  { model: 'default', expected: 'standard' },
])('honors advertised Claude Run speed for $model after reopening', async ({ model, expected }) => {
  await withClaudeEngine(async engine => {
    let run: EngineConversation = await startRun({ ...engine, model, configOptions: { [speed]: 'fast' } }, 'First');
    const finish = async (count: number) => {
      await vi.waitFor(() => expect(engine.vendor.readPromptSpeeds()).toHaveLength(count));
      expect(engine.vendor.readPromptSpeeds().at(-1)).toBe(expected);
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
    };
    try {
      await finish(1);
      run = await run.reopen('Second');
      await finish(2);
    } finally {
      await run.dispose();
    }
  }, false, { initializeModels: models });
});

function expectSingleNotice(conversation: EngineConversation, reason: string) {
  expect(conversation.readAppTranscriptSources().rows
    .filter(row => JSON.stringify(row.content).includes(reason))).toHaveLength(1);
}

it('shows a Claude Session speed fallback once and continues taking messages', async () => {
  await withClaudeEngine(async engine => {
    const session = await openSession({ ...engine, effortOption: speed, effort: null }, 'First');
    try {
      await vi.waitFor(() => expect(engine.vendor.readPromptSpeeds()).toEqual(['standard']));
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      await session.chooseEffort('fast');
      const reason = 'Claude answered at standard speed.';
      for (const [index, prompt] of ['Second', 'Third'].entries()) {
        await session.send(prompt);
        await vi.waitFor(() => {
          expect(engine.vendor.readPromptSpeeds()).toHaveLength(index + 2);
          expect(engine.vendor.readPromptSpeeds().at(-1)).toBe('fast');
        });
        await engine.vendor.say('An answer at standard speed.');
        // The stream reports the mode as on, but records this answer at standard speed.
        await engine.vendor.finishTurnAtStandardSpeed();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        await vi.waitFor(() => {
          expectSingleNotice(session, reason);
          expect(session.shownChoice().effort).toBe('standard');
        });
      }
    } finally {
      await session.dispose();
    }
  }, false, { initializeModels: models });
});

it.each(['detached', 'attached'] as const)('shows a Claude %s Run speed refusal once and answers at standard speed', async (surface) => {
  await withClaudeEngine(async engine => {
    // Simulate a vendor refusal at the control response boundary.
    const reason = 'Fast mode is unavailable: insufficient usage credits.';
    engine.vendor.refuseFast(reason);
    const attached = surface === 'attached' ? createRunParentSession(engine) : undefined;
    const run = await startRun({ ...engine, configOptions: { [speed]: 'fast' } }, 'First',
      attached ? { attached } : { provedStarter: true });
    try {
      for (const [index, prompt] of ['First', 'Second'].entries()) {
        if (index > 0) await run.send(prompt);
        await vi.waitFor(() => expect(engine.vendor.readPromptSpeeds()).toEqual(Array(index + 1).fill('standard')));
        await engine.vendor.say('An answer at standard speed.');
        await engine.vendor.finishTurn();
        expect(await run.outcome()).toMatchObject({ status: 'completed' });
        await vi.waitFor(async () => {
          if (attached) {
            const { rows, sidechainId } = run.readAppTranscriptSources();
            expect(sidechainId).toBeTruthy();
            expect(rows.filter(row => row.sidechainId === sidechainId && JSON.stringify(row.content).includes(reason))).toHaveLength(1);
          } else {
            const { transcript } = await run.readAppTranscript();
            expect(transcript?.messages.filter(row => JSON.stringify(row.content).includes(reason))).toHaveLength(1);
          }
        });
      }
    } finally {
      await run.dispose();
    }
  }, false, { initializeModels: models });
});
