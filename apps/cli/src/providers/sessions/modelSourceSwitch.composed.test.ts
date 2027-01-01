import { describe, expect, it } from 'vitest';

import { readSessionModelSelectionV2FromMetadata, resolveModelSelectionIntentFromSessionMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { ProviderBoundModelRef, SessionMetadata, TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol';
import { projectSessionModelTransitionRequestedSelectionV1 } from '@happier-dev/protocol/sessions/control/modelTransitionV1';
import type { SessionModelRef } from '@happier-dev/protocol/providers/selection/v2';

import { createSessionModelIntentCandidate } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';

import { createSessionModelTransitionAuthorizer } from './authorizeSessionModelTransitionTarget';
import { createSessionModelTransitionCoordinator, type AuthorizedSessionModelTransitionTarget } from './sessionModelTransitionCoordinator';

const agentTargetKey = 'agent:happier.agent.opencode/opencode' as const;
const own = (modelId: string): ProviderBoundModelRef => ({ agentTargetKey, providerConnectionId: null, modelId });
const shared = (resourceId: string, modelId: string): Extract<SessionModelRef, { source: 'team_resource' }> => ({
  source: 'team_resource', resourceId, teamId: 'team', expectedResourceRevision: 1, deliveryMode: 'direct', agentTargetKey, modelId });
const scope = { serverId: 'home', accountId: 'account-1', sessionId: 'session-1' };
const describeRef = (ref: SessionModelRef) => `${'source' in ref && ref.source === 'team_resource' ? ref.resourceId : 'own'}:${ref.modelId}`;

/** A Session whose Agent process keeps the sign-in it was opened with until it is opened again. */
function runSession(first: SessionModelRef) {
  let metadata: SessionMetadata = {};
  // The Agent process: `ref` is the sign-in it holds and the model it runs.
  let opened: SessionModelRef = first;
  let openings = 1;
  let lifetime = new AbortController();
  // How the next opening ends: refused while the old Agent still runs, or after it closed.
  let failure: 'before_close' | 'untouched' | 'after_close' | null = null;
  const readApplied = (): TeamCredentialProviderModelSelectionV1 | null | undefined => {
    if (lifetime.signal.aborted) return undefined;
    if (!('source' in opened) || opened.source !== 'team_resource') return null;
    const { source: _source, ...route } = opened;
    return { kind: 'team_credential_provider_model', ...route };
  };
  const readSaved = (): SessionModelRef => readSessionModelSelectionV2FromMetadata(metadata)?.ref
    ?? resolveModelSelectionIntentFromSessionMetadata(metadata, agentTargetKey)?.selection ?? first;
  const start = () => {
    const initialActiveTarget: AuthorizedSessionModelTransitionTarget = {
      selection: projectSessionModelTransitionRequestedSelectionV1(opened), policy: 'live',
      providerBinding: null, sessionBindingMetadata: null, runtimeBindingBasis: null,
      revalidateBeforeEffect: async () => true, readAppliedTeamCredentialModel: readApplied,
    };
    const coordinator: ReturnType<typeof createSessionModelTransitionCoordinator> = createSessionModelTransitionCoordinator({
      ownerScope: scope, runId: 'run-1', agentTargetKey, initialActiveTarget, initialActiveTargetConfirmed: true,
      readModelSelectionIntent: () => readSessionModelSelectionV2FromMetadata(metadata),
      isCurrentRun: () => true, checkCurrentPublisherAuthority: async () => true,
      authorize: createSessionModelTransitionAuthorizer({ sessionId: scope.sessionId, machineId: 'machine-1', agentId: 'opencode',
        agentTargetKey, nativeModelApplyPolicy: 'live', readActiveTarget: () => coordinator.readActiveTarget() }),
      publishIntent: async selection => {
        const candidate = createSessionModelIntentCandidate({ selection, notBefore: 0 }, scope);
        metadata = candidate.update(metadata);
        const state = candidate.readState();
        return { accepted: state.accepted, updatedAt: state.updatedAt ?? 0 };
      },
      // A live update changes the model, never the sign-in the process holds.
      applyRuntime: async target => {
        opened = { ...opened, modelId: target.selection.modelId };
        return { status: 'applied' };
      },
      readRuntimeModelId: async () => opened.modelId, getRuntimeLifetimeSignal: () => lifetime.signal,
      publishActive: async () => undefined, revokeActiveSelectionProof: async () => undefined,
      fencePromptAdmission: async () => undefined, clearPromptAdmission: async () => undefined,
      transferPromptAdmission: async (_epoch, input) => { await input.dispatch(); return { status: 'dispatched', value: undefined }; },
    });
    return coordinator;
  };
  let coordinator = start();
  const reopenAgent = async () => {
    const failed = failure;
    failure = null;
    if (failed === 'after_close') lifetime.abort();
    if (failed === 'untouched') throw new PluginError({ code: 'agent_startup_failed', effectAttempted: false });
    if (failed) throw new Error('the Agent did not start');
    opened = readSaved();
    openings += 1;
    lifetime = new AbortController();
  };
  const attempt = async (ref: SessionModelRef) => {
    await coordinator.submit(ref, { source: 'command', applyTiming: 'next_prompt' });
    let answeredBy: string | null = null;
    const result = await coordinator.submit(coordinator.readArmedSelection() ?? ref, {
      source: 'prompt', restartRuntime: { required: false, run: reopenAgent },
      runWithActiveSelection: async transfer => { await transfer({ abortSignal: new AbortController().signal,
        dispatch: async () => { answeredBy = describeRef(opened); } }); },
    });
    return { answeredBy: answeredBy as string | null, result };
  };
  return {
    /** Picks a model as the App does, sends one message, and returns the sign-in and model that answered. */
    switchTo: async (ref: SessionModelRef) => {
      const { answeredBy, result } = await attempt(ref);
      expect(result).toMatchObject({ ok: true });
      return answeredBy;
    },
    attempt,
    pick: async (ref: SessionModelRef) => await coordinator.submit(ref, { source: 'command' }),
    failNextOpening: (when: 'before_close' | 'untouched' | 'after_close') => { failure = when; },
    reopen: async () => { await coordinator.dispose(); opened = readSaved(); coordinator = start(); },
    readOpenings: () => openings,
    readChoice: () => describeRef(readSaved()),
    dispose: async () => { await coordinator.dispose(); },
  };
}

describe('the sign-in that answers after a model change', () => {
  it.each([
    ['same model id', own('fixture'), shared('delta', 'fixture'), shared('gamma', 'fixture')],
    ['different model ids', own('guestbed/fixture'), shared('delta', 'fixture-two'), shared('gamma', 'fixture')],
    ["the Agent's own default", own('default'), shared('delta', 'fixture'), shared('gamma', 'fixture')],
  ] as const)('is the chosen one every time in a running Session and after reopening (%s)', async (_name, mine, delta, gamma) => {
    const session = runSession(delta);
    try {
      for (const chosen of [mine, delta, mine, gamma, delta, mine]) {
        expect(await session.switchTo(chosen)).toBe(describeRef(chosen));
      }
      await session.reopen();
      for (const chosen of [mine, gamma, mine]) {
        expect(await session.switchTo(chosen)).toBe(describeRef(chosen));
      }
    } finally { await session.dispose(); }
  });

  it.each([
    ['shared to own', shared('delta', 'fixture'), own('fixture')],
    ['shared to another share', shared('delta', 'fixture'), shared('gamma', 'fixture')],
    ['own to shared', own('fixture'), shared('delta', 'fixture')],
  ] as const)('sends nothing to the old sign-in when the new one could not be opened (%s)', async (_name, before, chosen) => {
    const session = runSession(before);
    try {
      session.failNextOpening('before_close');
      const refused = await session.attempt(chosen);
      expect(refused.answeredBy).toBeNull();
      expect(refused.result).toMatchObject({ ok: false });
      // Nothing may confirm it later either: the old Agent still runs a model with the same id.
      expect((await session.attempt(chosen)).answeredBy).not.toBe(describeRef(before));
    } finally { await session.dispose(); }
  });

  it('goes back to the shared sign-in when the Agent reports that it was not touched', async () => {
    const [delta, mine] = [shared('delta', 'fixture'), own('fixture')];
    const session = runSession(delta);
    try {
      session.failNextOpening('untouched');
      const refused = await session.attempt(mine);
      expect(refused.answeredBy).toBeNull();
      expect(refused.result).toMatchObject({ ok: false, promptInputRejectedBeforeDispatch: true });
      expect(session.readChoice()).toBe('delta:fixture');
      expect(await session.switchTo(mine)).toBe('own:fixture');
    } finally { await session.dispose(); }
  });

  it('takes the own model that worked again after another sign-in closed the Agent and failed', async () => {
    const session = runSession(own('first'));
    try {
      expect(await session.switchTo(own('second'))).toBe('own:second');
      session.failNextOpening('after_close');
      expect((await session.attempt(shared('gamma', 'fixture'))).answeredBy).toBeNull();
      expect(await session.pick(own('second'))).toMatchObject({ ok: true });
      expect(await session.switchTo(own('second'))).toBe('own:second');
    } finally { await session.dispose(); }
  });

  it('still changes between two own models without opening the Agent again', async () => {
    const session = runSession(own('first'));
    try {
      expect(await session.switchTo(own('second'))).toBe('own:second');
      expect(session.readOpenings()).toBe(1);
      expect(await session.switchTo(shared('delta', 'second'))).toBe('delta:second');
      expect(await session.switchTo(own('second'))).toBe('own:second');
      expect(await session.switchTo(own('third'))).toBe('own:third');
      expect(session.readOpenings()).toBe(3);
    } finally { await session.dispose(); }
  });
});
