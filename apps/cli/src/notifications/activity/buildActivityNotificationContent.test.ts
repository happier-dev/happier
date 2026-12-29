import { describe, expect, it } from 'vitest';

import { AccountNoticePushDataV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { evaluateMachineVitalsAlertsV1 } from '@happier-dev/protocol/machines/vitals/evaluateMachineVitalsAlertsV1';
import { MachineVitalsAlertsPolicyV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsAlertsV1';
import { buildMachineVitalsAlertNotificationV1 } from '@/daemon/vitals/alerts/dispatchMachineVitalsAlertNotification';
import type { ActivityNotificationEvent } from './activityNotificationEvent';
import { buildActivityNotificationContent } from './buildActivityNotificationContent';

it('keeps the affected volume routable without including its label or measurements', () => {
  const content = buildActivityNotificationContent({
    topic: 'resource_limit', kind: 'disk_nearly_full', phase: 'started', machineId: 'machine/a', machineName: 'Private computer',
    at: 60_000, since: 0, guardEnabled: false, volumeId: 'volume/b', volumeLabel: 'Private disk',
    evidence: { freeBytes: 27, totalBytes: 1000, threshold: { freeFraction: 0.1 } },
  }, { readyIncludeMessageText: false, previewBehavior: 'status_only' });
  expect(content).toMatchObject({ body: '', data: { notificationId: 'machine-vitals:["machine/a","disk_nearly_full","volume/b"]' } });
  expect(content.data).not.toHaveProperty('machineVitals');
  expect(JSON.stringify(content)).not.toMatch(/Private computer|Private disk/);
});

it.each([
  { phase: 'started', freeBytes: 900, inodesExhausted: true },
  { phase: 'started', freeBytes: 27, inodesExhausted: false },
  { phase: 'recovered', freeBytes: 950, inodesExhausted: false },
])('reports a disk alert during $phase with $freeBytes bytes free without assuming its cause', ({ phase, freeBytes, inodesExhausted }) => {
  const policy = MachineVitalsAlertsPolicyV1Schema.parse({ disk: { enabled: true, threshold: { freeFraction: 0.1 } } });
  const disk = (availableBytes: number, inodesExhausted: boolean) => ({
    reported: true as const,
    volumes: [{ id: 'volume/b', label: 'Disk', mount: '/disk', totalBytes: 1000, availableBytes, inodesExhausted }],
  });
  const initial = evaluateMachineVitalsAlertsV1({ policy, records: [], episodes: [], now: 60_000, disk: disk(27, false) });
  const [transition] = evaluateMachineVitalsAlertsV1({ policy, records: [],
    episodes: phase === 'recovered' ? initial.map(item => item.episode) : [], now: 120_000,
    disk: disk(freeBytes, inodesExhausted),
  });
  if (!transition) throw new Error('Expected the disk observation to produce an alert transition');
  const event = buildMachineVitalsAlertNotificationV1({ transition, latest: null, machineId: 'machine/a', guardEnabled: false });
  expect(event.phase).toBe(phase);
  const content = buildActivityNotificationContent(event, { readyIncludeMessageText: false });
  expect(content.body).toContain(`${freeBytes} bytes free of 1000`);
  expect(content.body).not.toContain('free-space threshold');
  expect(content.body).toMatch(phase === 'started' ? /disk alert.*held/i : /disk alert.*cleared/i);
});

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

  it.each([
    ['open', 'A service needs attention'],
    ['recovered', 'A service recovered'],
  ] as const)('says that a service is %s without naming it when content is hidden', (healthPhase, title) => {
    const subject = { kind: 'deployment' as const, machineId: 'machine', environmentId: 'environment',
      environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
    const content = buildActivityNotificationContent({
      topic: 'service_health', type: 'blocked', healthPhase, title: 'Private shop: http needs attention', body: 'Private detail',
      data: AccountNoticePushDataV1Schema.parse({ v: 1, topic: 'account_notice', accountId: 'owner', artifactId: 'notice', serverId: 'home',
        source: { kind: 'host', topic: 'service_health', subject },
        page: { kind: 'host', page: 'machine_service', machine: { serverId: 'home', machineId: 'machine' }, service: subject } }),
    }, { readyIncludeMessageText: false, requestIncludeMessageText: false, previewBehavior: 'status_only' });
    expect(content).toMatchObject({ title, body: 'Open it to see the details.' });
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
      eventId: 'event-1',
      title: 'PR needs attention',
      body: 'Ready to ship',
      data: pluginData,
    }, { readyIncludeMessageText: false, requestIncludeMessageText: false, previewBehavior: 'status_only' });
    expect(statusOnly.title).toBe('You have a new notification');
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
      eventId: 'event-1',
      title: 'PR needs attention',
      body: 'Ready to ship',
      data: pluginData,
    }, { readyIncludeMessageText: false, requestIncludeMessageText: true, previewBehavior: 'include_preview' });
    expect((optedIn.data.pluginNotification as Record<string, unknown>).buttonInputs).toEqual({
      'Ship': { token: 'super-secret-operand', repository: 'private/repo' },
    });
  });
});
