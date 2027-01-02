import { describe, expect, it } from 'vitest';
import type { AgentSessionRuntimeEvent, AgentSessionStartupInstructionsMarkerV1, AgentSessionStartupInstructionsV1 } from '@happier-dev/protocol';
import type { Metadata } from '@/api/types';
import { createMutableApiSessionClientFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { MessageQueue2 } from './modeMessageQueue';
import { appendNextTurnContextToQueuedPrompt, combinePermissionModeQueuedPrompts, isNextTurnContextQueuedPrompt,
  type PermissionModeQueuedPrompt, type PermissionModeQueuedPromptMode } from './permissions/queuedPrompt';
import { runPermissionModePromptLoop } from './runPermissionModePromptLoop';
import { createSessionProviderInputConsumerSessionAdapter } from './waitForNextPermissionModeMessage';
import { createSessionProviderInputConsumer } from './session/input/sessionProviderInputConsumer';
import { buildAppendSystemPromptBaseV1 } from '@happier-dev/protocol/prompts/buildAppendSystemPromptBaseV1';
import { resolveEffectiveCodingPromptPlan } from '@/agent/prompting/coding/resolveEffectiveCodingPrompt';
import type { PromptPlanComposition } from '@/agent/prompting/promptComposition';
import { TranscriptRawAgentEventV1Schema } from '@happier-dev/protocol/sessions/messages/transcriptRawRecordV1';
import { formatFileReviewNoteV1 } from '@happier-dev/protocol/messages/structured/fileReviewNoteV1';
import { PluginAgentContributionV2Schema } from '@happier-dev/protocol';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-codex/manifest';

type PlanTurn = Readonly<{
  text: string;
  plan: string;
  workStartPreferencesV1?: PermissionModeQueuedPrompt['workStartPreferencesV1'];
  nativeStartupRefused?: boolean;
  accepted?: boolean;
  compact?: 'started' | 'completed';
  compactionBeforeAcceptance?: boolean;
  deliveryState?: ReturnType<NonNullable<Parameters<typeof runPermissionModePromptLoop>[0]['readSessionPromptPlanDeliveryState']>>;
  composition?: PromptPlanComposition;
}>;

async function dispatchPlans(turns: readonly PlanTurn[], nativePlans?: (string | null)[], initialNativePlan?: string,
  nativeMarkers?: AgentSessionStartupInstructionsMarkerV1[], initialResumeId?: string,
  retainedEvents?: unknown[], reviewNotes = false) {
  const dispatchedInputs: (readonly string[])[] = [];
  const session = createMutableApiSessionClientFixture<Metadata>({ overrides: {
    enqueueSessionEventCommitted: async event => {
      retainedEvents?.push(event);
      return { persisted: true, delivered: true };
    },
    markPendingProviderInputDispatched: ids => { dispatchedInputs.push([...ids]); },
  } });
  session.__setMetadata(createTestMetadata({ permissionMode: 'default', permissionModeUpdatedAt: 0 }));
  const queue = new MessageQueue2<PermissionModeQueuedPromptMode, PermissionModeQueuedPrompt>(
    (mode) => JSON.stringify(mode), { batcher: combinePermissionModeQueuedPrompts,
      isContextOnly: isNextTurnContextQueuedPrompt, withContext: appendNextTurnContextToQueuedPrompt },
  );
  const inputConsumer = createSessionProviderInputConsumer({
    messageQueue: queue,
    session: createSessionProviderInputConsumerSessionAdapter(session),
  });
  const acceptedEffects = new Map<string, (() => void) | null>();
  const runtimeListeners = new Set<(event: AgentSessionRuntimeEvent) => void>();
  const prompts: string[] = [];
  let index = 0;
  let finished = false;
  let nativeInstructions: AgentSessionStartupInstructionsV1 | null = initialNativePlan
    ? { v: 1, id: 'happier.coding_session_plan', revision: 1, instructions: initialNativePlan } : null;
  if (reviewNotes) queue.push({ text: 'Review facts', localId: 'review-note', userMessageSeq: 1,
    fileReviewNote: { action: 'discard', paths: ['app.ts'] } }, { permissionMode: 'default' });
  const queueTurn = (index: number) => {
    const { text, workStartPreferencesV1 } = turns[index];
    queue.push({ text, localId: `input-${index}`, ...(workStartPreferencesV1 ? { workStartPreferencesV1 } : {}) },
      { permissionMode: 'default', appendSystemPrompt: 'BASE_OVERRIDE' });
  };
  queueTurn(0);
  // Only the Agent's native I/O and Session transport are substituted. Queue,
  // prompt composition/dispatch and provider-acceptance custody remain real.
  await runPermissionModePromptLoop({
    providerName: 'Test Agent', agentMessageType: 'qwen', explicitPermissionMode: undefined,
    session, messageQueue: queue, inputConsumer, permissionHandler: { setPermissionMode: () => undefined, reset: () => undefined },
    runtime: {
      beginTurnLifecycle: () => undefined,
      sendTurnPrompt: async (prompt, meta) => {
        prompts.push(prompt);
        const emitCompaction = () => {
          const phase = turns[index].compact;
          if (phase) for (const listener of runtimeListeners) listener({
            kind: 'context-compaction', sequence: index + 1, sessionId: session.sessionId,
            emittedAtMs: index + 1, compactionId: `compact-${index}`, trigger: 'automatic', phase,
          });
        };
        if (turns[index].compactionBeforeAcceptance) emitCompaction();
        if (turns[index].accepted !== false && meta?.localId) acceptedEffects.get(meta.localId)?.();
        if (!turns[index].compactionBeforeAcceptance) emitCompaction();
      },
      isProviderNativeCommand: (text) => text.startsWith('/native'),
      steerInFlightTurn: async () => undefined,
      waitForTurnCompletion: async () => undefined,
      subscribeRuntimeEvents: (listener) => { runtimeListeners.add(listener); return () => { runtimeListeners.delete(listener); }; },
      cancelTurn: async () => undefined,
      // A resumed Agent may name its conversation only with its first answer.
      readSessionIdentity: () => ({ sessionId: initialResumeId && prompts.length === 0 ? null : 'native-session' }),
      readSessionStartupInstructions: () => nativeInstructions,
      readSessionStartupInstructionsSupport: () => !turns[index].nativeStartupRefused,
      updateSessionRuntimeConfig: async () => undefined,
      resetOrDisposeRuntime: async (reason, intent) => {
        // Native open is the substituted system boundary. Measure its removed
        // latency without imposing a production or test wall-time threshold.
        if (turns[index].nativeStartupRefused) await new Promise(resolve => setTimeout(resolve, 40));
        // Native replacement invokes the host admission lifecycle before opening
        // the successor. Keep that owner real alongside the native I/O boundary.
        await inputConsumer.enforceProviderInputAdmission({
          kind: 'action_required', reason: 'generation_pending',
          serviceId: 'host-runtime', groupId: 'primary-runtime', epochId: 'replacement',
        });
        nativeInstructions = intent?.startupInstructions ?? null;
        expect(reason).toBe('session_closed');
        expect(intent).toMatchObject({ kind: 'resume', providerSessionId: 'native-session', importHistory: false });
        nativePlans?.push(nativeInstructions?.instructions ?? null);
        if (intent?.startupInstructions) {
          const { instructions: _instructions, ...marker } = intent.startupInstructions;
          nativeMarkers?.push(marker);
        }
        await inputConsumer.clearProviderInputAdmission({
          serviceId: 'host-runtime', groupId: 'primary-runtime', epochId: 'replacement',
        });
      },
    },
    createOverrideSynchronizer: () => ({ syncFromMetadata: () => undefined, flushPendingAfterStart: async () => undefined }),
    messageBuffer: new MessageBuffer(), shouldExit: () => finished, getAbortSignal: () => new AbortController().signal,
    keepAlive: () => undefined, setThinking: () => undefined,
    sendReady: () => {
      index += 1;
      if (reviewNotes && index === 1) {
        expect(queue.getContextOnlyMessages().map(note => note.localId)).toEqual(['review-note']);
        expect(dispatchedInputs.flat()).not.toContain('review-note');
      }
      if (index === turns.length) { finished = true; return; }
      queueTurn(index);
    },
    currentPermissionModeUpdatedAt: 0, setCurrentPermissionMode: () => undefined, setCurrentPermissionModeUpdatedAt: () => undefined,
    initialResumeId,
    resolveFreshSessionSystemPrompt: async ({ baseOverride }) => {
      expect(baseOverride).toBe('BASE_OVERRIDE');
      return turns[index].plan;
    },
    readSessionPromptPlanDeliveryState: () => turns[index].deliveryState ?? { startupInstructionsSupported: false },
    readSessionPromptPlanComposition: () => turns[index].composition ?? null,
    registerProviderAcceptedEffect: (localId, effect) => { acceptedEffects.set(localId, effect); },
    formatPromptErrorMessage: String,
  });
  expect(runtimeListeners.size).toBe(0);
  if (reviewNotes) {
    expect(queue.getContextOnlyMessages()).toEqual([]);
    expect(dispatchedInputs.at(-1)).toContain('review-note');
  }
  return prompts;
}

describe('session prompt-plan re-delivery', () => {
  it('sends the full Plan-first choice on every turn, including after helper advice is withdrawn', async () => {
    const plan = buildAppendSystemPromptBaseV1({ settings: {} });
    const planWithoutHelperGuidance = buildAppendSystemPromptBaseV1({
      settings: { codingPromptBehaviorV1: { workingWithHelpersGuidance: false } },
    });
    const workStartPreferencesV1 = { v: 1, bigWork: 'show_plan_first' } as const;
    const prompts = await dispatchPlans([
      { text: 'First big request', plan, workStartPreferencesV1 },
      { text: 'Second big request', plan, workStartPreferencesV1 },
      { text: 'Big request without helper guidance', plan: planWithoutHelperGuidance, workStartPreferencesV1 },
    ]);
    expect(prompts[0]).toContain('## Working with helpers');
    expect(prompts[1]).not.toContain('## Working with helpers');
    expect(prompts[2]).not.toContain('## Working with helpers');
    expect(prompts[2]).toContain('## How to take on work');
    for (const prompt of prompts) {
      expect(prompt).toContain('For big work, enter Plan mode before you start. Show the plan and wait for the person to start it. Do small work yourself as usual.');
    }
  });
  it('sends native control bytes unchanged and retains review notes for the following ordinary input', async () => {
    const noteText = formatFileReviewNoteV1({ action: 'discard', paths: ['app.ts'] }, 'agent');
    expect(await dispatchPlans([{ text: '/native-command', plan: '' }, { text: 'Continue', plan: '' }],
      undefined, undefined, undefined, undefined, undefined, true))
      .toEqual(['/native-command', `Continue\n\n<happier_review_note>${JSON.stringify({ text: noteText })}</happier_review_note>`]);
  });
  it('retains content-free facts at the real normal dispatch without claiming an unavailable native prefix', async () => {
    const retainedEvents: unknown[] = [];
    const duplicate = 'PRIVATE instruction /private/repo 🦉';
    const plan = await resolveEffectiveCodingPromptPlan({ toolDelivery: 'native_mcp', settings: {}, profileId: null, baseOverride: null,
      memoryRecallGuidanceEnabled: false, sessionTitleToolAvailable: false,
      promptAssetBlocks: [{ id: 'private-source-one', scope: 'user_prompt', text: duplicate },
        { id: 'private-source-two', scope: 'user_prompt', text: duplicate }] });
    const prompts = await dispatchPlans([{ text: 'PRIVATE user 🦉', plan: plan.text, composition: plan.composition }],
      undefined, undefined, undefined, undefined, retainedEvents);
    const events = retainedEvents.filter(event => typeof event === 'object' && event !== null
      && Reflect.get(event, 'type') === 'prompt-composition');
    expect(events).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
    expect(JSON.stringify(events)).not.toContain('/private/repo');
    expect(events[0]).toMatchObject({ composition: { boundary: 'host_pre_dispatch',
      deliveryKind: 'newTurn', coverage: 'host_only', nativePrefix: null, contextWindowTokens: null,
      components: expect.arrayContaining([expect.objectContaining({ byteLength: Buffer.byteLength(prompts[0]!),
        tokenCount: null, tokenizerId: null, cacheClass: 'unknown' })]),
    } });
    expect(events[0]).toMatchObject({ composition: { components: expect.arrayContaining([
      expect.objectContaining({ kind: 'instructions', byteLength: Buffer.byteLength(duplicate), overlap: 'none' }),
      expect.objectContaining({ kind: 'other', overlap: 'known' }),
    ]) } });
    const event = TranscriptRawAgentEventV1Schema.parse(events[0]);
    if (event.type !== 'prompt-composition') throw new Error('Composition must use its canonical retained arm');
    const composition = event.composition;
    const duplicateComponents = composition.components.filter(component => component.kind === 'instructions'
      && component.byteLength === Buffer.byteLength(duplicate));
    expect(duplicateComponents).toHaveLength(2);
    expect(duplicateComponents[0]!.digest).toBe(duplicateComponents[1]!.digest);

    const nativeEvents: unknown[] = [];
    const nativePrompts = await dispatchPlans([{ text: 'PRIVATE native user', plan: plan.text,
      composition: plan.composition, deliveryState: { startupInstructionsSupported: true } }],
      [], plan.text, undefined, undefined, nativeEvents);
    expect(nativePrompts).toEqual(['PRIVATE native user']);
    const nativeEvent = TranscriptRawAgentEventV1Schema.parse(nativeEvents[0]);
    if (nativeEvent.type !== 'prompt-composition') throw new Error('Native delivery must retain host-only facts');
    // Native startup owns the full plan. Prefix-free user dispatch cannot claim its reinjection.
    expect(nativeEvent.composition).toMatchObject({ coverage: 'host_only', nativePrefix: null,
      components: [{ kind: 'other', overlap: 'none', byteLength: Buffer.byteLength(nativePrompts[0]!) }] });
  });
  const supersedingPlan = (plan: string) => `These instructions supersede the Happier startup instructions and any earlier Happier session plan.\n\n${plan}`;
  it('reopens an existing Codex session for changed and removed plans with prefix-free input', async () => {
    const agent = PluginAgentContributionV2Schema.parse(PLUGIN_MANIFEST.contributes.agents?.[0]);
    if (!('primary' in agent) || agent.primary !== 'sessions') throw new Error('Codex Session Agent declaration is absent');
    const startup = agent.capabilities.sessions.startupInstructions;
    const deliveryState = { startupInstructionsSupported: startup?.versions.includes(1) === true,
      revisionChanges: startup?.revisionChanges };
    const nativePlans: (string | null)[] = [];
    expect(await dispatchPlans([
      { text: 'unchanged V2', plan: 'PLAN_V2', deliveryState },
      { text: 'apply V3', plan: 'PLAN_V3', deliveryState },
      { text: 'unchanged V3', plan: 'PLAN_V3', deliveryState },
      { text: 'apply V4', plan: 'PLAN_V4', deliveryState },
      { text: 'remove plan', plan: '', deliveryState },
      { text: 'still empty', plan: '', deliveryState },
    ], nativePlans, 'PLAN_V2', undefined, 'native-session'))
      .toEqual(['unchanged V2', 'apply V3', 'unchanged V3', 'apply V4', 'remove plan', 'still empty']);
    expect(nativePlans).toEqual(['PLAN_V3', 'PLAN_V4', null]);
  });
  it('keeps the conversation when the first message after a resume brings a changed plan', async () => {
    const nativePlans: (string | null)[] = [];
    expect(await dispatchPlans([
      { text: 'first', plan: 'PLAN_V3', deliveryState: { startupInstructionsSupported: true, revisionChanges: 'resume' } },
    ], nativePlans, 'PLAN_V2', undefined, 'native-session')).toEqual(['first']);
    expect(nativePlans).toEqual(['PLAN_V3']);
  });
  it('uses the initial native full plan without reopening, then keeps unsupported resume revisions on prefix fallback', async () => {
    const nativePlans: string[] = [];
    const deliveryState = { startupInstructionsSupported: true };
    expect(await dispatchPlans([
      { text: 'first', plan: 'ROLE_ONE', deliveryState },
      { text: 'changed', plan: 'ROLE_TWO', deliveryState },
      { text: 'same', plan: 'ROLE_TWO', deliveryState },
    ], nativePlans, 'ROLE_ONE')).toEqual(['first', `${supersedingPlan('ROLE_TWO')}\n\nchanged`, 'same']);
    expect(nativePlans).toEqual([]);
  });

  it('keeps an accepted native plan across compaction without restarting the conversation', async () => {
    const plan = await resolveEffectiveCodingPromptPlan({
      toolDelivery: 'native_mcp', settings: {}, profileId: null, baseOverride: null, sessionReactionsEnabled: true,
    });
    const nativePlans: string[] = [];
    const deliveryState = { startupInstructionsSupported: true, revisionChanges: 'resume' as const };
    expect(await dispatchPlans([
      { text: 'first', plan: plan.text, deliveryState, compact: 'completed' },
      { text: 'after compaction', plan: plan.text, deliveryState },
    ], nativePlans)).toEqual(['first', 'after compaction']);
    expect(nativePlans).toEqual([plan.text]);
    expect(nativePlans[0]).toContain('<happier_reaction');
  });
  it('keeps the full plan on the existing fallback after the opened native runtime refuses startup instructions', async () => {
    const nativePlans: string[] = [];
    const deliveryState = { startupInstructionsSupported: true, revisionChanges: 'resume' as const };
    const startedAt = performance.now();
    const prompts = await dispatchPlans([
      { text: 'first', plan: 'ROLE_ONE', nativeStartupRefused: true, deliveryState },
      { text: 'same', plan: 'ROLE_ONE', nativeStartupRefused: true, deliveryState },
      { text: 'changed', plan: 'ROLE_TWO', nativeStartupRefused: true, deliveryState },
    ], nativePlans);
    console.info('PERF4 refused native startup measurement', { durationMs: Math.round(performance.now() - startedAt), reopens: nativePlans.length });
    expect(prompts).toEqual(['ROLE_ONE\n\nfirst', 'same', 'ROLE_TWO\n\nchanged']);
    expect(nativePlans).toEqual([]);
  });
  it('prepares a native plan once, reopens for changed instructions, and keeps unchanged turns prefix-free', async () => {
    const nativePlans: string[] = [];
    const deliveryState = { startupInstructionsSupported: true, revisionChanges: 'resume' as const };
    expect(await dispatchPlans([
      { text: 'first', plan: 'ROLE_ONE', deliveryState },
      { text: 'same', plan: 'ROLE_ONE', deliveryState },
      { text: 'changed', plan: 'ROLE_TWO', deliveryState },
      { text: 'same again', plan: 'ROLE_TWO', deliveryState },
    ], nativePlans)).toEqual(['first', 'same', 'changed', 'same again']);
    expect(nativePlans).toEqual(['ROLE_ONE', 'ROLE_TWO']);
  });

  it('keeps revision changes and compaction on fallback when native resume does not apply changes', async () => {
    const plan = await resolveEffectiveCodingPromptPlan({
      toolDelivery: 'native_mcp', settings: {}, profileId: null, baseOverride: 'ROLE_TWO', sessionReactionsEnabled: true,
    });
    const nativePlans: string[] = [];
    const deliveryState = { startupInstructionsSupported: true };
    const prompts = await dispatchPlans([
      { text: 'first', plan: 'ROLE_ONE', deliveryState },
      { text: 'changed', plan: plan.text, deliveryState, compact: 'completed' },
      { text: 'after compaction', plan: plan.text, deliveryState },
    ], nativePlans, 'ROLE_ONE');
    expect(prompts).toEqual(['first', `${supersedingPlan(plan.text)}\n\nchanged`, `${supersedingPlan(plan.text)}\n\nafter compaction`]);
    expect(prompts.at(-1)).toContain('<happier_reaction');
    expect(nativePlans).toEqual([]);
  });

  it('retains superseding fallback after compaction, a native command and an unaccepted retry on resume', async () => {
    const nativePlans: string[] = [];
    const deliveryState = { startupInstructionsSupported: true };
    expect(await dispatchPlans([
      { text: 'resumed', plan: 'ROLE_TWO', deliveryState, compact: 'completed', compactionBeforeAcceptance: true },
      { text: '/native inspect', plan: 'ROLE_TWO', deliveryState },
      { text: 'unaccepted', plan: 'ROLE_TWO', deliveryState, accepted: false },
      { text: 'retry', plan: 'ROLE_TWO', deliveryState },
      { text: 'unchanged', plan: 'ROLE_TWO', deliveryState },
    ], nativePlans, undefined, undefined, 'native-session')).toEqual([
      `${supersedingPlan('ROLE_TWO')}\n\nresumed`, '/native inspect',
      `${supersedingPlan('ROLE_TWO')}\n\nunaccepted`, `${supersedingPlan('ROLE_TWO')}\n\nretry`, 'unchanged',
    ]);
    expect(nativePlans).toEqual([]);
  });

  it('supersedes retained startup instructions after resuming a startup-only agent without a process-local native marker', async () => {
    const deliveryState = { startupInstructionsSupported: true };
    const nativePlans: string[] = [];
    expect(await dispatchPlans([
      { text: 'resumed', plan: 'ROLE_ONE', deliveryState },
      { text: 'changed', plan: 'ROLE_TWO', deliveryState },
      { text: 'unchanged', plan: 'ROLE_TWO', deliveryState },
    ], nativePlans, undefined, undefined, 'native-session')).toEqual([
      `${supersedingPlan('ROLE_ONE')}\n\nresumed`, `${supersedingPlan('ROLE_TWO')}\n\nchanged`, 'unchanged',
    ]);
    expect(nativePlans).toEqual([]);
  });

  it('re-delivers a startup-only agent revision until provider acceptance, even when its text returns to the startup plan', async () => {
    const deliveryState = { startupInstructionsSupported: true };
    expect(await dispatchPlans([
      { text: 'first', plan: 'ROLE_ONE', deliveryState },
      { text: 'unaccepted change', plan: 'ROLE_TWO', deliveryState, accepted: false },
      { text: 'retry change', plan: 'ROLE_TWO', deliveryState },
      { text: 'return to original', plan: 'ROLE_ONE', deliveryState },
      { text: 'unchanged', plan: 'ROLE_ONE', deliveryState },
    ], [], 'ROLE_ONE')).toEqual(['first',
      `${supersedingPlan('ROLE_TWO')}\n\nunaccepted change`,
      `${supersedingPlan('ROLE_TWO')}\n\nretry change`,
      `${supersedingPlan('ROLE_ONE')}\n\nreturn to original`, 'unchanged']);
  });

  it('uses the producer marker on native resume, including a revision change with identical text', async () => {
    const marker = { v: 1 as const, id: 'happier.coding_session_plan', revision: 9 };
    const deliveryState = { marker, startupInstructionsSupported: true, revisionChanges: 'resume' as const };
    const nativeMarkers: AgentSessionStartupInstructionsMarkerV1[] = [];
    expect(await dispatchPlans([
      { text: 'first', plan: 'ROLE', deliveryState },
      { text: 'new revision', plan: 'ROLE', deliveryState: { ...deliveryState, marker: { ...marker, revision: 12 } } },
    ], [], undefined, nativeMarkers)).toEqual(['first', 'new revision']);
    expect(nativeMarkers).toEqual([marker, { ...marker, revision: 12 }]);
  });

  it('delivers changed plans, including Launch Profile text, and omits unchanged accepted plans', async () => {
    const first = 'ROLE_ONE\nLAUNCH_PROFILE_APPEND';
    const next = 'ROLE_TWO\nLAUNCH_PROFILE_APPEND';
    expect(await dispatchPlans([
      { text: 'first', plan: first }, { text: 'unchanged', plan: first },
      { text: 'changed', plan: next }, { text: 'unchanged again', plan: next },
    ])).toEqual([`${first}\n\nfirst`, 'unchanged', `${next}\n\nchanged`, 'unchanged again']);
  });

  it('re-delivers the full plan only after completed canonical automatic compaction', async () => {
    const plan = 'ROLE\nLAUNCH_PROFILE_APPEND';
    expect(await dispatchPlans([
      { text: 'first', plan, compact: 'started' }, { text: 'still retained', plan, compact: 'completed' },
      { text: 'after compaction', plan }, { text: 'unchanged', plan },
    ])).toEqual([`${plan}\n\nfirst`, 'still retained', `${plan}\n\nafter compaction`, 'unchanged']);
  });

  it('does not settle delivery on preparation or provider-send completion', async () => {
    expect(await dispatchPlans([
      { text: 'unaccepted', plan: 'ROLE', accepted: false },
      { text: 'retry', plan: 'ROLE' }, { text: 'accepted already', plan: 'ROLE' },
    ])).toEqual(['ROLE\n\nunaccepted', 'ROLE\n\nretry', 'accepted already']);
  });

  it('does not let late acceptance erase a completed-compaction re-delivery', async () => {
    expect(await dispatchPlans([
      { text: 'compacting', plan: 'ROLE', compact: 'completed', compactionBeforeAcceptance: true },
      { text: 'after compaction', plan: 'ROLE' }, { text: 'retained', plan: 'ROLE' },
    ])).toEqual(['ROLE\n\ncompacting', 'ROLE\n\nafter compaction', 'retained']);
  });

  it('uses the canonical plan marker revision even when the rendered text is unchanged', async () => {
    const marker: AgentSessionStartupInstructionsMarkerV1 = { v: 1, id: 'coding.session-plan', revision: 1 };
    expect(await dispatchPlans([
      { text: 'first', plan: 'ROLE', deliveryState: { marker, startupInstructionsSupported: false } },
      { text: 'new revision', plan: 'ROLE', deliveryState: { marker: { ...marker, revision: 2 }, startupInstructionsSupported: false } },
    ])).toEqual(['ROLE\n\nfirst', 'ROLE\n\nnew revision']);
  });

  it('keeps native commands verbatim and carries pending changed plans to the next normal turn', async () => {
    expect(await dispatchPlans([
      { text: '/native first', plan: 'ROLE_ONE' }, { text: 'normal', plan: 'ROLE_ONE' },
      { text: '/native after change', plan: 'ROLE_TWO' }, { text: 'changed normal', plan: 'ROLE_TWO' },
    ])).toEqual(['/native first', 'ROLE_ONE\n\nnormal', '/native after change', 'ROLE_TWO\n\nchanged normal']);
  });

  it('skips the prefix only for the exact catalog-supported provider-delivered native plan marker', async () => {
    const marker: AgentSessionStartupInstructionsMarkerV1 = { v: 1, id: 'coding.session-plan', revision: 2 };
    expect(await dispatchPlans([
      { text: 'capability alone', plan: 'ROLE', deliveryState: { marker, startupInstructionsSupported: true } },
      { text: 'native accepted', plan: 'ROLE', deliveryState: { marker, startupInstructionsSupported: true, nativeDeliveredMarker: marker } },
      { text: 'new revision pending', plan: 'ROLE_CHANGED', deliveryState: {
        marker: { ...marker, revision: 3 }, startupInstructionsSupported: true, nativeDeliveredMarker: marker,
      } },
    ])).toEqual(['ROLE\n\ncapability alone', 'native accepted', `${supersedingPlan('ROLE_CHANGED')}\n\nnew revision pending`]);
  });
});
