import { describe, expect, it } from 'vitest';
import { z } from 'zod/mini';
import { isRuntimeActionIdV1 } from './actionIds.js';

// Source transformation belongs to collection, not the operation's test deadline.
let catalog: typeof import('./actionSpecs.js') | undefined;
let initializationError: unknown;
try {
  catalog = await import('./actionSpecs.js');
} catch (error) {
  initializationError = error;
}

describe('Session control catalog initialization', () => {
  it('places capability edits at Account metadata and connected-account binding at the Session owner', async () => {
    expect(initializationError).toBeUndefined();
    if (!catalog) throw new Error('The Action catalog did not initialize');
    const capabilities = catalog.getActionSpec('session.capabilities.set');
    expect(capabilities.executionPlacement).toBe('account');
    expect(capabilities.surfaces).toMatchObject({ ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: true });
    const connected = catalog.getActionSpec('session.connected_services_auth.set');
    expect(connected.executionPlacement).toBe('session');
    expect(connected.surfaces).toMatchObject({ ui: true, voice: false, agent: true, mcp: true, cli: true, rpc: false });
  });

  it.each([
    ['session.message.send', { sessionId: 's', message: 'hello' }, true],
    ['session.delete', { sessionId: 's' }, true],
    ['session.history.get', { sessionId: 's' }, true],
    ['execution.run.list', { sessionId: 's' }, true],
    // A detached Run or detached Review names no Session; the same Action with a sessionId does.
    // An Ask is decided on the Machine that asked; Home decides whether the person's sign-in may go there.
    ['approval.request.decide', { artifactId: 'a', decision: 'approve' }, false],
    ['execution.run.start', { intent: 'delegate' }, false],
    ['execution.run.start', { intent: 'delegate', sessionId: 's' }, true],
    ['review.start', { target: { kind: 'detached' }, cwd: '/repo', scope: 'repository', instructions: 'Review.', reviewers: [{ kind: 'engine', engineId: 'claude' }] }, false],
    ['review.start', { sessionId: 's', cwd: '/repo', scope: 'repository', instructions: 'Review.', reviewers: [{ kind: 'engine', engineId: 'claude' }] }, true],
    ['session.spawn_new', { directory: { kind: 'managed' } }, false],
    ['machines.terminal.open', { machineId: 'm', sessionId: 's' }, false],
    ['projects.script.run', { script: 'test' }, false],
    ['devices.simulator.screenshot.capture', { sessionId: 's' }, false],
  ] as const)('decides whether %s with %j is about a Session (%s)', (actionId, input, about) => {
    if (!catalog) throw new Error('The Action catalog did not initialize');
    expect(catalog.isActionAboutSessionV1({ actionId, input, target: { kind: 'machine', machineId: 'm' } })).toBe(about);
    expect(catalog.isActionAboutSessionV1({ actionId, input, target: { kind: 'session', sessionId: 's' } })).toBe(
      !actionId.startsWith('devices.'));
  });

  it('classifies a comparison as a direct Machine Review only when requested from the App', () => {
    if (!catalog) throw new Error('The Action catalog did not initialize');
    const request = {
      actionId: 'review.tryIt.compare.start',
      input: { reviewId: 'review', machineId: 'm', cwd: '/repo' },
      target: { kind: 'machine', machineId: 'm' },
      caller: { kind: 'host' },
      surface: 'ui',
    } as const;
    const classify = catalog.readDirectMachineRunOrReviewKindV1;
    expect(classify(request)).toBe('detached');
    expect(classify({ ...request, surface: 'cli' })).toBeUndefined();
    expect(classify({ ...request, caller: { kind: 'session' } })).toBeUndefined();
    expect(classify({ ...request, target: { kind: 'session', sessionId: 's' } })).toBeUndefined();
  });

  const asked = { accessClass: 'full', credential: 'account', authority: 'present_user', caller: { kind: 'host' }, surface: 'ui' } as const;
  it.each([
    ['a person in the App', {}, true],
    ['a person in a CLI with an Account sign-in', { surface: 'cli' }, true],
    ['a person in their terminal', { credential: 'terminal', surface: 'cli', caller: undefined }, true],
    ['a terminal at the App surface', { credential: 'terminal', surface: 'ui' }, true],
    ['a Restricted Machine', { accessClass: 'restricted' }, false],
    ['a Home that gives no answer', { accessClass: undefined }, false],
    ['an API key', { credential: 'api_token' }, false],
    ['no known sign-in', { credential: undefined }, false],
    ['a request that names no authority', { authority: undefined }, false],
    ['a background program', { authority: 'account_automation' }, false],
    ['an Agent', { surface: 'agent' }, false],
    ['a Session', { caller: { kind: 'session' } }, false],
    ['a Workflow', { caller: { kind: 'workflowRun' } }, false],
    ['a scheduled start', { caller: { kind: 'workflowRun' }, authority: 'account_automation' }, false],
    ['a webhook', { surface: 'api', authority: 'account_automation' }, false],
    ['a plugin', { caller: { kind: 'plugin' }, surface: 'plugin' }, false],
    ['the Voice agent', { surface: 'voice' }, false],
  ] as const)('lets only a person sign in for Reviews, Runs or deleting their Session on a Machine with full access (%s)', (_who, change, allowed) => {
    if (!catalog) throw new Error('The Action catalog did not initialize');
    const { bringsPersonSignInToFullMachineV1 } = catalog;
    const request = { ...asked, ...change };
    const attachedReview = { sessionId: 's', scope: 'repository', changeType: 'uncommitted', instructions: 'Review.',
      reviewers: [{ kind: 'engine', engineId: 'codex' }] };
    expect(bringsPersonSignInToFullMachineV1({ ...request, actionId: 'review.start', input: attachedReview }))
      .toBe(allowed && (request.credential === 'account' || request.credential === 'terminal' && request.surface === 'cli'));
    expect(bringsPersonSignInToFullMachineV1({ ...request, actionId: 'review.tryIt.compare.start',
      input: { reviewId: 'review', machineId: 'm', cwd: '/repo' } }))
      .toBe(allowed && request.credential === 'account' && request.surface === 'ui');
    for (const [actionId, input] of [['session.delete', { sessionId: 's' }], ['execution.run.start', { sessionId: 's', intent: 'review' }],
      ['execution.run.start', { sessionId: 's', intent: 'delegate', childSelection: 'agentDefault' }],
      ['execution.run.start', { sessionId: 's', intent: 'delegate', backendTarget: { kind: 'configuredAcpBackend', backendId: 'mine' } }],
      ['execution.run.start', { sessionId: 's', intent: 'delegate', connectedServices: { v: 2, bindingsByServiceId: { 'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' } } } }], ['review.new_round', { sessionId: 's', runId: 'r' }],
      ['execution.run.ensure', { sessionId: 's', runId: 'r', resume: true }],
      ['execution.run.send', { sessionId: 's', runId: 'r', resume: true }]] as const) {
      expect(bringsPersonSignInToFullMachineV1({ ...request, actionId, input }), actionId).toBe(allowed);
    }
    // No other Action about a Session, whoever asks.
    for (const [actionId, input] of [['execution.run.start', { sessionId: 's', intent: 'delegate', backendTarget: { kind: 'builtInAgent', agentId: 'codex' } }],
      ['execution.run.action', { sessionId: 's', runId: 'r', actionId: 'review.new_round' }], ['session.fork', { sessionId: 's' }],
      ['execution.run.ensure', { sessionId: 's', runId: 'r' }], ['session.delete', { machineId: 'm', runId: 'r' }]] as const) {
      expect(bringsPersonSignInToFullMachineV1({ ...request, actionId, input }), actionId).toBe(false);
    }
  });

  it('needs a decision here before another Machine Action that takes a sessionId can carry the sign-in', () => {
    if (!catalog) throw new Error('The Action catalog did not initialize');
    const { isActionAboutSessionV1, listActionSpecs } = catalog;
    const namesSession = (schema: unknown): boolean => {
      if (!schema || typeof schema !== 'object') return false;
      const { properties, anyOf, oneOf, allOf } = schema as Partial<Record<'properties' | 'anyOf' | 'oneOf' | 'allOf', unknown>>;
      return Boolean(properties && typeof properties === 'object' && 'sessionId' in properties)
        || [anyOf, oneOf, allOf].some(branches => Array.isArray(branches) && branches.some(namesSession));
    };
    const carriesSignIn = listActionSpecs().filter(spec => spec.executionPlacement === 'machine' && !isRuntimeActionIdV1(spec.id)
      && namesSession(z.toJSONSchema(spec.inputSchema, { io: 'input', unrepresentable: 'any' }))
      && !isActionAboutSessionV1({ actionId: spec.id, input: { sessionId: 's' }, target: { kind: 'machine', machineId: 'm' } }));
    // Work on the Machine, the Project or the Account that can mention a Session. The person is told before it goes.
    // An Action that acts on the Session itself doesn't belong here: give it a Session target or placement instead.
    expect(carriesSignIn.map(spec => spec.id).sort()).toEqual([
      'action.operations.list',
      'bugreport.collectDiagnostics',
      'connectedServices.quota.reset',
      'machines.guard.idleStop.keepRunning',
      'machines.guard.sessionCeiling.set',
      'machines.managed.credentials.install',
      'machines.processes.list',
      'machines.terminal.open',
      'machines.terminal.restart',
      'memory.get_window',
      'providers.binding.status',
      'scm.diffSummary.draftPullRequest',
      'scm.diffSummary.generate',
      'scm.diffSummary.reviewed.mark',
      'scm.diffSummary.reviewed.unmark',
    ]);
  });
});
