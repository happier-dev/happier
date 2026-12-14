import { expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import type { AgentSessionRuntimeContext } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntime, AgentSessionRuntimeEvent } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentSessionRuntimeEventSchema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { readSessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { createAuggieAgentRuntime } from '../../../../../../../packages/plugins/auggie/src/agent/runtime/factory';
import { createCodexAgentRuntime } from '../../../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { createCursorAgentRuntime } from '../../../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { createGrokAgentRuntime } from '../../../../../../../packages/plugins/grok/src/agent/runtime/factory';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createPublicAcpSession, type PublicAcpComposerDependencies } from '@/agent/acp/runtime/publicSession/createPublicAcpSession';
import { withTempDir } from '@/testkit/fs/tempDir';
import type { ApiSessionClient } from '@/api/session/sessionClient';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createVoiceSessionContextLease } from './testkit/nativeSessionContext';
import { projectRuntimeTranscriptEvent } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import { createNativeAgentSessionExecutionRunHostRuntime, createNativeAgentSessionInteractionHostRuntime,
  type NativeAgentSessionContextLeaseFactory } from './nativeAgentExecutionRun';

// Daemon HTTP and the Agent runtime are external boundaries; host admission,
// the SDK Run adapter and delivered-skill identity projection remain real.
const usageBoundary = vi.hoisted(() => ({ requests: [] as unknown[] }));
vi.mock('@/daemon/controlClient', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  recordDaemonSkillUse: async (request: unknown) => { usageBoundary.requests.push(request); },
}));

it.each(['finite', 'retained'] as const)('records only the acknowledged %s Run delivery without a token-usage consumer', async kind => {
  const account = { accountId: 'run-account', serverHttpBaseUrl: 'https://run-home.example' };
  for (const delivery of ['acknowledged', 'refused', 'absent', 'index'] as const) {
    usageBoundary.requests = [];
    const skillObservationEffects: Promise<unknown>[] = [];
    const messages: unknown[] = [];
    const skills = { pluginRoot: '/private/run', skillsRoot: '/private/run/skills', nativeDisables: [],
      items: [{ skillId: 'library:child-review', name: 'child-review', digest: `sha256:${'a'.repeat(64)}`, directory: '/private/run/skills/child-review' }] };
    let publishEvent: ((event: AgentSessionRuntimeEvent) => void) | undefined;
    let runtimeSessionId = '';
    let sequence = 0;
    const runtime: AgentRuntime = { sessions: { async open(request) {
      runtimeSessionId = request.sessionId;
      expect(request.skills).toEqual(delivery === 'acknowledged' || delivery === 'refused' ? skills : undefined);
      return {
        ...(delivery === 'refused' ? { skillsDelivered: false } : {}),
        watch(listener) { publishEvent = listener; return { dispose() { publishEvent = undefined; } }; },
        async send(input) {
          const emit = (event: unknown) => publishEvent?.(AgentSessionRuntimeEventSchema.parse({
            ...event as object, sequence: ++sequence, sessionId: runtimeSessionId, emittedAtMs: sequence,
          }));
          emit({ kind: 'input-accepted', inputIds: input.inputIds, delivery: input.delivery });
          emit({ kind: 'turn-start', turnId: input.delivery.turnId, startedBy: 'host' });
          emit({ kind: 'skill-usage', turnId: input.delivery.turnId, skills: [
            { name: 'happier:child-review' },
            { name: 'child-review', path: '/private/run/skills/child-review/SKILL.md' },
            { name: 'happier:parent-review' },
            { name: 'child-review', path: '/native/child-review/SKILL.md' },
          ] });
          emit({ kind: 'turn-complete', turnId: input.delivery.turnId });
          // A terminal turn no longer supplies evidence authority.
          emit({ kind: 'skill-usage', turnId: input.delivery.turnId, skills: [{ name: 'happier:child-review' }] });
          return { status: 'admitted' as const };
        },
        async dispose() {},
      };
    } } };
    const createSessionContext: NativeAgentSessionContextLeaseFactory = ({ services, signal }) => {
      const lease = createVoiceSessionContextLease({ services, signal, async dispose() {} });
      return { ...lease, context: { ...lease.context, session: { ...lease.context.session, id: 'child-runtime-session' } },
        ...(delivery === 'acknowledged' || delivery === 'refused' ? { skills } : {}),
        ...(delivery === 'index' ? { skillIndex: 'Use skills.read for child-review' } : {}),
        ...(delivery === 'acknowledged' || delivery === 'refused' ? {
          // The current Session Run tool binding supplies this real transcript
          // projection, rather than an account field on the context lease.
          observeSkillUse: async (event: Extract<AgentSessionRuntimeEvent, { kind: 'skill-usage' }>) => {
            const effect = projectRuntimeTranscriptEvent({ session: { sessionId: 'child-runtime-session' },
              event, skillDelivery: skills, usageAccount: account });
            skillObservationEffects.push(effect);
            await effect;
          },
        } : {}),
      };
    };
    const common = { runtime, createSessionContext,
      lease: { pluginId: 'acme.run', pluginVersion: '1.0.0', agentId: 'acme.run/default', localAgentId: 'default',
        occurrenceId: `${kind}-${delivery}`, isCurrent: () => true },
      options: { cwd: '/repo', runId: 'child-run', scope: 'session_owned' as const, backendId: 'acme.run/default',
        permissionMode: 'read_only', start: { intent: 'review' as const, runClass: kind === 'finite' ? 'bounded' as const : 'long_lived' as const,
          retentionPolicy: 'resumable' as const } },
    };
    const host = kind === 'finite' ? createNativeAgentSessionExecutionRunHostRuntime({ ...common, supportsResume: false })
      : createNativeAgentSessionInteractionHostRuntime({ ...common,
        sessionCapabilities: { open: ['create'], delivery: ['newTurn'], cancel: false } });
    const unsubscribeMessages = host.subscribeMessages(message => { messages.push(message); });
    try {
      await host.provisionRuntime();
      await host.deliverInput('child-run', { text: 'Use the child skill' });
      await host.waitForTurnCompletion?.();
      await Promise.all(skillObservationEffects);
      expect(usageBoundary.requests).toEqual(delivery === 'acknowledged'
        ? [{ skillIds: ['library:child-review'], account }] : []);
      expect(messages).not.toContainEqual(expect.objectContaining({ type: 'skill-usage' }));
    } finally { unsubscribeMessages?.(); await host.dispose(); }
  }
});

const acpSkillLaunchAgents = [
  { agentId: 'auggie', toolId: 'auggie-cli', toolKind: 'systemTool', createRuntime: createAuggieAgentRuntime, expectsDelivery: true },
  { agentId: 'codex', toolId: 'codex-acp', toolKind: 'managedDependency', createRuntime: createCodexAgentRuntime, expectsDelivery: false },
  { agentId: 'cursor', toolId: 'cursor-agent', toolKind: 'systemTool', createRuntime: createCursorAgentRuntime, expectsDelivery: true },
  { agentId: 'grok', toolId: 'grok-cli', toolKind: 'systemTool', createRuntime: createGrokAgentRuntime, expectsDelivery: true },
] as const;

it.each(acpSkillLaunchAgents)('reports actual $agentId ACP skill delivery on Session open and Session-owned Runs', async ({
  agentId, toolId, toolKind, createRuntime, expectsDelivery,
}) => {
  await withTempDir('happier-run-acp-skills-', async directory => {
    const script = writeAcpTestAgentScript({ dir: directory, fileName: 'agent.mjs', source: String.raw`
      import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { createInterface } from 'node:readline';
      const observationPath = process.argv[2];
      const argv = process.argv.slice(3);
      writeFileSync(observationPath, JSON.stringify(argv) + '\n');
      const flag = argv.indexOf('--plugin-dir');
      const pluginRoot = flag === -1 ? null : argv[flag + 1];
      let reopened = false;
      const lines = createInterface({ input: process.stdin });
      for await (const line of lines) {
        const request = JSON.parse(line);
        if (request.id === undefined) continue;
        let result = {};
        if (request.method === 'initialize') result = { protocolVersion: 1,
          agentCapabilities: { loadSession: true }, authMethods: [{ id: 'cached_token', name: 'Cached token' }] };
        if (request.method === 'session/new') result = { sessionId: 'native-session' };
        if (request.method === 'session/load') {
          reopened = true;
          result = { sessionId: request.params.sessionId };
        }
        if (request.method === 'session/prompt') {
          const prompt = request.params.prompt.find(block => block.type === 'text').text;
          const skill = pluginRoot ? readFileSync(join(pluginRoot, 'skills', 'child-review', 'SKILL.md'), 'utf8') : null;
          appendFileSync(observationPath, JSON.stringify({ sessionId: request.params.sessionId, reopened, prompt, skill }) + '\n');
          process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: {
            sessionId: request.params.sessionId,
            update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Child review finished.' } },
          } }) + '\n');
          result = { stopReason: 'end_turn' };
        }
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\n');
      }
    ` });
    const pluginRoot = join(directory, 'private-plugin');
    const skillsRoot = join(pluginRoot, 'skills');
    const skillDirectory = join(skillsRoot, 'child-review');
    await mkdir(skillDirectory, { recursive: true });
    await mkdir(join(pluginRoot, '.claude-plugin'), { recursive: true });
    await writeFile(join(pluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'happier' }));
    const skillText = '---\nname: child-review\ndescription: Review a child workspace\n---\nReview the changes.\n';
    await writeFile(join(skillDirectory, 'SKILL.md'), skillText);
    const skills = { pluginRoot, skillsRoot, nativeDisables: [], items: [{
      skillId: 'child-review', name: 'child-review', digest: 'sha256:review', directory: skillDirectory,
    }] };
    const reopenedPluginRoot = join(directory, 'reopened-plugin');
    const reopenedSkillsRoot = join(reopenedPluginRoot, 'skills');
    const reopenedSkillDirectory = join(reopenedSkillsRoot, 'child-review');
    const reopenedSkillText = skillText.replace('Review the changes.', 'Review the latest changes.');
    await mkdir(reopenedSkillDirectory, { recursive: true });
    await mkdir(join(reopenedPluginRoot, '.claude-plugin'), { recursive: true });
    await writeFile(join(reopenedPluginRoot, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'happier' }));
    await writeFile(join(reopenedSkillDirectory, 'SKILL.md'), reopenedSkillText);
    const reopenedSkills = { ...skills, pluginRoot: reopenedPluginRoot, skillsRoot: reopenedSkillsRoot,
      items: [{ ...skills.items[0]!, digest: 'sha256:review-new', directory: reopenedSkillDirectory }] };
    const pluginId = `happier.agent.${agentId}`;
    const configuration = { mode: { value: null, updatedAtMs: 0 }, model: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: 'read-only' as const, updatedAtMs: 0 }, options: {} };
    const env = { HAPPIER_CODEX_BACKEND_MODE: 'acp', CURSOR_API_KEY: 'fixture-cursor-key' };
    const unavailable = createUnavailablePluginServices();
    const baseServices = { ...unavailable, settings: { ...unavailable.settings,
      forScope(scope: Parameters<typeof unavailable.settings.forScope>[0]) {
        return { ...unavailable.settings.forScope(scope), async get() { return null; } };
      },
    } };
    const openResults: Array<{ scope: string; withSkills: boolean; skillsDelivered?: boolean; notices: unknown[] }> = [];
    for (const scope of ['session', 'finite', 'retained'] as const) {
      for (const withSkills of [false, true]) {
        const argvPath = join(directory, `${scope}-${withSkills}.jsonl`);
        const reopenedPath = join(directory, `${scope}-${withSkills}-reopened.jsonl`);
        let launchObservationPath = argvPath;
        const events: unknown[] = [];
        const controller = new AbortController();
        // The native executable and committed Session event are genuine external boundaries.
        const dependencies: PublicAcpComposerDependencies = {
          pluginId, agentId, signal: controller.signal, isCurrent: () => true,
          systemTools: { async resolve(request) {
            expect(request.toolId).toBe(toolId);
            expect(toolKind).toBe('systemTool');
            return { toolId: request.toolId, launch: { kind: 'binary', executablePath: process.execPath, args: [script, launchObservationPath] } };
          } },
          managedDependencies: { async resolve(request) {
            expect(toolKind).toBe('managedDependency');
            expect(request.dependencyId).toBe(toolId);
            return { command: process.execPath, args: [script, launchObservationPath], env: {}, release() {} };
          } },
          interactions: { async request() { throw new Error('Unexpected interaction'); } },
          media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
          models: { bind: () => ({ dispose() {} }) }, modes: { bind: () => ({ dispose() {} }) },
        };
        const runtime = await createRuntime({ plugin: { id: pluginId, version: '0.0.0' }, agent: { id: agentId }, signal: controller.signal });
        const createSessionContext: NativeAgentSessionContextLeaseFactory = ({ services, signal }) => {
          const exec = createStablePluginExecService({
            signal, isOccurrenceCurrent: () => !signal.aborted, inheritedEnvironment: {},
            async resolveExecutable() { throw new Error('Unexpected executable resolution'); },
            async resolvePath() { return directory; },
          });
          const lease = createVoiceSessionContextLease({ services: { ...services, exec, settings: baseServices.settings },
            signal, dispose: async () => undefined });
          const context: AgentSessionRuntimeContext = { ...lease.context, protocols: { ...lease.context.protocols,
            acp: { ...lease.context.protocols.acp,
              open: (request, options) => createPublicAcpSession(request, options, dependencies) },
          } };
          return { ...lease, context, ...(withSkills ? {
            skills: launchObservationPath === reopenedPath ? reopenedSkills : skills,
          } : {}),
            capabilityNoticeSession: { enqueueSessionEventCommitted: async (event: Parameters<ApiSessionClient['enqueueSessionEventCommitted']>[0]) => {
              events.push(event); return { persisted: true as const, delivered: false as const };
            } },
          };
        };
        let skillsDelivered: boolean | undefined;
        if (scope === 'session') {
          const sessions = runtime.sessions;
          if (!sessions) throw new Error('Expected bundled Session runtime');
          const sessionContext = await createSessionContext({ services: baseServices, signal: controller.signal, readSessionRuntime: () => null });
          try {
            const session = await sessions.open({ kind: 'create', sessionId: 'initial-session', cwd: directory,
              configuration, launchEnvironment: { values: env, unset: [] }, ...(withSkills ? { skills } : {}) }, sessionContext.context);
            try { skillsDelivered = session.skillsDelivered; }
            finally { await session.dispose(); }
          } finally { await sessionContext.dispose(); controller.abort(); }
        } else {
          const common = {
            runtime, generationSignal: controller.signal,
            lease: { pluginId, pluginVersion: '1.0.0', agentId, localAgentId: agentId,
              occurrenceId: `${agentId}-acp-${scope}`, isCurrent: () => true },
            options: { cwd: directory, runId: `child-${scope}`, scope: 'session_owned' as const, backendId: agentId,
              permissionMode: 'read_only', configuration, isolation: { env },
              start: { intent: 'review' as const, runClass: scope === 'finite' ? 'bounded' as const : 'long_lived' as const,
                retentionPolicy: 'resumable' as const } },
            createSessionContext,
          };
          const openRetainedHost = () => createNativeAgentSessionInteractionHostRuntime({ ...common,
            sessionCapabilities: { open: ['create', 'resume'], delivery: ['newTurn'], cancel: true } });
          const host = scope === 'finite'
            ? createNativeAgentSessionExecutionRunHostRuntime({ ...common, supportsResume: true }) : openRetainedHost();
          let checkpoint: string | null = null;
          try {
            try {
              const { runtimeId } = await host.provisionRuntime({ initialPrompt: 'Review child workspace' });
              await host.waitForTurnCompletion?.();
              if (scope === 'retained') {
                await expect(host.deliverInput(runtimeId, { text: 'Review the next change' })).resolves.toMatchObject({ status: 'admitted' });
                await host.waitForTurnCompletion?.();
                checkpoint = host.readProviderSessionId?.() ?? null;
              }
            } finally { await host.dispose(); }
            if (scope === 'retained') {
              if (!checkpoint) throw new Error('Expected the retained Run to publish its provider checkpoint.');
              launchObservationPath = reopenedPath;
              const reopened = openRetainedHost();
              try {
                const { runtimeId } = await reopened.provisionRuntime({ resumeRuntimeId: checkpoint });
                await expect(reopened.deliverInput(runtimeId, { text: 'Review after reopening' })).resolves.toMatchObject({ status: 'admitted' });
                await reopened.waitForTurnCompletion?.();
              } finally { await reopened.dispose(); }
              const [, ...turns] = (await readFile(reopenedPath, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
              expect(turns).toEqual([{ sessionId: checkpoint, reopened: true, prompt: 'Review after reopening',
                skill: expectsDelivery && withSkills ? reopenedSkillText : null }]);
            }
          } finally { controller.abort(); }
        }
        const [argv, ...turns] = (await readFile(argvPath, 'utf8')).trimEnd().split('\n').map(line => JSON.parse(line));
        if (expectsDelivery && withSkills) {
          const flag = argv.indexOf('--plugin-dir');
          expect(flag).toBeGreaterThanOrEqual(0);
          expect(argv[flag + 1]).toBe(pluginRoot);
        } else {
          expect(argv).not.toContain('--plugin-dir');
          expect(argv).not.toContain(pluginRoot);
        }
        if (scope === 'retained') {
          expect(turns).toEqual(['Review child workspace', 'Review the next change'].map(prompt => ({
            sessionId: 'native-session', reopened: false, prompt, skill: expectsDelivery && withSkills ? skillText : null,
          })));
        }
        openResults.push({ scope, withSkills, ...(skillsDelivered === undefined ? {} : { skillsDelivered }), notices: events.map(readSessionCapabilityNoticeV1) });
      }
    }
    expect(openResults).toEqual([
      { scope: 'session', withSkills: false, notices: [] },
      { scope: 'session', withSkills: true, skillsDelivered: expectsDelivery, notices: [] },
      ...(['finite', 'retained'] as const).flatMap(scope => [
        { scope, withSkills: false, notices: [] },
        { scope, withSkills: true, notices: expectsDelivery ? [] : Array.from({ length: scope === 'retained' ? 2 : 1 }, () => ({ v: 1, items: [{
          kind: 'skill', name: 'child-review', itemId: 'child-review', code: 'skills_unavailable', detail: 'launch_path_unsupported',
        }] })) },
      ]),
    ]);
  });
});
