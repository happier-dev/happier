import { describe, expect, it, vi } from 'vitest';
import type { McpServerToolPolicyV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { createExecutionRunPermissionHandler } from './executionRunPermissionDecision';
import { createRunScopedExecutionPermissionHandler } from './runScopedExecutionPermissionHandler';

describe('MCP policy for execution runs', () => {
  it('settles a disposed Run during catalog preparation without publishing after disposal', async () => {
    let release!: () => void;
    const preparation = new Promise<void>(resolve => { release = resolve; });
    const published: string[] = [];
    const handler = createExecutionRunPermissionHandler({ backendId: 'agent', permissionMode: 'default',
      getMcpToolContext: () => ({ catalog: null,
        mcpServerIdentities: { docs: { serverId: 'docs-id', serverTitle: 'Docs' } },
        prepareCatalog: () => preparation }),
      publishPendingRequest: request => { published.push(request.requestId); } });
    const run = createRunScopedExecutionPermissionHandler({ runId: 'run', controllerOccurrenceId: 'occurrence', handler });
    const pending = run.handler.handleToolCall('pending', 'mcp__docs__create', {});
    const survivor = handler.handleToolCall('survivor', 'mcp__docs__create', {});
    expect(handler.respondToPermissionRequest('survivor', true)).toBe(false);
    let settled = false;
    void pending.then(() => { settled = true; });
    try {
      await run.dispose('Run stopped');
      await vi.waitFor(() => expect(settled).toBe(true));
      await expect(pending).resolves.toEqual({ decision: 'denied' });
    } finally {
      release();
      await preparation;
    }
    await vi.waitFor(() => expect(published).toEqual(['survivor']));
    expect(run.respondToPermissionRequest('pending', true)).toBe(false);
    expect(handler.respondToPermissionRequest('survivor', true)).toBe(true);
    await expect(survivor).resolves.toEqual({ decision: 'approved' });
  });
  function fixture(policy: McpServerToolPolicyV1) {
    let current = policy;
    return { change(next: McpServerToolPolicyV1) { current = next; }, getMcpToolContext: () => ({ mcpServerIdentities: { docs: { serverId: 'docs-id', serverTitle: 'Docs' } },
      catalog: { status: 'ready' as const, authority: 'active' as const, revision: 1, diagnostics: [], catalog: { v: 1 as const, bindings: [], servers: [{ id: 'docs-id', name: 'docs', transport: 'stdio' as const, stdio: { command: 'echo', args: [] }, env: {}, createdAt: 1, updatedAt: 1, tools: current }] } } }) };
  }
  it('Off wins over yolo and a listed external tool, while Allow is admitted in default mode', () => {
    const f = fixture({ default: 'ask', overrides: { create: 'off' } });
    const policy = { backendId: 'agent', permissionMode: 'yolo', allowedTools: ['mcp__docs__create'],
      getMcpToolContext: f.getMcpToolContext };
    expect(createExecutionRunPermissionHandler(policy).getImmediateDecision('off', 'mcp__docs__create', {}))
      .toMatchObject({ decision: 'denied' });
    f.change({ default: 'ask', overrides: { create: 'allow' } });
    expect(createExecutionRunPermissionHandler({ ...policy, permissionMode: 'default', allowedTools: [] })
      .getImmediateDecision('allow', 'mcp__docs__create', {})).toEqual({ decision: 'approved' });
  });
  it('treats a listed Ask as pending with a responder and denied in a hands-off Run', async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const toolName = 'mcp__docs__create';
    const policy = { backendId: 'agent', permissionMode: 'safe-yolo', allowedTools: [toolName],
      getMcpToolContext: f.getMcpToolContext };
    const requests: string[] = [];
    const handler = createExecutionRunPermissionHandler({ ...policy,
      publishPendingRequest: request => { requests.push(request.requestId); } });

    const handsOff = createRunScopedExecutionPermissionHandler({
      runId: 'hands-off', controllerOccurrenceId: 'current', handler, readInteractionMode: () => 'deterministic',
    });
    try {
      await expect(handsOff.handler.handleToolCall('decline', toolName, {}))
        .resolves.toMatchObject({ decision: 'denied', reasonCode: 'permission_denied' });
      expect(requests).toEqual([]);
    } finally {
      await handsOff.dispose('test cleanup');
    }
    const result = handler.handleToolCall('permission', toolName, {});
    try {
      expect(requests).toEqual(['permission']);
      expect(handler.respondToPermissionRequest('other-occurrence', true)).toBe(false);
      expect(handler.respondToPermissionRequest('permission', true)).toBe(true);
      await expect(result).resolves.toEqual({ decision: 'approved' });
    } finally {
      await handler.abortPendingRequestsAndFlush?.('test cleanup');
    }
  });

  it('Ask is interactive even in safe-yolo, and Off is reread before an answer settles', async () => {
    const f = fixture({ default: 'ask', overrides: {} });
    const requests: string[] = [];
    const handler = createExecutionRunPermissionHandler({ backendId: 'agent', permissionMode: 'safe-yolo', getMcpToolContext: f.getMcpToolContext,
      publishPendingRequest: request => { requests.push(request.requestId); } });
    const pending = handler.handleToolCall('pending', 'mcp__docs__create', {});
    expect(requests).toEqual(['pending']);
    f.change({ default: 'ask', overrides: { create: 'off' } });
    expect(handler.respondToPermissionRequest('pending', true)).toBe(true);
    await expect(pending).resolves.toEqual({ decision: 'denied' });
  });

  it('defaults outward writes and destructive shell commands to Ask in safe-yolo instead of auto-approving', async () => {
    const published: string[] = [];
    const handler = createExecutionRunPermissionHandler({
      backendId: 'agent',
      permissionMode: 'safe-yolo',
      publishPendingRequest: request => { published.push(request.requestId); },
    });

    const handsOff = createRunScopedExecutionPermissionHandler({
      runId: 'hands-off', controllerOccurrenceId: 'current', handler, readInteractionMode: () => 'deterministic',
    });
    for (const command of [
      'git push origin main',
      'git -C repo push origin main',
      'git -c user.name=bot --git-dir=/tmp/repo/.git push origin main',
      'git -C repo tag -f v1.0.0',
      'echo ok && git push --force-with-lease',
      'curl --json \'{"text":"hello"}\' https://example.com/posts',
      'curl --data-raw \'{"text":"hello"}\' https://example.com/posts',
      'curl -XPOST https://example.com/posts',
      'curl -X POST https://api.x.com/2/tweets -d \'{"text":"hello"}\'',
      'gh pr create --title "ship"',
      'npm publish',
      'rm -rf /tmp/scratch',
      'git reset --hard HEAD~1',
    ]) {
      // Immediate decision must be null (Ask) and deterministic fallback must fail closed (denied)
      expect(handler.getImmediateDecision('call-1', 'Bash', { command })).toBeNull();
      await expect(handsOff.handler.handleToolCall('call-1', 'Bash', { command })).resolves.toEqual({ decision: 'denied' });
    }

    expect(published).toEqual([]);
    await handsOff.dispose('test complete');

    // Interactive handler surfaces a pending permission prompt for git push and settles on explicit user answer
    const pending = handler.handleToolCall('push-1', 'Bash', { command: 'git push origin main' });
    expect(published).toEqual(['push-1']);
    expect(handler.respondToPermissionRequest('push-1', false)).toBe(true);
    await expect(pending).resolves.toEqual({ decision: 'denied' });

    // Local workspace commands and edits remain auto-approved in safe-yolo
    expect(handler.getImmediateDecision('call-ok-1', 'Bash', { command: 'pnpm test' })?.decision).toBe('approved');
    expect(handler.getImmediateDecision('call-ok-2', 'Edit', { file_path: 'src/index.ts' })?.decision).toBe('approved');

    // Explicit yolo still auto-approves
    expect(createExecutionRunPermissionHandler({ backendId: 'agent', permissionMode: 'yolo' })
      .getImmediateDecision('push-yolo', 'Bash', { command: 'git push origin main' })).toEqual({ decision: 'approved' });
  });
});
