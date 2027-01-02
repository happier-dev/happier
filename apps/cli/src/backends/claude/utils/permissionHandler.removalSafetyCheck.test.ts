import { once } from 'node:events';
import { PassThrough } from 'node:stream';
import { accountSettingsParse } from '@happier-dev/protocol';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

import type { EnhancedMode } from '../loop';
import { Query } from '../sdk/query';
import { PermissionHandler, type ClaudeRemotePermissionOptions } from './permissionHandler';
import { createPermissionHandlerSessionStub } from './permissionHandler.testkit';

const yolo: EnhancedMode = { permissionMode: 'yolo' };

// Recorded from Claude Code 2.1.358 `can_use_tool` requests in bypassPermissions mode.
const possiblyEmptyVariable =
  'Dangerous rm operation on possibly-empty variable path: $S/$v/.cache in `rm -rf $S/$v/.cache` '
  + '(rewrite it as "${S:?}"/"${v:?}"/.cache or use a literal path)';
const recordedReasons = [
  possiblyEmptyVariable,
  'Dangerous rm operation on critical path: /example',
  'Dangerous rmdir operation on critical path: /example',
  'Dangerous rm operation on statically-unresolvable target: command substitution output',
  "Dangerous rm operation on 'a/*': Claude Code can't follow the directory changes in this command, so it can't tell what that would remove",
];
// `mkdir -p g/a && cd g && rm -rf a/*`: Claude reports one result per subcommand.
const compoundRemoval = {
  permission_suggestions: [],
  decision_reason: recordedReasons[4],
  decision_reason_type: 'subcommandResults',
  classifier_approvable: false,
  suppress_always_allow_rule: true,
};
// `whoami; rm -rf /example` while the user has an ask rule for `whoami`.
const removalWithAskRule = {
  permission_suggestions: [],
  decision_reason: recordedReasons[1],
  decision_reason_type: 'safetyCheck',
  matched_ask_rule: { source: 'userSettings', tool_name: 'Bash', rule_content: 'whoami:*' },
  classifier_approvable: false,
  suppress_always_allow_rule: true,
};
// `rm -rf /example` while a PreToolUse hook also answers `ask`.
const removalWithHookAsk = {
  permission_suggestions: [],
  decision_reason: recordedReasons[1],
  decision_reason_type: 'safetyCheck',
  hook_asked: true,
  hook_ask_reason: 'Team asks first',
  classifier_approvable: false,
  suppress_always_allow_rule: true,
};
// Present in the same Claude Code build for commands it cannot fully parse.
const unverifiableReasons = [
  'This command could not be checked for dangerous rm operations: the shell may read it differently than it was parsed. This requires explicit approval.',
  'This command could not be fully checked for dangerous rm operations: not all of its nested commands or function substitutions could be analyzed. This requires explicit approval.',
  'Checking this command took too long, and it may remove files. This requires explicit approval.',
];

describe('Claude PermissionHandler - removal safety check', () => {
  const controllers: AbortController[] = [];

  afterEach(() => {
    for (const controller of controllers.splice(0)) controller.abort();
    resetActiveAccountSettingsSnapshotForTests();
  });

  function setPolicy(policy: 'ask' | 'deny' | 'allow_once') {
    setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({ claudeYoloRemovalSafetyPolicy: policy }),
      settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [],
    });
  }

  function setup(name: string, policy?: 'ask' | 'deny' | 'allow_once') {
    const { session, client } = createPermissionHandlerSessionStub(name);
    if (policy) setPolicy(policy);
    const handler = new PermissionHandler(session);
    const request = (
      mode: EnhancedMode,
      options: Partial<ClaudeRemotePermissionOptions>,
      toolName = 'Bash',
    ) => {
      const controller = new AbortController();
      controllers.push(controller);
      const decision = handler.handleToolCall(toolName, { command: 'rm -rf $S/$v/.cache' }, mode, {
        signal: controller.signal,
        toolUseId: 'toolu_removal',
        nativePrompt: true,
        ...options,
      });
      decision.catch(() => {});
      return decision;
    };
    return { client, handler, request };
  }

  it.each([...recordedReasons, ...unverifiableReasons])('returns the reason to Claude instead of waiting in YOLO: %s', async (decisionReason) => {
    const { client, request } = setup('removal-yolo', 'deny');

    const decision = request(yolo, { decisionReason, removalSafetyCheck: true });

    expect(client.agentState.requests).toEqual({});
    await expect(decision).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining(decisionReason),
    });
  });

  describe('stream-json runner', () => {
    function sendRequest(name: string, request: Record<string, unknown>, policy?: 'ask' | 'deny' | 'allow_once') {
      const { client, handler } = setup(name, policy);
      const stdin = new PassThrough();
      const stdout = new PassThrough();
      // Same callback wiring as claudeRemote.
      new Query(stdin, stdout, Promise.resolve(), (toolName, input, options) =>
        handler.handleToolCall(toolName, input, yolo, { ...options, nativePrompt: true }));
      stdout.write(`${JSON.stringify({
        type: 'control_request',
        request_id: 'request-removal',
        request: {
          subtype: 'can_use_tool',
          tool_name: 'Bash',
          input: { command: 'rm -rf $S/$v/.cache' },
          tool_use_id: 'toolu_removal',
          ...request,
        },
      })}\n`);
      return { client, stdin, stdout };
    }

    it('returns the denial to Claude for its own removal check', async () => {
      const { client, stdin, stdout } = sendRequest('removal-stream-json', {
        permission_suggestions: [],
        decision_reason: possiblyEmptyVariable,
        decision_reason_type: 'safetyCheck',
        suppress_always_allow_rule: true,
      }, 'deny');

      const [line] = await once(stdin, 'data');

      expect(JSON.parse(String(line))).toMatchObject({
        response: {
          request_id: 'request-removal',
          response: { behavior: 'deny', message: expect.stringContaining(possiblyEmptyVariable) },
        },
      });
      expect(client.agentState.requests).toEqual({});
      stdout.end();
    });

    it.each([
      ['a compound command', compoundRemoval],
      ['a command that also matches an ask rule', removalWithAskRule],
    ])('returns the denial to Claude for %s', async (_label, request) => {
      const { client, stdin, stdout } = sendRequest('removal-stream-json-compound', request, 'deny');

      const [line] = await once(stdin, 'data');

      expect(JSON.parse(String(line))).toMatchObject({
        response: { response: { behavior: 'deny', message: expect.stringContaining(request.decision_reason) } },
      });
      expect(client.agentState.requests).toEqual({});
      stdout.end();
    });

    it.each([
      // Claude does not report an ask rule that another subcommand matched.
      ['automatic approval of a compound command', 'allow_once', compoundRemoval],
      ['automatic approval when an ask rule also matched', 'allow_once', removalWithAskRule],
      ['automatic approval when a hook also asked', 'allow_once', removalWithHookAsk],
      ['a compound result without a safety check', 'deny', { ...compoundRemoval, classifier_approvable: undefined }],
    ] as const)('asks the user for %s', async (_label, policy, request) => {
      const { client, stdin, stdout } = sendRequest('removal-stream-json-compound-ask', request, policy);

      await vi.waitFor(() => expect(client.agentState.requests).toHaveProperty('toolu_removal'));
      expect(stdin.readableLength).toBe(0);
      stdout.end();
    });

    it('returns opt-in approval for the current tool use without recording a rule', async () => {
      const { client, stdin, stdout } = sendRequest('removal-stream-json-allow', {
        decision_reason: possiblyEmptyVariable,
        decision_reason_type: 'safetyCheck',
        suppress_always_allow_rule: true,
      }, 'allow_once');

      const [line] = await once(stdin, 'data');
      expect(JSON.parse(String(line)).response.response).toEqual({
        behavior: 'allow',
        updatedInput: { command: 'rm -rf $S/$v/.cache' },
      });
      expect(client.agentState.requests).toEqual({});
      expect(client.agentState.completedRequests).toEqual({});
      stdout.end();
    });

    it.each([
      ['the default policy', undefined, 'safetyCheck', false, possiblyEmptyVariable],
      ['a hook reason collision', 'allow_once', 'hook', false, possiblyEmptyVariable],
      ['a rule reason collision', 'allow_once', 'rule', false, possiblyEmptyVariable],
      ['an untyped reason', 'allow_once', undefined, false, possiblyEmptyVariable],
      ['an explicit interaction marker', 'allow_once', 'safetyCheck', true, possiblyEmptyVariable],
      ['another safety check', 'allow_once', 'safetyCheck', false, 'A different safety check'],
    ] as const)('asks the user for %s', async (_label, policy, source, requiresInteraction, decisionReason) => {
      const { client, stdin, stdout } = sendRequest('removal-stream-json-ask', {
        decision_reason: decisionReason,
        decision_reason_type: source,
        decision_reason_hook_event: 'PreToolUse',
        requires_user_interaction: requiresInteraction,
      }, policy);

      await vi.waitFor(() => expect(client.agentState.requests).toMatchObject({
        toolu_removal: { promptDescription: decisionReason },
      }));
      expect(stdin.readableLength).toBe(0);
      stdout.end();
    });
  });

  it('uses the current account preference for new requests while an existing prompt stays pending', async () => {
    const { client, request } = setup('removal-live-preference', 'ask');
    const removal = { decisionReason: possiblyEmptyVariable, removalSafetyCheck: true } as const;

    void request(yolo, removal);
    expect(client.agentState.requests).toHaveProperty('toolu_removal');
    setPolicy('allow_once');
    let existingSettled = false;
    void request(yolo, removal).then(() => { existingSettled = true; }, () => {});
    const next = request(yolo, { ...removal, toolUseId: 'toolu_new_removal' });
    expect(client.agentState.requests).not.toHaveProperty('toolu_new_removal');
    await expect(next).resolves.toMatchObject({ behavior: 'allow' });
    expect(existingSettled).toBe(false);
  });

  it('uses the live YOLO choice when the turn still carries the default mode', async () => {
    const { client, handler, request } = setup('removal-live-yolo', 'deny');
    handler.admitPromptPermissionMode('yolo');

    const decision = request({ permissionMode: 'default' }, { decisionReason: possiblyEmptyVariable, removalSafetyCheck: true });

    expect(client.agentState.requests).toEqual({});
    await expect(decision).resolves.toMatchObject({ behavior: 'deny' });
  });

  it.each<EnhancedMode>([
    { permissionMode: 'default' },
    { permissionMode: 'safe-yolo' },
    { permissionMode: 'yolo', agentModeId: 'plan' },
  ])('still asks the user outside YOLO: %o', (mode) => {
    const { client, request } = setup('removal-other-modes', 'allow_once');

    void request(mode, { decisionReason: possiblyEmptyVariable, removalSafetyCheck: true });

    expect(client.agentState.requests).toHaveProperty('toolu_removal');
  });

  it.each([
    ['a tool that requires a person', 'mcp__records__publish', undefined],
    ['a hook that asks about removals in its own words', 'Bash', 'Team policy: ask before any dangerous rm operation'],
  ])('still asks the user in YOLO for %s', (_name, toolName, decisionReason) => {
    const { client, request } = setup('removal-yolo-other-prompts');

    void request(yolo, { decisionReason, requireExplicitApproval: true }, toolName);

    expect(client.agentState.requests).toHaveProperty('toolu_removal');
  });
});
