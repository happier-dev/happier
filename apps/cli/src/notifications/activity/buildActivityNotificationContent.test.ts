import { describe, expect, it } from 'vitest';

import type { ActivityNotificationEvent } from './activityNotificationEvent';
import { buildActivityNotificationContent } from './buildActivityNotificationContent';

describe('connected account notification presentation', () => {
  it.each<ActivityNotificationEvent>([
    { topic: 'connected_service_account_switch', sessionId: 'session', serviceId: 'service-internal',
      groupId: 'pool-internal', fromProfileId: 'from-internal', toProfileId: 'to-internal', reason: 'usage_limit' },
    { topic: 'connected_service_credential_health', sessionId: 'session', serviceId: 'service-internal',
      profileId: 'account-internal', status: 'reconnect_required' },
    { topic: 'connected_service_quota_recovered', sessionId: 'session', serviceId: 'service-internal',
      profileId: 'account-internal', groupId: 'pool-internal', issueFingerprint: 'reset', recoveryReason: 'automatic_quota_reset' },
  ])('does not present routing identifiers when labels are unavailable: $topic', (event) => {
    const content = buildActivityNotificationContent(event, { readyIncludeMessageText: false });
    expect(`${content.title} ${content.body}`).not.toMatch(/service-internal|pool-internal|from-internal|to-internal|account-internal/);
    // Routing still retains the identity needed to open the affected account.
    expect(content.data.serviceId).toBe('service-internal');
  });
});

describe('agent request notification presentation', () => {
  it('names a Happier Action ask by its title, never the raw tool id, when previews are opted in', () => {
    const content = buildActivityNotificationContent({
      topic: 'permission_request', sessionId: 'session', agentDisplayName: 'Claude', requestId: 'request',
      toolName: 'mcp__happier__action_spec_get', toolInput: { id: 'session.list' },
    }, { readyIncludeMessageText: false, requestIncludeMessageText: true, previewBehavior: 'include_preview' });
    expect(content.body).toContain('Claude asks permission to use Get action spec');
    expect(content.body).not.toContain('mcp__happier__action_spec_get');
  });

  it('omits tool names and details under status_only / requestIncludeMessageText=false and redacts secrets when opted in', () => {
    const privateContent = buildActivityNotificationContent({
      topic: 'permission_request', sessionId: 'session', agentDisplayName: 'Claude', requestId: 'request',
      toolName: 'Bash', toolInput: { command: 'curl -H "Authorization: Bearer super-secret-tok"' },
    }, { readyIncludeMessageText: false, requestIncludeMessageText: false, previewBehavior: 'status_only' });
    expect(privateContent.body).toBe('Claude asks for permission');
    expect(privateContent.data.tool).toBeUndefined();
    expect(JSON.stringify(privateContent)).not.toContain('super-secret-tok');

    const optedInContent = buildActivityNotificationContent({
      topic: 'permission_request', sessionId: 'session', agentDisplayName: 'Claude', requestId: 'request',
      toolName: 'Bash', toolInput: { command: 'curl -H "Authorization: Bearer super-secret-tok"' },
    }, { readyIncludeMessageText: false, requestIncludeMessageText: true, previewBehavior: 'include_preview' });
    expect(optedInContent.body).not.toContain('super-secret-tok');
  });

  it('names a third-party MCP ask readably', () => {
    const content = buildActivityNotificationContent({
      topic: 'permission_request', sessionId: 'session', agentDisplayName: 'Claude', requestId: 'request',
      toolName: 'mcp__linear__search_issues', toolInput: {},
    }, { readyIncludeMessageText: false, requestIncludeMessageText: false });
    expect(content.body).not.toContain('mcp__');
  });

  it('strips plugin-authored Action buttonInputs under status_only while keeping routing metadata', () => {
    const pluginData = {
      v: 1,
      topic: 'plugin_session',
      sessionId: 'session-1',
      accountId: 'owner',
      pluginNotification: {
        pluginId: 'acme.tasks',
        categoryId: 'updates',
        occurrenceId: 'occ-1',
        clientRequestId: 'req-1',
        buttonInputs: { 'Ship': { token: 'super-secret-operand', repository: 'private/repo' } },
      },
    };
    const statusOnly = buildActivityNotificationContent({
      topic: 'plugin_notification',
      title: 'PR needs attention',
      body: 'Ready to ship',
      data: pluginData,
    }, { readyIncludeMessageText: false, requestIncludeMessageText: false, previewBehavior: 'status_only' });
    expect(statusOnly.data.pluginNotification).toEqual({
      pluginId: 'acme.tasks',
      categoryId: 'updates',
      occurrenceId: 'occ-1',
      clientRequestId: 'req-1',
    });
    expect(JSON.stringify(statusOnly)).not.toContain('super-secret-operand');
    expect(JSON.stringify(statusOnly)).not.toContain('private/repo');

    const optedIn = buildActivityNotificationContent({
      topic: 'plugin_notification',
      title: 'PR needs attention',
      body: 'Ready to ship',
      data: pluginData,
    }, { readyIncludeMessageText: false, requestIncludeMessageText: true, previewBehavior: 'include_preview' });
    expect((optedIn.data.pluginNotification as Record<string, unknown>).buttonInputs).toEqual({
      'Ship': { token: 'super-secret-operand', repository: 'private/repo' },
    });
  });
});
