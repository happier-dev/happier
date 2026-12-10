import { describe, expect, it, vi } from 'vitest';
import axios from '@/api/client/credentialAxios';
import { WidgetDefinitionV1Schema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import type { WorkBoardArtifactPortV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { WorkBoardV1Schema } from '@happier-dev/protocol/boards/workBoardV1';
import { REPORT_SNAPSHOT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reports/reportSnapshotV1';
import { ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { createActionExecutor, type ActionExecutorContext, type ActionExecutorDeps } from '@happier-dev/protocol';
import { REPORTS_BOARD_DIGEST_ACTION_ID_V1, type ReportsBoardDigestInputV1 } from '@happier-dev/protocol/reports/reportDigestActionV1';
import { createCliNotificationActionDeps } from '@/session/actions/cliActionDeps/notifications';
import { createStablePluginNotificationsOwner } from '@/plugins/runtime/invocation/services/notifications';
import { notificationCatalogFixture, notificationSettingsFixture } from '@/notifications/activity/activityNotification.testkit';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createCliReportBoardDigestAction } from './createReportBoardDigestAction';

vi.mock('@/api/client/credentialAxios', () => ({ default: { post: vi.fn() } }));

const definition = WidgetDefinitionV1Schema.parse({
  v: 1, id: 'sales-definition', name: 'Sales', sizeDeclaration: { sizes: ['medium'], defaultSize: 'medium' },
  inputs: { fields: [] }, inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  provenance: { source: { kind: 'authored' } },
  body: { kind: 'declarative', document: { version: 1, root: { kind: 'metric', label: 'Revenue',
    data: { kind: 'resource', resource: { pluginId: 'acme.sales', localId: 'summary' },
      inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      outputSchema: { type: 'object', properties: { total: { type: 'number' } }, required: ['total'], additionalProperties: false } },
    value: { path: ['total'], type: 'number' },
  } } },
});

const board = WorkBoardV1Schema.parse({
  id: 'revenue', name: 'Revenue', source: { picked: [] }, positionsByItemRef: {}, pinnedInSessions: false,
  widgets: [{ kind: 'widget', ref: { surface: { serverId: 'home', accountId: 'owner', owner: { kind: 'workBoard', boardId: 'revenue' } }, instanceId: 'sales' },
    instance: { v: 1, id: 'sales', definition: { kind: 'inline', definition }, bindings: {} }, size: 'medium' }],
});

function workBoardAccessFixture(value: typeof board, isShared = false) {
  return {
    board: value,
    revision: { headerVersion: 4, bodyVersion: 7 },
    canEdit: !isShared,
    isShared,
    othersCanWrite: false,
  } satisfies NonNullable<Awaited<ReturnType<WorkBoardArtifactPortV1['readBoardAccess']>>>;
}

describe('createCliReportBoardDigestAction', () => {
  it('reports an explicit email digest as undelivered when the email destination was not selected', async () => {
    const credentials = { token: 'digest-account-token', encryption: null };
    const serverHttpBaseUrl = 'https://home.example';
    const settings = notificationSettingsFixture({});
    setActiveAccountSettingsSnapshot({ source: 'network', settings, settingsVersion: 1, loadedAtMs: 1,
      settingsSecretsReadKeys: [], scopeKey: runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials)),
      notificationChannelCatalog: notificationCatalogFixture(settings).notificationChannelCatalog });
    const send = vi.fn(async (request: Readonly<{ deliveryId: string; channelId: string; destination?: unknown }>) =>
      ({ deliveryId: request.deliveryId, channelId: request.channelId, status: 'accepted' as const, evidence: 'provider' as const }));
    const pluginNotifications = createStablePluginNotificationsOwner({ categories: [],
      channels: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'acme.email',
        definition: { id: 'digest', kind: 'plugin', title: 'Email', defaultEnabled: true,
          metadata: { destinationSetup: { pluginId: 'acme.email', localId: 'setup' } } } }],
      activateChannel: async () => {},
      readChannel: () => ({ occurrenceId: 'current', isCurrent: () => true, send }),
    });
    vi.mocked(axios.post).mockResolvedValue({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const reportsBoardDigest = createCliReportBoardDigestAction({ accountId: 'owner', serverHttpBaseUrl,
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture({ ...board, widgets: [] }) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { create: async () => ({ artifactId: 'digest-artifact' }) },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer fixture' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: {}, release: async () => {} })) as never });
    const notification = createCliNotificationActionDeps({ credentials, serverHttpBaseUrl,
      resolvePluginNotifications: () => pluginNotifications }, null);
    const executor = createActionExecutor({ reportsBoardDigest, ...notification } as ActionExecutorDeps);
    const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
      presentUserConfirmation: { actionId: REPORTS_BOARD_DIGEST_ACTION_ID_V1 } };
    try {
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channels: [] }, context))
        .resolves.toMatchObject({ ok: true, result: { artifactId: 'digest-artifact', attemptedChannels: 0, deliveredChannels: 0 } });
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channels: ['acme.email/digest'] }, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'notification_delivery_unavailable',
          details: { attemptedChannels: 0, deliveredChannels: 0 } });
      expect(send).not.toHaveBeenCalled();
      const destination = {
        connectionId: 'email-connection',
        endpoint: { kind: 'direct', audience: 'direct', id: 'mailbox@example.com' },
        newThread: { recipients: ['recipient@example.com'], subject: 'Board digest' },
      };
      const channelDestinations = [{ channelId: 'acme.email/digest', destination }];
      await expect(executor.execute(REPORTS_BOARD_DIGEST_ACTION_ID_V1, { boardId: 'revenue', channels: [], channelDestinations }, context))
        .resolves.toMatchObject({ ok: true, result: { artifactId: 'digest-artifact', attemptedChannels: 1, deliveredChannels: 1 } });
      await expect(executor.execute('notifications.notify_me', { message: 'Finished', channelDestinations }, {
        ...context, presentUserConfirmation: { actionId: 'notifications.notify_me' },
      })).resolves.toMatchObject({ ok: true, result: { attemptedChannels: 1, deliveredChannels: 1 } });
      expect(send.mock.calls.map(([request]) => request.destination)).toEqual([destination, destination]);
    } finally {
      vi.mocked(axios.post).mockReset();
      resetActiveAccountSettingsSnapshotForTests();
    }
  });

  it('uses the admitted requester for an installed BI document Resource and report write', async () => {
    const installedBoard = WorkBoardV1Schema.parse({ ...board, widgets: [{ kind: 'widget', ref: board.widgets![0]!.ref,
      instance: { v: 1, id: 'sales', definition: { kind: 'installed', surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' } },
        bindings: { artifactId: { kind: 'value', value: 'saved-query' } } }, size: 'medium' }] });
    const readUiResource = vi.fn(async () => ({ kind: 'json', contentType: 'application/json', digest: 'document',
      bytes: new TextEncoder().encode(JSON.stringify({ version: 1, root: { kind: 'metric', label: 'Revenue',
        data: { kind: 'value', value: 42 }, value: { path: [], type: 'number' } } })) }));
    const create = vi.fn(async () => ({ artifactId: 'requester-report' }));
    const readInstalledWidget = vi.fn(async () => ({ title: 'Analytics view', availability: 'available' as const,
      inputs: { fields: [{ path: 'artifactId', title: 'Saved view', widget: 'text' as const, required: true }] },
      inputSchema: { type: 'object' as const, properties: { artifactId: { type: 'string' as const } }, required: ['artifactId'], additionalProperties: false },
      documentSource: { kind: 'resource' as const, resourceId: 'view-document' } }));
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const requesterHost = { accountId: 'member', serverHttpBaseUrl: 'https://member-home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(installedBoard, true) },
      widgetDefinitionArtifacts: { get: async () => null }, readInstalledWidget, artifactStore: { create },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer member' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release: async () => {} })) as never };
    const action = createCliReportBoardDigestAction({ ...requesterHost,
      accountId: 'installed-owner', readInstalledWidget: async () => { throw new Error('installed Account must not resolve the requester widget'); },
      resolveRequesterHost: () => requesterHost });
    const context = { surface: 'agent', authority: 'account_automation', actionRequestId: 'installed-digest',
      externalActionExecutionAuthorization: { binding: { accountId: 'member' } } } as ActionExecutorContext;
    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, context))
      .resolves.toMatchObject({ artifactId: 'requester-report' });
    expect(readInstalledWidget).toHaveBeenCalledWith(expect.objectContaining({ surface: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: 'saved-view' } }), context);
    expect(readUiResource).toHaveBeenCalledWith(expect.objectContaining({ requesterAccountId: 'member',
      callerPluginId: ANALYTICS_VIEWS_PLUGIN_ID, resourceId: 'view-document', context: expect.objectContaining({ launchInput: { artifactId: 'saved-query' } }) }));
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ body: expect.stringContaining('Analytics view') }));
  });

  it('captures once from the authoritative Plugin runtime, persists one snapshot, and requests the authenticated HTML renderer', async () => {
    const release = vi.fn(async () => {});
    const readUiResource = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const create = vi.fn(async () => ({ artifactId: 'report-artifact' }));
    const resolveAuthorizationHeaders = vi.fn(async () => ({ Authorization: 'Bearer requester' }));
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: {
      html: '<p>Revenue</p><img src="cid:chart">',
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
    } });
    const action = createCliReportBoardDigestAction({
      accountId: 'owner', serverHttpBaseUrl: 'https://home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(board) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { create }, resolveAuthorizationHeaders,
      // The plugin runtime and its resource reader are the external Machine boundary under test.
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release })) as never,
    });

    await expect(action({ boardId: 'revenue', channels: ['acme.email/digest'], discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, {
      surface: 'agent', actionRequestId: 'digest-request', authority: 'account_automation',
    })).resolves.toEqual({ artifactId: 'report-artifact', notification: {
      title: 'Revenue digest', message: 'Revenue digest is ready.', channels: ['acme.email/digest'],
      html: '<p>Revenue</p><img src="cid:chart">',
      attachments: [{ cid: 'chart', filename: 'chart.png', mime: 'image/png', bytesBase64: 'AQID' }],
    } });
    expect(readUiResource).toHaveBeenCalledWith(expect.objectContaining({
      requesterAccountId: 'owner', callerPluginId: 'acme.sales', expectedCallerOccurrenceId: 'occurrence-1', resourceId: 'summary',
      requesterContext: expect.objectContaining({ agentCaller: true, authority: 'account_automation' }),
      context: expect.objectContaining({ kind: 'surface', mountInstanceKey: expect.stringMatching(/^reports\.board\.digest:/), launchInput: {} }),
    }));
    expect(create).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledWith(expect.objectContaining({
      creationSource: 'reports.board.digest/digest-request', header: expect.objectContaining({ kind: REPORT_SNAPSHOT_ARTIFACT_KIND_V1 }),
      body: expect.stringContaining('"revision":{"headerVersion":4,"bodyVersion":7}'),
    }));
    expect(axios.post).toHaveBeenCalledWith('https://home.example/v1/reports/board-digest/render', expect.objectContaining({ artifactId: 'report-artifact',
      oneTimeSnapshot: expect.objectContaining({ consent: 'machine_discloses_snapshot_for_one_time_home_render', snapshot: expect.objectContaining({ v: 1 }) }) }),
      expect.objectContaining({ headers: { Authorization: 'Bearer requester' } }));
    expect(release).toHaveBeenCalledOnce();
  });

  it('uses the admitted requester host and refuses Boards visible only to the installed Account', async () => {
    const release = vi.fn(async () => {});
    const boardAccess = workBoardAccessFixture(board, true);
    const installedRead = vi.fn(async () => workBoardAccessFixture(board));
    const requesterBoardRead = vi.fn<() => Promise<typeof boardAccess | null>>().mockResolvedValue(boardAccess);
    const requesterRead = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'requester-resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const installedCreate = vi.fn(async () => { throw new Error('installed Account must not persist the requester report'); });
    const requesterCreate = vi.fn(async () => ({ artifactId: 'requester-report-artifact' }));
    const resolveRequesterHost = vi.fn();
    const requesterHost = {
      accountId: 'member', serverHttpBaseUrl: 'https://member-home.example',
      boardArtifacts: { readBoardAccess: requesterBoardRead },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { create: requesterCreate },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer member' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource: requesterRead }, release })) as never,
    };
    resolveRequesterHost.mockReturnValue(requesterHost);
    vi.mocked(axios.post).mockResolvedValueOnce({ status: 200, data: { html: '<p>Revenue</p>', attachments: [] } });
    const action = createCliReportBoardDigestAction({
      accountId: 'installed-owner', serverHttpBaseUrl: 'https://installed-home.example',
      boardArtifacts: { readBoardAccess: installedRead }, widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { create: installedCreate },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer installed' }),
      resolveRequesterHost,
    });
    // The authorization is a host-private Action boundary; only its presence selects requester custody here.
    const context = {
      surface: 'agent', authority: 'account_automation', actionRequestId: 'cross-person-digest',
      externalActionExecutionAuthorization: { binding: { accountId: 'member' } },
    } as ActionExecutorContext;

    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true } as ReportsBoardDigestInputV1, context)).resolves.toMatchObject({ artifactId: 'requester-report-artifact' });
    expect(resolveRequesterHost).toHaveBeenCalledWith(context);
    expect(installedRead).not.toHaveBeenCalled();
    expect(installedCreate).not.toHaveBeenCalled();
    expect(requesterRead).toHaveBeenCalledWith(expect.objectContaining({ requesterAccountId: 'member' }));
    expect(requesterCreate).toHaveBeenCalledOnce();
    expect(axios.post).toHaveBeenCalledWith('https://member-home.example/v1/reports/board-digest/render', expect.anything(), expect.anything());
    expect(release).toHaveBeenCalledOnce();

    const rendersBeforeRefusal = vi.mocked(axios.post).mock.calls.length;
    requesterBoardRead.mockResolvedValueOnce(null);
    await expect(action({ boardId: 'revenue', discloseSnapshotToHomeForRender: true }, {
      ...context, actionRequestId: 'inaccessible-board-digest',
    })).resolves.toMatchObject({ ok: false, errorCode: 'board_not_found' });
    expect(installedRead).not.toHaveBeenCalled();
    expect(requesterRead).toHaveBeenCalledOnce();
    expect(requesterCreate).toHaveBeenCalledOnce();
    expect(axios.post).toHaveBeenCalledTimes(rendersBeforeRefusal);
  });

  it('preserves the typed E2EE render refusal when releasing the retired runtime fails', async () => {
    const post = vi.mocked(axios.post);
    const release = vi.fn(async () => { throw new Error('plugin runtime disposal failed'); });
    const readUiResource = vi.fn(async () => ({
      kind: 'json', contentType: 'application/json', digest: 'resource-digest', bytes: new TextEncoder().encode('{"total":42}'),
    }));
    const create = vi.fn(async () => ({ artifactId: 'report-artifact' }));
    post.mockResolvedValueOnce({ status: 409, data: { error: 'report_render_disclosure_required' } });
    const action = createCliReportBoardDigestAction({
      accountId: 'owner', serverHttpBaseUrl: 'https://home.example',
      boardArtifacts: { readBoardAccess: async () => workBoardAccessFixture(board) },
      widgetDefinitionArtifacts: { get: async () => null }, artifactStore: { create },
      resolveAuthorizationHeaders: async () => ({ Authorization: 'Bearer owner' }),
      acquirePluginRuntimeRegistryLease: (async () => ({ registry: { readPluginOccurrenceId: () => 'occurrence-1', readUiResource }, release })) as never,
    });

    await expect(action({ boardId: 'revenue' } as ReportsBoardDigestInputV1, {
      surface: 'agent', authority: 'account_automation',
    })).resolves.toEqual({ ok: false, errorCode: 'report_render_disclosure_required', error: 'report_render_disclosure_required' });
    expect(readUiResource).toHaveBeenCalledOnce();
    expect(create).toHaveBeenCalledOnce();
    expect(post).toHaveBeenCalledWith('https://home.example/v1/reports/board-digest/render', { artifactId: 'report-artifact' }, expect.any(Object));
    expect(release).toHaveBeenCalledOnce();
  });
});
