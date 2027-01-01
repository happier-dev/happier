import { readAcpSessionModeIntentFromMetadata } from '@happier-dev/agents/session/state/metadataReaders';
import { expect, it, vi } from 'vitest';

import { withCodexAcpEngine } from './acp';
import { withCodexEngine } from './codex';
import { openSession, startRun } from './host';

it.each(['Session', 'Run'] as const)('starts a new read-only Codex %s on a transport that can enforce the ceiling', surface =>
  withCodexEngine(async engine => {
    const selection = { ...engine, configOptions: { codexBackendMode: 'acp' }, workspaceWrites: 'deny' } as const;
    const conversation = surface === 'Session'
      ? await openSession(selection, 'Summarize this workspace.', undefined, undefined, undefined, 'yolo')
      : await startRun(selection, 'Summarize this workspace.', { permissionMode: 'yolo' });
    let reopened;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      const [thread] = engine.vendor.permissionRequests('thread/start');
      const [turn] = engine.vendor.permissionRequests('turn/start');
      expect(thread?.permissions ?? thread?.sandbox).toMatch(/^:?read-only$/);
      expect(turn?.permissions ?? (turn?.sandboxPolicy as { type?: string } | undefined)?.type).toMatch(/^(?::read-only|readOnly)$/);
      await engine.vendor.say('Here is the summary.');
      await engine.vendor.finishTurn();
      expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      if (surface === 'Run') {
        reopened = await conversation.reopen('Continue reading.');
        await vi.waitFor(() => expect(engine.vendor.prompts[1]?.resumed).toBe(engine.vendor.prompts[0]?.conversation));
        const [resume] = engine.vendor.permissionRequests('thread/resume');
        const [, followUp] = engine.vendor.permissionRequests('turn/start');
        expect(resume?.permissions ?? resume?.sandbox).toMatch(/^:?read-only$/);
        expect(followUp?.permissions ?? (followUp?.sandboxPolicy as { type?: string } | undefined)?.type)
          .toMatch(/^(?::read-only|readOnly)$/);
        await engine.vendor.say('Here is the follow-up.');
        await engine.vendor.finishTurn();
        expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
      }
    } finally {
      await (reopened ?? conversation).dispose();
    }
  }));

it('reopens an ordinary retained Codex ACP Run on its existing vendor conversation', () =>
  withCodexAcpEngine(async engine => {
    const selection = { ...engine, configOptions: { codexBackendMode: 'acp' } } as const;
    const run = await startRun(selection, 'Start here.');
    let reopened;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.say('Done.');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      reopened = await run.reopen('Continue here.');
      await vi.waitFor(() => expect(engine.vendor.prompts[1]?.resumed).toBe(engine.vendor.prompts[0]?.conversation));
      await engine.vendor.say('Continued.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await (reopened ?? run).dispose();
    }
  }));

const helperConfigRefusal = { code: -32600,
  message: 'failed to load configuration: data did not match any variant of untagged enum FeatureToml\nin `features.multi_agent_v2`' };
const permissionRefusal = { code: -32602, message: 'unknown field `permissions`' };
const modernHelperConfig = {
  'features.multi_agent': false,
  'features.multi_agent_v2.enabled': true,
  'features.multi_agent_v2.disable_native_tools': true,
};
const legacyHelperConfig = { 'features.multi_agent': false, 'features.multi_agent_v2.enabled': false, 'agents.enabled': false };
const planModeFixture = {
  threadStartModel: 'gpt-5.4',
  threadResumeModel: 'gpt-5.4',
  reportResumedCollaborationMode: true,
};


it.each(['accepts both', 'accepts modern with a prerelease version', 'refuses helper config only', 'refuses config first', 'refuses permissions first'] as const)(
  'enters Plan from Full access and delivers one read-only turn when Codex %s',
  scenario => {
    const acceptsModern = scenario.startsWith('accepts');
    return withCodexEngine(async engine => {
      const session = await openSession({ ...engine, model: '', effort: null }, 'Inspect this workspace.', undefined, undefined, undefined, 'yolo');
      const planInput = 'Plan the next change.';
      const planReply = 'Here is the proposed plan.';
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
        await engine.vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        await session.chooseMode('plan');
        await session.send(planInput);
        await vi.waitFor(() => expect(engine.vendor.prompts.at(-1)).toMatchObject({
          text: expect.stringContaining(planInput), mode: 'plan', readOnlyWorkspace: true,
          resumed: engine.vendor.prompts[0]?.conversation, conversation: engine.vendor.prompts[0]?.conversation,
        }), { timeout: 5_000 });
        const opens = engine.vendor.permissionRequests('thread/resume');
        expect(opens).toHaveLength(acceptsModern ? 1 : scenario === 'refuses helper config only' ? 2 : 3);
        expect(opens[0]?.config).toMatchObject(modernHelperConfig);
        const accepted = opens.at(-1);
        expect(accepted?.config).toMatchObject(acceptsModern ? modernHelperConfig : legacyHelperConfig);
        if (!acceptsModern) {
          expect(accepted?.config).not.toHaveProperty(['features.multi_agent_v2.disable_native_tools']);
        }
        expect(accepted?.permissions ?? accepted?.sandbox).toMatch(/^:?read-only$/);
        await engine.vendor.say(planReply);
        await engine.vendor.finishTurn();
        expect(await session.outcome()).toMatchObject({ status: 'completed' });
        expect(engine.vendor.prompts.filter(prompt => prompt.text.includes(planInput))).toHaveLength(1);
        expect(session.shown().split(planReply)).toHaveLength(2);
      } finally {
        await session.dispose();
      }
    }, undefined, undefined, false, {
      ...planModeFixture,
      nativeVersion: acceptsModern
        ? scenario === 'accepts both' ? '0.177.3' : '0.177.3-alpha.1'
        : '0.162.1',
      threadOpenFailure(params) {
        if (acceptsModern) return undefined;
        const config = params.config as Record<string, unknown> | undefined;
        const permissions = params.permissions === ':read-only' && scenario !== 'refuses helper config only';
        if (permissions && scenario === 'refuses permissions first') return permissionRefusal;
        if (config?.['features.multi_agent_v2.disable_native_tools'] === true) return helperConfigRefusal;
        return permissions ? permissionRefusal : undefined;
      },
    });
  },
);

it('starts and reopens a read-only Run when Codex refuses the newer helper config', () =>
  withCodexEngine(async engine => {
    const run = await startRun({ ...engine, workspaceWrites: 'deny' }, 'Summarize this workspace.', { permissionMode: 'yolo' });
    let reopened;
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts[0]).toMatchObject({ readOnlyWorkspace: true }));
      await engine.vendor.say('Here is the summary.');
      await engine.vendor.finishTurn();
      expect(await run.outcome()).toMatchObject({ status: 'completed' });
      reopened = await run.reopen('Continue reading.');
      await vi.waitFor(() => expect(engine.vendor.prompts[1]).toMatchObject({
        text: expect.stringContaining('Continue reading.'), resumed: engine.vendor.prompts[0]?.conversation, readOnlyWorkspace: true,
      }));
      for (const method of ['thread/start', 'thread/resume']) {
        const requests = engine.vendor.permissionRequests(method);
        expect(requests).toHaveLength(2);
        expect(requests[0]?.config).toMatchObject(modernHelperConfig);
        expect(requests[1]?.config).toMatchObject(legacyHelperConfig);
        expect(requests[1]?.config).not.toHaveProperty(['features.multi_agent_v2.disable_native_tools']);
      }
      await engine.vendor.say('Here is the follow-up.');
      await engine.vendor.finishTurn();
      expect(await reopened.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await (reopened ?? run).dispose();
    }
  }, undefined, undefined, false, {
    nativeVersion: '0.162.1',
    threadOpenFailure(params) {
      const config = params.config as Record<string, unknown> | undefined;
      return config?.['features.multi_agent_v2.disable_native_tools'] === true ? helperConfigRefusal : undefined;
    },
  }));

it.each(['both config forms', 'unrelated configuration', 'the modern form before 0.145'] as const)(
  'fails closed when Codex refuses %s',
  scenario => withCodexEngine(async engine => {
    const session = await openSession({ ...engine, model: '', effort: null }, 'Inspect this workspace.', undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
      expect(engine.vendor.prompts[0]?.readOnlyWorkspace).toBe(false);
      await session.chooseMode('plan');
      for (const text of ['Plan the change.', 'Plan the change.', 'Plan the next change.']) {
        const previousOutcomes = session.readOutcomes().length;
        const previousOpens = engine.vendor.permissionRequests('thread/resume').length;
        await session.send(text);
        // Observe an escaped prompt immediately, even when Codex is still waiting for its reply.
        await vi.waitFor(() => expect(
          session.readOutcomes().length > previousOutcomes || engine.vendor.prompts.length > 1,
        ).toBe(true));
        expect(engine.vendor.prompts).toHaveLength(1);
        expect(await session.outcome()).toMatchObject({ status: 'failed' });
        const opens = engine.vendor.permissionRequests('thread/resume').slice(previousOpens);
        expect(opens).toHaveLength(scenario === 'both config forms' ? 2 : 1);
        expect(opens[0]?.config).toMatchObject(modernHelperConfig);
        if (scenario === 'both config forms') expect(opens[1]?.config).toMatchObject(legacyHelperConfig);
      }
      expect(readAcpSessionModeIntentFromMetadata(session.readMetadata())?.modeId).toBe('plan');
    } finally {
      await session.dispose();
    }
  }, undefined, undefined, false, {
    ...planModeFixture,
    nativeVersion: scenario === 'the modern form before 0.145' ? '0.144.0' : '0.162.1',
    threadOpenFailure(params) {
      const config = params.config as Record<string, unknown> | undefined;
      if (config?.['features.multi_agent'] !== false) return undefined;
      return scenario !== 'unrelated configuration' ? helperConfigRefusal
        : { code: -32600, message: 'failed to load configuration: another field is invalid' };
    },
  }),
);
