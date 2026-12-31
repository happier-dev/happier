import { afterEach, describe, expect, it } from 'vitest';

import type { EnhancedMode } from '../loop';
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
  });

  function setup(name: string) {
    const { session, client } = createPermissionHandlerSessionStub(name);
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
    const { client, request } = setup('removal-yolo');

    const decision = request(yolo, { decisionReason });

    expect(client.agentState.requests).toEqual({});
    await expect(decision).resolves.toMatchObject({
      behavior: 'deny',
      message: expect.stringContaining(decisionReason),
    });
  });

  it('answers the legacy runner request that is marked for explicit approval', async () => {
    const { client, request } = setup('removal-yolo-legacy');

    const decision = request(yolo, { decisionReason: possiblyEmptyVariable, requireExplicitApproval: true });

    expect(client.agentState.requests).toEqual({});
    await expect(decision).resolves.toMatchObject({ behavior: 'deny' });
  });

  it('uses the live YOLO choice when the turn still carries the default mode', async () => {
    const { client, handler, request } = setup('removal-live-yolo');
    handler.admitPromptPermissionMode('yolo');

    const decision = request({ permissionMode: 'default' }, { decisionReason: possiblyEmptyVariable });

    expect(client.agentState.requests).toEqual({});
    await expect(decision).resolves.toMatchObject({ behavior: 'deny' });
  });

  it.each<EnhancedMode>([
    { permissionMode: 'default' },
    { permissionMode: 'safe-yolo' },
    { permissionMode: 'yolo', agentModeId: 'plan' },
  ])('still asks the user outside YOLO: %o', (mode) => {
    const { client, request } = setup('removal-other-modes');

    void request(mode, { decisionReason: possiblyEmptyVariable });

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
