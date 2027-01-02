// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { bindPluginUiNewSessionPostCreateActionV1, PluginUiOpenNewSessionRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import { TriageSourceDescriptorV1Schema } from '@happier-dev/triage-protocol/v1';
import { executeInternalTaskAction, type AccountJsonKvRow } from '@happier-dev/protocol/todos/todoActionOperationsV1';
import { createPluginTestkit, createPluginUiActionControlTestHost, createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, Text } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { administerTriageAction, readTriageActionsForSurface } from '../../actions/actionsCatalog.js';
import {
  TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1,
  TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1,
  TriageAdministerActionInputV1Schema,
} from '../../actions/actionsCatalogProtocol.js';
import { buildTriageEntryAttachmentPresentation } from '../../composer/mutationPlan.js';
import { createExternalTaskSource, externalTaskSourceFixture } from '../../corpus/testkit/externalTaskSource.test-support.js';
import { createTestkitCorpusCollections } from '../../corpus/testkit/corpusCollections.test-support.js';
import { toCorpusStoredValue } from '../../corpus/collections/rowCodec.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../corpus/collections/ids.js';
import { createTriageLinkEntryToSessionActionHandler } from '../../actions/sessionLinks.js';
import { TriageLinkEntryToSessionInputV1Schema } from '../../actions/sessionLinksProtocol.js';
import type { TriageDataActionContext } from '../../actions/dataContext.js';
import { createTriageEntrySessionStartController, planTriageEntryTaskTakeV1, type TriageStartHostV1 } from '../../sessions/entrySessionStartController.js';
import type { TriageActionV1 } from '../../settings/actions.js';
import { readTriageContributedActionDeclarationsV1, TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1 } from '../../settings/actions.js';
import { createTestkitAccountKv } from '../../settings/testkit/accountKv.test-support.js';
import { TriageActionsEditor } from './ActionsEditor.js';
import { useTriageActions } from './useTriageActions.js';
import { useTriageLaunchProfiles } from './useLaunchProfiles.js';
import { useTriagePromptInvocations } from './usePromptInvocations.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mounted: PluginUiTestkit[] = [];
const hostControls = new WeakMap<PluginUiTestkit, ReturnType<typeof createPluginUiActionControlTestHost>>();
const pendingPresses = new Set<Promise<void>>();
const editorSurface = defineUiSurface(() => <TriageActionsEditor actions={useTriageActions()} />);

async function mountEditor(
  contributed?: ReturnType<typeof readTriageContributedActionDeclarationsV1>,
  beforeRead?: () => void,
  notify?: () => void,
) {
  const account = createTestkitAccountKv();
  const deps = { catalog: account.catalog(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1), mintActionId: () => 'custom-action', contributed };
  let release!: () => void;
  let settlement: 'apply' | 'fail' = 'apply';
  const pending = new Promise<void>((resolve) => { release = resolve; });
  const controls = createPluginUiActionControlTestHost(async ({ input }) => {
    await pending;
    if (settlement === 'fail') return { ok: false, errorCode: 'target_unavailable', error: 'Account transport unavailable' };
    return { ok: true, result: await administerTriageAction(TriageAdministerActionInputV1Schema.parse(input), deps) };
  });
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({
      identity: { instanceId: 'fixture-editor-continuity', mountNonce: 'fixture-editor-continuity' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: editorSurface,
      surfaceContext: createSurfaceContextFixture({}),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        actionControl: controls.handler,
        notify,
        // Only the Action transport and Account KV boundaries are replaced;
        // the hook, command parser, catalog mutation and revision CAS stay real.
        executeAction: async ({ action, input }) => {
          const actionId = typeof action === 'string' ? action : action.localId;
          if (actionId === TRIAGE_READ_ACTIONS_ACTION_LOCAL_ID_V1) {
            beforeRead?.();
            return await readTriageActionsForSurface({ v: 1 }, deps);
          }
          if (actionId === TRIAGE_ADMINISTER_ACTION_ACTION_LOCAL_ID_V1) {
            throw new Error('Person writes must reach the host control, never raw executeAction');
          }
          throw new Error('Unrelated catalog is unavailable');
        },
      },
    });
  });
  mounted.push(fixture);
  hostControls.set(fixture, controls);
  await act(async () => { await Promise.resolve(); });
  return {
    fixture,
    account,
    async settle(outcome: 'apply' | 'fail' = 'apply') {
      settlement = outcome;
      await act(async () => { release(); await pending; await Promise.all(pendingPresses); });
    },
    async read() { return await readTriageActionsForSurface({ v: 1 }, deps); },
  };
}

async function press(fixture: PluginUiTestkit, name: string) {
  await act(async () => {
    const host = hostControls.get(fixture);
    if (name === 'Save' || name === 'Restore') {
      expect(host?.presentation(name), 'A person write requires a host-rendered control').toBeDefined();
      const pending = host!.press(name);
      pendingPresses.add(pending);
      void pending.finally(() => pendingPresses.delete(pending));
      await Promise.resolve();
      return;
    }
    const controls = await fixture.getAllByRole('button');
    // Item includes its description in the accessible name, while standalone
    // Save/Cancel controls carry only their label.
    const control = controls.find((candidate) => candidate.name === name)
      ?? controls.find((candidate) => candidate.name?.startsWith(name));
    expect(control, JSON.stringify(controls.map((candidate) => candidate.name))).toBeDefined();
    await fixture.press(control!);
  });
}

function nameField(): HTMLInputElement | null {
  return document.querySelector<HTMLInputElement>('input[aria-label="Name"]');
}

async function typeName(value: string) {
  const field = nameField();
  expect(field).not.toBeNull();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(nameField()?.value).toBe(value);
}

async function toggleTakesTask() {
  const control = document.querySelector<HTMLElement>('[role="switch"][aria-label="Takes the task"]');
  if (control === null) throw new Error('Missing Takes the task switch');
  await act(async () => {
    control.focus();
    control.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  });
}

afterEach(async () => {
  for (const fixture of mounted.splice(0)) await act(async () => { await fixture.dispose(); });
});

it('recovers the open Actions editor after a failed catalog read', async () => {
  let unavailable = true;
  const notify = vi.fn();
  const { fixture } = await mountEditor(undefined, () => {
    if (unavailable) throw new PluginError({ code: 'plugin_account_storage_unavailable', retryable: true });
  }, notify);
  const failure = 'Happier cannot reach your account right now, so actions cannot be changed.';
  await expect(fixture.getByText(failure)).resolves.toBeDefined();
  expect((await fixture.getByRole('button', { name: 'Add an action' })).state?.disabled).toBe(true);
  await press(fixture, 'Retry');
  await expect(fixture.getByText(failure)).resolves.toBeDefined();
  expect(notify).not.toHaveBeenCalled();
  unavailable = false;
  await press(fixture, 'Retry');
  await expect(fixture.queryByText(failure)).resolves.toBeUndefined();
  expect((await fixture.getByRole('button', { name: 'Add an action' })).state?.disabled).not.toBe(true);
});

describe('action editor draft settlement', () => {
  it('keeps the Prompt Library catalog uncovered and retains the host read refusal', async () => {
    const code = 'plugin_action_generation_retired';
    const requestId = 'prompt-catalog-request';
    const unavailable = {
      invocations: [],
      coverage: null,
      failure: { codes: [code], requestId },
    } satisfies ReturnType<typeof useTriagePromptInvocations>;
    const executeAction = vi.fn(async () => {
      throw new PluginError({ code, details: { requestId } });
    });
    const surface = defineUiSurface(() => <Text value={JSON.stringify(useTriagePromptInvocations())} />);
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: 'prompt-catalog-unavailable', mountNonce: 'prompt-catalog-unavailable' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface,
      surfaceContext: createSurfaceContextFixture({ requesterExecutionReady: true }),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { executeAction },
    });
    mounted.push(fixture);
    expect(executeAction).toHaveBeenCalled();
    await expect(fixture.getByText(JSON.stringify(unavailable))).resolves.toBeDefined();
  });

  it.each([false, true])('reacquires editor catalogs only under admitted requester custody and fences late old results (initially admitted: %s)', async (initiallyAdmitted) => {
    const calls: Array<Readonly<{ action: string; signal: AbortSignal | undefined }>> = [];
    const held: Array<() => void> = [];
    let current = false;
    const result = (action: string, label: string) => action === 'sessions.spawn.profiles.list'
      ? { coverage: 'complete', items: [{ id: 'profile', name: label }] }
      : { coverage: 'complete', items: [{ id: 'prompt', token: '/prompt', title: label, allowArgs: false, availableIn: 'global' }] };
    const surface = defineUiSurface(() => {
      const profiles = useTriageLaunchProfiles();
      const invocations = useTriagePromptInvocations();
      return <Text value={[...profiles.profiles.map(profile => profile.name),
        ...invocations.invocations.map(invocation => invocation.title)].join('|')} />;
    });
    const context = createSurfaceContextFixture({ requesterExecutionReady: initiallyAdmitted,
      machineConnectionPending: true, machineExecutionReady: false });
    const fixture = await createPluginUiTestkit({
      identity: { instanceId: `catalog-custody-${initiallyAdmitted}`, mountNonce: `catalog-custody-${initiallyAdmitted}` },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface, surfaceContext: context,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: { executeAction: async ({ action, signal }) => {
        const actionId = String(action);
        calls.push({ action: actionId, signal });
        if (current) return result(actionId, 'current');
        return await new Promise<ReturnType<typeof result>>(resolve => { held.push(() => resolve(result(actionId, 'old'))); });
      } },
    });
    mounted.push(fixture);
    try {
      if (!initiallyAdmitted) {
        expect(calls).toHaveLength(0);
        await act(async () => { await fixture.updateSurface({ ...context, requesterExecutionReady: true }); });
      }
      expect(calls).toHaveLength(2);
      await act(async () => { await fixture.updateSurface({ ...context, requesterExecutionReady: false }); });
      expect(calls).toHaveLength(2);
      current = true;
      await act(async () => { await fixture.updateSurface({ ...context, requesterExecutionReady: true }); });
      await expect(fixture.getByText('current|current')).resolves.toBeDefined();
      expect(calls).toHaveLength(4);
      expect(calls.slice(0, 2).every(call => call.signal?.aborted)).toBe(true);
      await act(async () => { for (const finish of held) finish(); });
      await expect(fixture.getByText('current|current')).resolves.toBeDefined();
      await expect(fixture.queryByText('old|old')).resolves.toBeUndefined();
    } finally { for (const finish of held) finish(); }
  });

  it('persists an explicit Take choice for a new action and shows it when reopened', async () => {
    const editor = await mountEditor();
    await press(editor.fixture, 'Add an action');
    await typeName('Own issue button');
    const toggle = () => document.querySelector<HTMLElement>('[role="switch"][aria-label="Takes the task"]');
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await toggleTakesTask();
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await press(editor.fixture, 'Save');
    await editor.settle();
    expect((await editor.read()).actions.find(action => action.actionId === 'custom-action'))
      .toMatchObject({ takesTask: true });
    await press(editor.fixture, 'Own issue button');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await press(editor.fixture, 'Cancel');
    await press(editor.fixture, 'Review');
    expect(toggle()).toBeNull();
  });

  it('runs the saved public fixture button for the requesting Account, taking before work', async () => {
    const { entryRef, source } = externalTaskSourceFixture;
    const contributionId = 'repair-issue';
    const actionId = `${source.pluginId}/${contributionId}`;
    const declaration = {
      label: 'Repair issue', appliesTo: ['issue'], workspaceMode: 'reference_only',
      launchMode: 'review', instruction: 'Repair the issue.',
    };
    const editor = await mountEditor(readTriageContributedActionDeclarationsV1([
      { contributor: { pluginId: source.pluginId, contributionId }, descriptor: { ...declaration, takesTask: true } },
      { contributor: { pluginId: source.pluginId, contributionId: 'view-issue' },
        descriptor: { ...declaration, label: 'View issue' } },
    ]));
    const read = async () => {
      const { actions } = await editor.read();
      const action = actions.find(item => item.actionId === actionId);
      if (action === undefined) throw new Error('Public fixture button is absent');
      return { actions, action };
    };
    const request = { entryRef, workflowSubject: 'issue' as const,
      presentation: buildTriageEntryAttachmentPresentation({ entryRef, title: 'The public issue', scopeLabel: 'Issues' }) };
    await press(editor.fixture, declaration.label);
    const toggle = () => document.querySelector<HTMLElement>('[role="switch"][aria-label="Takes the task"]');
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await toggleTakesTask();
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await press(editor.fixture, 'Save');
    await editor.settle();
    expect((await read()).action.takesTask).toBe(false);
    await press(editor.fixture, declaration.label);
    expect(toggle()?.getAttribute('aria-checked')).toBe('false');
    await toggleTakesTask();
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    await press(editor.fixture, 'Save');
    await editor.settle();
    await press(editor.fixture, declaration.label);
    expect(toggle()?.getAttribute('aria-checked')).toBe('true');
    const { actions, action } = await read();
    const unmarked = actions.find(item => item.actionId === `${source.pluginId}/view-issue`);
    const review = actions.find(item => item.target.kind === 'reviewStart');
    if (!unmarked || !review) throw new Error('Expected the link-only actions');
    expect(planTriageEntryTaskTakeV1(review, { ...request, workflowSubject: 'pullRequest' })).toBeUndefined();

    const external = createExternalTaskSource();
    const installerId = 'plugin-installer';
    const installingMachine = 'installer-machine';
    const sourceHost = await createPluginTestkit({ manifest: external.definition.manifest, module: external.definition,
      resolveCurrentPluginMaterializationRef: () => ({ machineId: installingMachine, materializationId: 'source-installation', pluginId: source.pluginId }),
    });
    const descriptor = TriageSourceDescriptorV1Schema.parse(external.definition.manifest.contributes?.targetedPluginContributions
      ?.find(item => item.id === source.localId)?.descriptor);
    const requesterScope = { serverId: 'home', accountId: 'button-requester' };
    const tables = new Map([[requesterScope.accountId, new Map<string, AccountJsonKvRow>()], [installerId, new Map<string, AccountJsonKvRow>()]]);
    const requesterRows = tables.get(requesterScope.accountId)!;
    const corpus = createTestkitCorpusCollections();
    corpus.control.sourceInstances.seed(toCorpusStoredValue({
      instanceTag: 'a'.repeat(43), sourceQualifiedId: `${source.pluginId}/${source.localId}`,
      lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active, configuredAtMs: 1, configured: external.configured,
    }));
    const launch = async (savedAction: TriageActionV1, sessionId: string, accountId = requesterScope.accountId) => {
      let seed: ReturnType<typeof PluginUiOpenNewSessionRequestV1Schema.parse> | undefined;
      // The synthetic New Session host captures the real controller's authoring request.
      const controller = createTriageEntrySessionStartController({
        version: () => ({ methods: ['openNewSession'] }),
        openNewSession: async (input: unknown) => { seed = PluginUiOpenNewSessionRequestV1Schema.parse(input); },
      } as unknown as TriageStartHostV1);
      try {
        controller.getSnapshot().start({ ...request, action: savedAction,
          display: { locator: externalTaskSourceFixture.initialTask.locator, scopeLabel: 'Issues' },
          sourceInstance: external.configured.instance, resolvedReferences: { status: 'resolved' },
        });
        await controller.waitForSettled();
      } finally { controller.dispose(); }
      const intent = seed?.postCreateAction;
      if (!intent) throw new Error('Missing New Session link request');
      const binding = bindPluginUiNewSessionPostCreateActionV1(intent, sessionId, declaration.instruction);
      const scope = { ...requesterScope, accountId };
      // The host stamps the caller and routes its own storage and Action transports.
      const context = {
        requestId: sessionId, signal: new AbortController().signal, accountScope: scope,
        services: {
          storage: { account: { collection: ({ id }: { id: string }) =>
            id === 'source-instances' ? corpus.collections.sourceInstances : corpus.collections.sessionLinks } },
          targetedContributions: { observeForSelf: () => ({
            readCurrent: async () => ({ contributions: [{ descriptor,
              contributor: { pluginId: source.pluginId, contributionId: source.localId }, operations: { get: 'get' } }] }),
            dispose() {},
          }) },
          actions: {
            executeAdmittedTargetedOperation: async (operation: string, input: JsonValue) =>
              sourceHost.invokeAction(operation, input, { surface: 'agent', requesterAccount: { accountId },
                chosenMachine: { machineId: installingMachine, installationId: 'source-installation' } }),
            execute: async (actionId: unknown, input: unknown) => {
              if (actionId !== 'tasks.internal.create') throw new Error('Unexpected host Action');
              if (scope.accountId !== requesterScope.accountId) throw new PluginError({ code: 'permission_denied', effectAttempted: false });
              const rows = tables.get(scope.accountId)!;
              return executeInternalTaskAction({ actionId, input, scope, requireCurrent() {}, createId: () => 'button-task',
                port: {
                  read: async key => rows.get(key) ?? { value: null, version: -1 },
                  list: async () => [...rows.values()],
                  mutate: async mutations => ({ success: true, results: mutations.map(({ key, value, version }) => {
                    expect(rows.get(key)?.version ?? -1).toBe(version);
                    rows.set(key, { key, value, version: version + 1 });
                    return { key, version: version + 1 };
                  }) }),
                },
              });
            },
          },
        },
      } as unknown as TriageDataActionContext;
      return createTriageLinkEntryToSessionActionHandler()(TriageLinkEntryToSessionInputV1Schema.parse(binding.input), context);
    };
    try {
      await expect(launch(unmarked, 'view')).resolves.toEqual({ v: 1, status: 'linked' });
      await expect(launch(action, 'refused', installerId)).rejects.toMatchObject({ code: 'permission_denied' });
      expect(requesterRows.size).toBe(0);
      await expect(launch(action, 'work')).resolves.toMatchObject({ status: 'linked',
        taskClaim: { task: { taskId: 'button-task', ownerAccountId: requesterScope.accountId } } });
      expect([...requesterRows.keys()].filter(key => key !== 'todo.index')).toEqual(['todo.button-task']);
      expect(requesterRows.get('todo.button-task')?.value).toMatchObject({ state: 'started', attemptBinding: { sessionId: 'work' } });
      expect(tables.get(installerId)?.size).toBe(0);
    } finally { await sourceHost.dispose(); }
  });

  it('keeps the subject and workspace fixed for a code review action', async () => {
    const editor = await mountEditor();
    await press(editor.fixture, 'Review');
    const field = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
    expect(field('Offer it on: Pull requests')?.getAttribute('aria-disabled')).toBe('true');
    expect(field('It needs: A prepared review worktree')?.getAttribute('aria-disabled')).toBe('true');
    await press(editor.fixture, 'Save');
    await editor.settle();
    expect((await editor.read()).actions.find(action => action.actionId === 'review')).toMatchObject({
      appliesTo: ['pullRequest'], workspaceMode: 'pull_request', target: { kind: 'reviewStart' },
    });
    expect(nameField()).toBeNull();
  });

  it('keeps newer update input and saves it against the acknowledged revision', async () => {
    const editor = await mountEditor();
    await press(editor.fixture, 'Ask');
    await typeName('Submitted name');
    await press(editor.fixture, 'Save');
    await typeName('Newer name');
    await editor.settle();

    expect(nameField()?.value).toBe('Newer name');
    expect((await editor.read()).actions.find((action) => action.actionId === 'ask')?.label).toBe('Submitted name');
    expect(hostControls.get(editor.fixture)?.presentation('Save')?.disabled).not.toBe(true);
    await press(editor.fixture, 'Save');
    expect((await editor.read()).actions.find((action) => action.actionId === 'ask')?.label).toBe('Newer name');
    expect(nameField()).toBeNull();
  });

  it('keeps newer create input until the person explicitly cancels it', async () => {
    const editor = await mountEditor();
    await press(editor.fixture, 'Add an action');
    await typeName('Submitted creation');
    await press(editor.fixture, 'Save');
    await typeName('Next creation');
    await editor.settle();

    expect(nameField()?.value).toBe('Next creation');
    expect((await editor.read()).actions.find((action) => action.actionId === 'custom-action')?.label).toBe('Submitted creation');
    await press(editor.fixture, 'Cancel');
    await press(editor.fixture, 'Add an action');
    expect(nameField()?.value).toBe('');
  });

  it('does not restore a cancelled pending draft or clear a reopened editor', async () => {
    const editor = await mountEditor();
    await press(editor.fixture, 'Ask');
    await typeName('Submitted name');
    await press(editor.fixture, 'Save');
    await press(editor.fixture, 'Cancel');
    expect(nameField()).toBeNull();
    await editor.settle();
    expect(nameField()).toBeNull();
    await press(editor.fixture, 'Submitted name');
    expect(nameField()?.value).toBe('Submitted name');
    await typeName('Reopened name');
    await press(editor.fixture, 'Cancel');
    await press(editor.fixture, 'Submitted name');
    expect(nameField()?.value).toBe('Submitted name');
  });

  it.each(['conflict', 'fail'] as const)('retains exact newer input after %s', async (outcome) => {
    const editor = await mountEditor();
    await press(editor.fixture, 'Ask');
    await typeName('Submitted name');
    await press(editor.fixture, 'Save');
    await typeName('  Newer unsaved name  ');
    if (outcome === 'conflict') {
      editor.account.seed(TRIAGE_ACTIONS_ACCOUNT_KV_KEY_V1, { v: 1, actions: [] });
    }
    await editor.settle(outcome === 'fail' ? 'fail' : 'apply');

    expect(nameField()?.value).toBe('  Newer unsaved name  ');
    expect((await editor.read()).actions.find((action) => action.actionId === 'ask')?.label).toBe('Ask');
    expect(hostControls.get(editor.fixture)?.presentation('Save')?.disabled).toBe(true);
    const staleNotice = await editor.fixture.queryByText('Actions changed while this draft was open. Reload or reapply it before saving.');
    expect(staleNotice !== undefined).toBe(outcome === 'conflict');
    if (outcome === 'fail') {
      await press(editor.fixture, 'Retry');
      expect(nameField()?.value).toBe('  Newer unsaved name  ');
      expect(hostControls.get(editor.fixture)?.presentation('Save')?.disabled).toBe(false);
    }
  });
});
