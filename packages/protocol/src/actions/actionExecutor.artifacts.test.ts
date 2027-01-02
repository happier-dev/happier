import { roleInstructionsFromTextV1 } from '../prompts/roles/roleInstructionsV1.js';
import { LaunchProfileV2Schema, SESSION_PRESET_BODY_VERSION } from '../profiles/v2/schema.js';
import { describe, expect, it, vi } from 'vitest';

import { ActionIdSchema, type ActionId } from './actionIds.js';
import { ActionRequestAttributionV1Schema } from './actionRequestAttributionV1.js';
import { getActionSpec } from './actionSpecs.js';
import { computeActionInputApprovalDigestV1 } from './decisionAuthority.js';
import { buildApprovalExecutionOriginV1, createActionExecutor, type ActionExecutorDeps, type ActionExecutorContext } from './actionExecutor.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import { prepareArtifactHeaderForRevisionV1 } from '../artifacts/artifactHeaderRestorationV1.js';
import { buildWorkBoardArtifactHeaderV1, readWorkBoardArtifactSummaryV1 } from '../boards/workBoardArtifactV1.js';
import { createWorkBoardV1 } from '../boards/workBoardV1.js';
import { ArtifactActionInputSchemasV1, ArtifactHeaderMetadataV1Schema, type ArtifactDocumentV1Schema } from '../artifacts/artifactActionsV1.js';
import { z } from 'zod/mini';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '../artifacts/artifactActionIdsV1.js';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { PROMPT_DOC_ARTIFACT_KIND_V2, WORKFLOW_PUBLICATION_INDEXED_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { ApprovalRequestV2Schema, type ApprovalRequest } from '../approvals/approvalRequestV1.js';
import { APPROVAL_ARTIFACT_KINDS_V1, approvalArtifactSubjectIndexedKindV1 } from '../approvals/approvalArtifactKindV1.js';
import { SessionInputAdmissionResultV1Schema } from '../sessions/messages/sessionInputAdmission.js';
import { bindPresentUserActionConfirmationV1 } from './executor/approvalReview.js';
import { DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '../artifacts/deploymentArtifactKindsV1.js';
import { withArtifactExcerptV1 } from '../artifacts/artifactExcerptV1.js';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1, buildWidgetSurfaceArtifactIdV1, buildWidgetSurfaceArtifactHeaderV1 } from '../widgets/widgetSurfaceArtifactV1.js';
import { buildProviderAccountUsageRecordId } from '../connect/providerAccountUsagePrimitives.js';
import { AccountNoticeArtifactBodyV1Schema, AccountNoticeArtifactHeaderV1Schema } from '../activity/usageNoticeArtifactV1.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1, BotTemplateArtifactV1Schema, projectBotTemplateArtifactHeaderV1 } from '../bots/templates/botTemplateV1.js';

function usageNoticeArtifact() {
  const notice = { topic: 'connected_service_usage', kind: 'credit_expiry', serviceId: 'cloud', profileId: 'account',
    issueFingerprint: 'observed-credit-expiry', evidence: {
      recordId: buildProviderAccountUsageRecordId({ providerId: 'cloud', accountSubjectId: 'account', subjectKind: 'account', quotaScope: 'account' }),
      creditId: 'credit', expiresAtMs: 1000, observedAtMs: 600, previousObservedAtMs: 500,
    } } as const;
  return { artifactId: '11111111-1111-4111-8111-111111111111',
    header: { v: 1, kind: 'usage_notice.v1', title: 'Credit expiry', status: 'open', notice } as const,
    body: JSON.stringify({ v: 1, notice }), revision: { headerVersion: 1, bodyVersion: 1 },
    ownerAccountId: 'owner', access: 'owner' as const, publicAudience: 'none' as const, seq: 1, createdAt: 1, updatedAt: 1 };
}

function accountNoticeArtifact() {
  const content = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, source: { kind: 'plugin', pluginId: 'acme.review', itemId: 'review-42' },
    type: 'update', resolved: false, page: { pageId: 'reviews', subPath: '42' }, body: 'Review updated' });
  return { ...usageNoticeArtifact(), header: AccountNoticeArtifactHeaderV1Schema.parse({ ...content,
    kind: 'account_notice.v1', title: 'Review updated', status: 'open' }), body: JSON.stringify(content, null, 2) };
}

// These cases exercise internal-document admission after the Account has waived
// the ordinary UI write confirmation, not the shared default-Ask policy itself.
const usageNoticeActionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
  'artifact.create': ['ui'], 'artifact.update': ['ui'], 'artifact.delete': ['ui'],
} });
const usageNoticeApprovalPolicy: NonNullable<ActionExecutorDeps['readActionsSettings']> = (context) => context.actionsSettings ?? normalizeActionsSettingsV1({ v: 1 });

function openedArtifactBoundary(initial: z.infer<typeof ArtifactDocumentV1Schema>) {
  const artifacts = new Map([[initial.artifactId, initial]]);
  // The opened, authenticated Artifact Action transport is the genuine boundary.
  // Action admission, kind policy and the document's actual header/body stay real.
  const action: NonNullable<ActionExecutorDeps['artifactAction']> = async ({ actionId, input }) => {
    if (actionId === 'artifact.get') {
      const args = ArtifactActionInputSchemasV1[actionId].parse(input);
      return { artifact: artifacts.get(args.artifactId) ?? null };
    }
    if (actionId === 'artifact.create') {
      const args = ArtifactActionInputSchemasV1[actionId].parse(input);
      if (!args.artifactId || 'uploadPath' in args) throw new Error('Unexpected boundary request');
      const revision = { headerVersion: 1, bodyVersion: 1 };
      artifacts.set(args.artifactId, { ...initial, artifactId: args.artifactId, header: args.header, body: args.body, revision });
      return { artifactId: args.artifactId, revision };
    }
    if (actionId === 'artifact.delete') {
      const args = ArtifactActionInputSchemasV1[actionId].parse(input);
      const artifact = artifacts.get(args.artifactId);
      if (!artifact) return { ok: false, errorCode: 'not_found', error: 'not_found' };
      if (JSON.stringify(artifact.revision) !== JSON.stringify(args.expectedRevision)) return { ok: false, errorCode: 'version_mismatch', error: 'version_mismatch' };
      artifacts.delete(args.artifactId);
      return { artifactId: args.artifactId, deleted: true };
    }
    if (actionId === 'artifact.update') {
      const args = ArtifactActionInputSchemasV1[actionId].parse(input);
      const artifact = artifacts.get(args.artifactId);
      if (!artifact) return { ok: false, errorCode: 'not_found', error: 'not_found' };
      if ('uploadPath' in args) throw new Error('Unexpected boundary request');
      if (JSON.stringify(artifact.revision) !== JSON.stringify(args.expectedRevision)) return { ok: false, errorCode: 'version_mismatch', error: 'version_mismatch' };
      const revision = { headerVersion: artifact.revision.headerVersion + 1, bodyVersion: artifact.revision.bodyVersion + 1 };
      artifacts.set(args.artifactId, { ...artifact, header: args.header, body: args.body, revision });
      return { artifactId: args.artifactId, revision };
    }
    throw new Error(`Unexpected boundary Action: ${actionId}`);
  };
  return { action, read: () => artifacts.get(initial.artifactId) ?? null, exists: (id: string) => artifacts.has(id) };
}

const ids = ['artifact.create', 'artifact.get', 'artifact.list', 'artifact.update', 'artifact.delete',
  'artifact.publish_from_file', 'artifact.revisions.list', 'artifact.revisions.restore', 'storage.inventory.read'] as const;

describe('private workspace publication approval', () => {
  const actionId = 'artifact.publish_from_file';
  const picture = { path: 'picture.png' };
  const page = { path: 'review.html', requestedCapabilities: { networkOrigins: ['https://example.test'] } };
  const accountAsk = normalizeActionsSettingsV1({ v: 1,
    actions: { [actionId]: { approvalRequiredSurfaces: ['agent'] } } });
  const profileAsk = { profile: { id: 'careful', name: 'Careful',
    actions: { [actionId]: { approvalRequiredSurfaces: ['agent' as const] } } },
    resolution: { status: 'available' as const, requestedId: 'careful' } };
  const teamProfile = { ...profileAsk, profile: { ...profileAsk.profile, actions: {} } };
  const agent: ActionExecutorContext = {
    surface: 'agent', authority: 'account_automation', runtimeAccountId: 'owner', expectedAccountId: 'owner',
    serverId: 'home', defaultSessionId: 'session', defaultSessionMachineId: 'machine', callerPermissionMode: 'default',
    actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 },
    actionRequestId: 'publish-test',
  };

  it.each([
    { name: 'Account Ask', input: picture, context: { actionsSettings: accountAsk } },
    { name: 'profile Ask', input: picture, context: { approvalProfile: profileAsk } },
    { name: 'Team profile', input: picture, context: { approvalProfile: teamProfile, approvalProfileTeamOrGroupDerived: true } },
    { name: 'an explicit workspace', input: { ...picture, workspace: { machineId: 'other-machine', rootPath: '/work/other' } }, context: {} },
    { name: 'a page asking for network access', input: page, context: {} },
    { name: 'a prepared page file with its own permissions', input: { path: 'page.json',
      mime: 'application/vnd.happier.html-bundle+json' }, context: {} },
    { name: 'a prepared page file named another way', input: { path: 'page.json',
      mime: ' Application/Vnd.Happier.Html-Bundle+Json; charset=utf-8' }, context: {} },
    { name: 'a directory entrypoint', input: { path: 'bundle', entrypoint: 'index.html' }, context: {} },
    { name: 'a previous picture', input: { path: 'retained.html', previousPictureMayRemain: true }, context: {} },
    { name: 'an agent surface without a Session caller', input: picture, context: { actionCaller: { kind: 'host' } } },
    { name: 'an external MCP caller', input: picture, context: { surface: 'mcp', actionCaller: { kind: 'host' } } },
    { name: 'Voice', input: picture, context: { surface: 'voice', actionCaller: { kind: 'host' } } },
  ] satisfies Array<{ name: string; input: unknown; context: Partial<ActionExecutorContext> }>)(
    'keeps the existing approval for $name', async ({ input, context }) => {
      const approve = vi.fn(async () => ({ artifactId: 'publish-approval' }));
      const write = vi.fn(async () => ({ artifactId: usageNoticeArtifact().artifactId,
        revision: { headerVersion: 1, bodyVersion: 1 } }));
      const executor = createActionExecutor({ artifactAction: write, approvalsCreate: approve,
        readActionsSettings: usageNoticeApprovalPolicy });
      const result = await executor.execute(actionId, input, { ...agent, ...context });
      expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: {
        kind: 'approval_request_created', artifactId: 'publish-approval',
      } });
      expect(approve).toHaveBeenCalledOnce();
      expect(write).not.toHaveBeenCalled();
    },
  );

  it('keeps API-token admission and an admitted plugin’s approval in front of publication', async () => {
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'plugin-picture-approval' }));
    const artifactAction = vi.fn();
    const executor = createActionExecutor({ artifactAction, approvalsCreate, readActionsSettings: usageNoticeApprovalPolicy });
    const token = { accountId: 'owner', principalId: 'token', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1 };
    const api = { ...agent, surface: 'api', actionCaller: { kind: 'host' }, externalActionCredential: token } as const;
    expect(await executor.execute(actionId, picture, api)).toMatchObject({ ok: false });
    expect(approvalsCreate).not.toHaveBeenCalled();

    const plugin = await executor.execute(actionId, picture, { ...agent, surface: 'plugin',
      serverIdentityId: 'stable-home', actionCaller: {
        kind: 'plugin', pluginId: 'acme.review', contributionLocalId: 'surface',
        sourceCustody: { kind: 'development', registeredRootId: 'review-root' },
      },
    });
    expect(plugin, JSON.stringify(plugin)).toMatchObject({ ok: true, result: {
      kind: 'approval_request_created', artifactId: 'plugin-picture-approval',
    } });
    expect(approvalsCreate).toHaveBeenCalledOnce();
    expect(artifactAction).not.toHaveBeenCalled();
  });

  it('keeps the existing Voice review classification before any approval or save', async () => {
    const approvalsCreate = vi.fn();
    const artifactAction = vi.fn();
    const executor = createActionExecutor({ artifactAction, approvalsCreate, readActionsSettings: usageNoticeApprovalPolicy });
    const review = await executor.prepare(actionId, picture, { ...agent, surface: 'voice',
      actionCaller: { kind: 'host' } }, { reviewOnly: true });
    expect(review).toMatchObject({ kind: 'ready', operation: { safety: 'danger' } });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(artifactAction).not.toHaveBeenCalled();
  });

  it('refuses another Account’s work before creating an approval or saving', async () => {
    const approve = vi.fn();
    const write = vi.fn();
    const executor = createActionExecutor({ artifactAction: write, approvalsCreate: approve, readActionsSettings: usageNoticeApprovalPolicy });
    const result = await executor.execute(actionId, picture, { ...agent,
      actionRequestAttributionV1: ActionRequestAttributionV1Schema.parse({ requestRef: 'message',
        requester: { serverId: 'home', accountId: 'guest' }, persona: { serverId: 'home', sessionId: 'session' }, origin: null }),
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'permission_denied', effectAttempted: false,
      error: expect.stringContaining('Ask the Session owner to send this request') });
    expect(approve).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it('keeps an unknown field out of both the direct save and approval replay', async () => {
    const approve = vi.fn();
    const write = vi.fn();
    const executor = createActionExecutor({ artifactAction: write, approvalsCreate: approve, readActionsSettings: usageNoticeApprovalPolicy });
    expect(await executor.execute(actionId, { ...picture, futureSharingField: true }, agent))
      .toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
    expect(approve).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });
});

describe('ordinary Artifact Actions', () => {
  it('opens an addressed Review for its owner and shared recipient while preserving transport refusal', async () => {
    const initial = { ...usageNoticeArtifact(), header: ArtifactHeaderMetadataV1Schema.parse({ title: 'Notes' }), body: 'control' };
    const context: ActionExecutorContext = { surface: 'ui' };
    const control = createActionExecutor({ artifactAction: openedArtifactBoundary(initial).action });
    expect(await control.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: { body: 'control' } } });

    const review = { ...initial, header: ArtifactHeaderMetadataV1Schema.parse({
      kind: 'review.v1', v: 1, reviewId: initial.artifactId, title: 'Private Review title',
    }), body: JSON.stringify({ v: 1, rounds: [] }) };
    for (const access of ['owner', 'view'] as const) {
      const executor = createActionExecutor({ artifactAction: openedArtifactBoundary({ ...review, access }).action });
      expect(await executor.execute('artifact.get', { artifactId: review.artifactId }, context))
        .toMatchObject({ ok: true, result: { artifact: { access, header: { title: 'Private Review title' } } } });
    }
    const withdrawn = createActionExecutor({ artifactAction: async () => ({
      ok: false, errorCode: 'artifact_permission_denied', error: 'artifact_permission_denied',
    }) });
    expect(await withdrawn.execute('artifact.get', { artifactId: review.artifactId }, context))
      .toEqual({ ok: false, errorCode: 'artifact_permission_denied', error: 'artifact_permission_denied' });
    const hidden = createActionExecutor({ artifactAction: openedArtifactBoundary({ ...initial,
      header: ArtifactHeaderMetadataV1Schema.parse({ kind: 'home-hub-layout.v1', title: 'Private layout' }),
    }).action });
    expect(await hidden.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
  });

  it('publishes and reads schema-valid shared setup through the ordinary Artifact Action after a document control', async () => {
    const initial = { ...usageNoticeArtifact(), header: ArtifactHeaderMetadataV1Schema.parse({ title: 'Notes' }), body: 'control' };
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner',
      expectedAccountId: 'owner', actionCaller: { kind: 'host' }, actionsSettings: usageNoticeActionsSettings };
    const artifactId = '22222222-2222-4222-8222-222222222222';
    const controlArtifactId = '33333333-3333-4333-8333-333333333333';
    expect(await executor.execute('artifact.create', { artifactId: controlArtifactId, header: { title: 'Control' }, body: 'ordinary' }, context))
      .toMatchObject({ ok: true, result: { artifactId: controlArtifactId } });
    const body = JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1,
      scripts: { build: { source: { kind: 'command', command: 'echo shared' } } } } });
    expect(await executor.execute('artifact.create', { artifactId, header: { kind: 'project_setup.v1', title: 'Setup' }, body }, context))
      .toMatchObject({ ok: true, result: { artifactId } });
    expect(await executor.execute('artifact.get', { artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: { artifactId, body } } });
    expect(getActionSpec('artifact.create').surfaces.agent).toBe(true);
    expect(resolveActionApprovalRouting({ actionId: 'artifact.create', spec: getActionSpec('artifact.create'),
      input: { header: { kind: 'project_setup.v1' }, body }, settings: normalizeActionsSettingsV1({ v: 1 }),
      context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
  });

  it('keeps accepted setup authoring and malformed setup outside generic Artifact authoring', async () => {
    const initial = { ...usageNoticeArtifact(), header: ArtifactHeaderMetadataV1Schema.parse({ title: 'Notes' }), body: 'control' };
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner',
      expectedAccountId: 'owner', actionCaller: { kind: 'host' }, actionsSettings: usageNoticeActionsSettings };
    const artifactId = '22222222-2222-4222-8222-222222222222';
    for (const body of ['{', JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 2 } }),
      JSON.stringify({ kind: 'project_setup.v1', setupOverrides: { version: 1 } })]) {
      expect(await executor.execute('artifact.create', { artifactId, header: { kind: 'project_setup.v1' }, body }, context))
        .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
      expect(boundary.exists(artifactId)).toBe(false);
    }
    const setup = { ...initial, header: ArtifactHeaderMetadataV1Schema.parse({ kind: 'project_setup.v1' }),
      body: JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1 } }) };
    const existing = openedArtifactBoundary(setup);
    const protectedExecutor = createActionExecutor({ artifactAction: existing.action, readActionsSettings: usageNoticeApprovalPolicy });
    expect(await protectedExecutor.execute('artifact.update', { artifactId: setup.artifactId,
      expectedRevision: setup.revision, header: setup.header, body: setup.body }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(existing.read()).toEqual(setup);
  });

  it('keeps Analytics View executable edits out of generic document update and restore', async () => {
    const view = { ...usageNoticeArtifact(), header: ArtifactHeaderMetadataV1Schema.parse({
      kind: ANALYTICS_VIEW_ARTIFACT_KIND_V1, title: 'Recent orders',
    }), body: JSON.stringify({ v: 1, source: { kind: 'database-query', savedQuery: {
      ownerAccountId: 'owner', rowId: 'query', revision: 1,
    } }, presentation: { kind: 'table' } }) };
    const boundary = openedArtifactBoundary(view);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context: ActionExecutorContext = {
      surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner',
      expectedAccountId: 'owner', actionCaller: { kind: 'host' },
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: {
        'artifact.update': ['ui'], 'artifact.revisions.restore': ['ui'],
      } }),
    };
    const write = { artifactId: view.artifactId, expectedRevision: view.revision, body: view.body };
    await expect(executor.execute('artifact.update', { ...write, header: view.header }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    await expect(executor.execute('artifact.update', { ...write, header: { title: view.header.title } }, context))
      .resolves.toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    await expect(executor.execute('artifact.revisions.restore', {
      artifactId: view.artifactId, expectedRevision: view.revision, bodyVersion: 1,
    }, context)).resolves.toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    await expect(executor.execute('artifact.get', { artifactId: view.artifactId }, context))
      .resolves.toMatchObject({ ok: true, result: { artifact: { header: view.header, revision: view.revision } } });
    expect(boundary.read()).toEqual(view);
    expect(withArtifactExcerptV1(view.header, view.body)).toEqual(view.header);

    const caller = {
      kind: 'plugin', pluginId: ANALYTICS_VIEWS_PLUGIN_ID, contributionLocalId: ANALYTICS_VIEW_ACTION_IDS.update,
      occurrenceId: 'view-install', sourceCustody: { kind: 'bundled_first_party',
        packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-analytics-views' } },
    } as const;
    const pluginContext = { ...context, surface: 'plugin', authority: 'account_automation', actionCaller: caller,
      actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'artifact.update': ['plugin'] } }) } as const;
    await expect(executor.execute('artifact.update', { ...write, header: view.header }, {
      ...pluginContext, actionCaller: { ...caller, pluginId: 'acme.other-plugin' },
    })).resolves.toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    const approvalsCreate = vi.fn(async () => ({ artifactId: 'pending-update' }));
    const approvalExecutor = createActionExecutor({ artifactAction: boundary.action, approvalsCreate });
    const approvalResult = await approvalExecutor.execute('artifact.update', { ...write, header: view.header }, {
      ...pluginContext, serverId: 'home', actionRequestId: 'view-edit',
      actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { 'artifact.update': { approvalRequiredSurfaces: ['plugin'] } } }),
    });
    expect(approvalResult, JSON.stringify(approvalResult)).toMatchObject({ ok: false, errorCode: 'approval_context_unavailable' });
    expect(approvalsCreate).not.toHaveBeenCalled();
    expect(boundary.read()).toEqual(view);
    await expect(executor.execute('artifact.update', { ...write, header: view.header }, pluginContext))
      .resolves.toMatchObject({ ok: true, result: { revision: { headerVersion: 2, bodyVersion: 2 } } });

    const attachedBody = JSON.stringify({ ...JSON.parse(view.body), hostedDataViewId: 'hosted-copy' });
    const attach = { ...write, expectedRevision: { headerVersion: 2, bodyVersion: 2 }, header: view.header, body: attachedBody };
    await expect(executor.execute('artifact.update', attach, {
      ...pluginContext, actionCaller: { ...caller, contributionLocalId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent },
    })).resolves.toMatchObject({ ok: true, result: { revision: { headerVersion: 3, bodyVersion: 3 } } });
    expect(boundary.read()?.body).toBe(attachedBody);
  });

  it('saves a person’s reviewed document edit through the UI without a second approval', async () => {
    const initial = { ...usageNoticeArtifact(), header: ArtifactHeaderMetadataV1Schema.parse({ title: 'Notes' }), body: 'Original passage' };
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action });
    const context: ActionExecutorContext = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'owner',
      serverId: 'home', actionRequestId: 'save',
      actionCaller: { kind: 'host' }, actionsSettings: normalizeActionsSettingsV1({ v: 1,
        actions: { 'artifact.update': { approvalRequiredSurfaces: ['ui', 'agent'] } } }) };
    const input = { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: initial.header, body: 'Revised passage' };

    expect(await executor.execute('artifact.update', input, { ...context, presentUserConfirmation: {
      actionId: 'artifact.update', requestId: 'save', accountId: 'owner', serverId: 'home',
      inputDigest: computeActionInputApprovalDigestV1('artifact.update', input),
    } })).toMatchObject({ ok: true,
      result: { artifactId: initial.artifactId, revision: { headerVersion: 2, bodyVersion: 2 } } });
    expect(boundary.read()?.body).toBe('Revised passage');
    expect(resolveActionApprovalRouting({ actionId: 'artifact.update', spec: getActionSpec('artifact.update'), input,
      settings: context.actionsSettings, context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    expect(resolveActionApprovalRouting({ actionId: 'artifact.update', spec: getActionSpec('artifact.update'), input,
      settings: context.actionsSettings, context: { ...context,
        actionCaller: { kind: 'session', sessionId: 'requesting-session', starterDepth: 0, turnDepth: 0 } } }).required).toBe(true);
  });
  it.each(['draft', 'released'] as const)('deletes an owned template %s through the existing Action on every caller surface', async state => {
    const content = { v: 1, identity: { name: 'Helper', description: 'Reusable helper' }, startsAs: { preset: LaunchProfileV2Schema.parse({ v: SESSION_PRESET_BODY_VERSION, id: 'template-preset', name: 'Helper', createdAt: 1, updatedAt: 1 }),
        role: { name: 'Helper', instructions: roleInstructionsFromTextV1('Help with work.'), runsAs: { kind: 'session' as const },
          workspaceWrites: 'deny' as const, secondOpinion: 'off' as const, enabled: true }, skills: [] },
      memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] } };
    const template = BotTemplateArtifactV1Schema.parse(state === 'draft'
      ? { v: 1, state, sourceSessionRef: { serverId: 'home', sessionId: 'source' },
        releaseArtifactId: '22222222-2222-4222-8222-222222222222', content, candidates: { memoryRules: [], skills: [] } }
      : { v: 1, state, release: { v: 1, version: '1.0.0', releasedAtMs: 1, changelog: '', content } });
    const initial = { ...usageNoticeArtifact(), header: projectBotTemplateArtifactHeaderV1(template), body: JSON.stringify(template) };
    for (const surface of ['ui', 'cli', 'mcp', 'agent'] as const) {
      const boundary = openedArtifactBoundary(initial);
      const executor = createActionExecutor({ artifactAction: boundary.action });
      const context = { surface, authority: surface === 'agent' || surface === 'mcp' ? 'account_automation' : 'present_user',
        runtimeAccountId: 'owner', expectedAccountId: 'owner', actionCaller: { kind: 'host' },
        actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'artifact.delete': [surface] } }) } as const;
      const remove = (expectedRevision = initial.revision) => executor.execute('artifact.delete', { artifactId: initial.artifactId, expectedRevision }, context);
      expect(await remove({ headerVersion: 2, bodyVersion: 2 })).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
      expect(boundary.read()).toEqual(initial);
      expect(await remove()).toMatchObject({ ok: true, result: { artifactId: initial.artifactId, deleted: true } });
      expect(boundary.read()).toBeNull();
      for (const access of ['view', 'edit', 'admin'] as const) {
        const shared = { ...initial, access };
        const recipient = openedArtifactBoundary(shared);
        const recipientExecutor = createActionExecutor({ artifactAction: recipient.action });
        expect(await recipientExecutor.execute('artifact.delete', { artifactId: initial.artifactId, expectedRevision: initial.revision }, context))
          .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
        expect(recipient.read()).toEqual(shared);
      }
      const { ownerAccountId: _owner, ...unowned } = initial;
      for (const canDelete of [true, false]) {
        const team = openedArtifactBoundary({ ...unowned, access: 'admin', owner: { kind: 'team', teamId: 'team' }, canManageGrants: canDelete, canDelete });
        const deleted = await createActionExecutor({ artifactAction: team.action })
          .execute('artifact.delete', { artifactId: initial.artifactId, expectedRevision: initial.revision }, context);
        expect(deleted).toMatchObject(canDelete ? { ok: true } : { ok: false, errorCode: 'artifact_kind_internal' });
        expect(team.read() === null).toBe(canDelete);
      }
    }
  });

  describe('an item nobody here can open', () => {
    const artifactId = '33333333-3333-4333-8333-333333333333';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const input = { artifactId, expectedRevision: revision };
    const present = { surface: 'ui', authority: 'present_user', runtimeAccountId: 'manager', expectedAccountId: 'manager', actionCaller: { kind: 'host' },
      serverId: 'home', serverIdentityId: 'home', actionRequestId: 'delete-locked' } as const;
    // The App binds its own finished confirmation to this exact delete; each one is spent once.
    const person = () => bindPresentUserActionConfirmationV1('artifact.delete', input, present);
    const agent: ActionExecutorContext = { surface: 'agent', authority: 'account_automation', runtimeAccountId: 'manager', serverId: 'home', serverIdentityId: 'home',
      actionRequestId: 'delete-locked', defaultSessionId: 'session', actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 } };
    function lockedHost(options: Readonly<{ kind: string | null; canDelete?: boolean }>, deps: Partial<ActionExecutorDeps> = {}) {
      const boundary = openedArtifactBoundary({ artifactId, header: {}, body: null, revision, access: 'admin',
        owner: { kind: 'team', teamId: 'team' }, canManageGrants: options.canDelete ?? true, canDelete: options.canDelete ?? true, publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1 });
      const locked = { ...boundary.read()!, header: options.kind === null ? {} : { kind: options.kind } };
      return { boundary, executor: createActionExecutor({ actionAutomations: createEmptyActionAutomationPortV1(), ...deps, artifactAction: async args => {
        if (args.actionId !== 'artifact.get') return await boundary.action(args);
        args.retainLockedArtifact?.(locked);
        return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
      } }) };
    }
    async function removeLocked({ context = person(), ...options }: Parameters<typeof lockedHost>[0] & Readonly<{ context?: ActionExecutorContext }>) {
      const { boundary, executor } = lockedHost(options);
      return { result: await executor.execute('artifact.delete', input, context), kept: boundary.read() !== null };
    }

    it('is deleted by the person whose role allows it', async () => {
      expect(await removeLocked({ kind: PROMPT_DOC_ARTIFACT_KIND_V2 }))
        .toEqual({ result: { ok: true, result: { artifactId, deleted: true } }, kept: false });
    });
    it.each([
      ['a domain', DEPLOYMENT_DOMAIN_ARTIFACT_KIND_V1], ['a deployment receipt', DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1],
      ['a dashboard', WIDGET_SURFACE_ARTIFACT_KIND_V1], ['an approval request', APPROVAL_ARTIFACT_KINDS_V1.builtIn],
      ['an approval request stored with its subject', approvalArtifactSubjectIndexedKindV1('subject')],
      ['the public copy of a Workflow', WORKFLOW_PUBLICATION_INDEXED_KIND_V1], ['an item without a stored kind', null],
    ])('stays when it is %s', async (_name, kind) => {
      expect(await removeLocked({ kind })).toMatchObject({ result: { ok: false,
        errorCode: kind === null ? 'content_unavailable' : 'artifact_kind_internal' }, kept: true });
    });
    it('is deleted by a token its owner allowed to do so', async () => {
      const token = (grant: typeof API_TOKEN_FULL_GRANT_V1): ActionExecutorContext => ({ surface: 'api', authority: 'account_automation',
        actionsSettings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { 'artifact.delete': ['api'] } }),
        externalActionCredential: { accountId: 'manager', principalId: 'token', credentialId: 'token', grant } });
      expect(await removeLocked({ kind: PROMPT_DOC_ARTIFACT_KIND_V2,
        context: token({ ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['artifact.get'] } }) }))
        .toMatchObject({ result: { ok: false, errorCode: 'credential_scope_denied' }, kept: true });
      expect(await removeLocked({ kind: PROMPT_DOC_ARTIFACT_KIND_V2, context: token(API_TOKEN_FULL_GRANT_V1) }))
        .toEqual({ result: { ok: true, result: { artifactId, deleted: true } }, kept: false });
    });
    it.each([true, false])('follows the right to delete its Home stores: %s', async canDelete => {
      expect(await removeLocked({ kind: BOT_TEMPLATE_ARTIFACT_KIND_V1, canDelete }))
        .toMatchObject({ result: canDelete ? { ok: true } : { ok: false, errorCode: 'artifact_kind_internal' }, kept: !canDelete });
    });
    it("is deleted when a person approves an Agent's request", async () => {
      let stored: ApprovalRequest | null = null;
      const { boundary, executor } = lockedHost({ kind: PROMPT_DOC_ARTIFACT_KIND_V2 }, {
        approvalsCreate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { artifactId: 'delete-review' }; },
        approvalsGet: async () => stored,
        approvalsUpdate: async ({ request }) => { stored = ApprovalRequestV2Schema.parse(request); return { ok: true }; },
        sessionSendMessage: async args => SessionInputAdmissionResultV1Schema.parse({ status: 'accepted', localId: args.localId }),
        isApprovalExecutionOriginCurrent: async () => true,
      });
      expect(await executor.execute('artifact.delete', input, agent))
        .toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'delete-review' } });
      const { actionRequestId: _request, expectedAccountId: _account, ...decider } = present;
      expect(await executor.execute('approval.request.decide', { artifactId: 'delete-review', decision: 'approve' }, decider))
        .toMatchObject({ result: { execution: { ok: true, result: { artifactId, deleted: true } } } });
      expect(boundary.read()).toBeNull();
    });
  });

  it('admits private notice evidence reads by scoped plugins without granting acknowledgement or producer authority', async () => {
    const initial = accountNoticeArtifact();
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action });
    const context = { surface: 'plugin', authority: 'account_automation', expectedAccountId: 'owner', runtimeAccountId: 'owner',
      actionCaller: { kind: 'plugin', pluginId: 'acme.investigator' } } as const;
    expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: initial } });
    for (const invalid of [{ ...context, expectedAccountId: 'foreign' }, { ...context, expectedAccountId: undefined, runtimeAccountId: undefined },
      { ...context, rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session' } } as const,
      { ...context, externalActionCredential: { accountId: 'owner', principalId: 'api', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1 } }]) {
      expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, invalid)).toMatchObject({ ok: false });
    }
    for (const artifact of [{ ...initial, ownerAccountId: 'foreign' }, { ...initial, access: 'view' as const },
      { ...initial, publicAudience: 'retained' as const }, { ...initial, body: '{}' }]) {
      const reader = createActionExecutor({ artifactAction: openedArtifactBoundary(artifact).action });
      expect(await reader.execute('artifact.get', { artifactId: initial.artifactId }, context)).toMatchObject({ ok: false });
    }
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: { ...initial.header, status: 'dismissed' }, body: initial.body }, context)).toMatchObject({ ok: false });
    expect(await executor.execute('artifact.delete', { artifactId: initial.artifactId, expectedRevision: initial.revision }, context))
      .toMatchObject({ ok: false });
    expect(await executor.execute('artifact.create', { artifactId: '22222222-2222-4222-8222-222222222222',
      header: initial.header, body: initial.body }, context)).toMatchObject({ ok: false });
    expect(boundary.read()).toEqual(initial);
  });
  it.each([['read', 'host'], ['dismiss', 'host'], ['read', 'plugin'], ['dismiss', 'plugin']] as const)(
  'settles only recovered health on %s for %s through private Inbox admission', async (intent, source) => {
    const service = { kind: 'deployment', machineId: 'machine', environmentId: 'environment',
      environmentInstanceId: 'instance', composeService: 'db', serviceId: 'instance/db' };
    const content = AccountNoticeArtifactBodyV1Schema.parse({ v: 1, ...(source === 'host' ? {
      source: { kind: 'host', topic: 'service_health', subject: service },
      page: { kind: 'host', page: 'machine_service', machine: { serverId: 'home', machineId: 'machine' }, service },
    } : { source: { kind: 'plugin', pluginId: 'acme.issues', itemId: 'issue-42' } }),
      type: 'update', healthPhase: 'recovered', resolved: false, body: 'Healthy again' });
    const initial = { ...accountNoticeArtifact(), header: AccountNoticeArtifactHeaderV1Schema.parse({ ...content,
      kind: 'account_notice.v1', title: 'db recovered', status: 'open' }), body: JSON.stringify(content) };
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context = { surface: 'ui', authority: 'present_user', expectedAccountId: 'owner', actionCaller: { kind: 'host' },
      actionsSettings: usageNoticeActionsSettings } as const;
    const header = { ...initial.header, resolved: true, ...(intent === 'read' ? { readAt: 2000 } : { status: 'dismissed' }) };
    const request = { artifactId: initial.artifactId, expectedRevision: initial.revision, header, body: JSON.stringify({ ...content, resolved: true }) };
    for (const invalid of [
      { ...request, body: JSON.stringify({ ...content, resolved: true, body: 'Replacement instructions' }) },
      { ...request, header: { ...header, title: 'Another service' } },
      { ...request, body: initial.body },
    ]) expect(await executor.execute('artifact.update', invalid, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(boundary.read()).toEqual(initial);
    expect(await executor.execute('artifact.update', request, context)).toMatchObject({ ok: true });
    expect(boundary.read()).toMatchObject({ header: { healthPhase: 'recovered', resolved: true } });
    expect(JSON.parse(boundary.read()!.body as string)).toMatchObject({ healthPhase: 'recovered', resolved: true });
  });

  it('captures the explicit publication Machine instead of the ambient Session Machine in approval origin', () => {
    const request = { actionId: 'artifact.publish_from_file' as const,
      input: { path: 'docs/note.txt', workspace: { machineId: 'selected-machine', rootPath: '/selected' } },
      context: { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
        serverId: 'home', serverIdentityId: 'physical-home', runtimeAccountId: 'owner', actionRequestId: 'publication-request',
        defaultSessionMachineId: 'ambient-machine' },
      targetSessionId: null };
    const origin = buildApprovalExecutionOriginV1(request);
    expect(origin).toMatchObject({ machineId: 'selected-machine', accountId: 'owner', serverIdentityId: 'physical-home' });
    expect(buildApprovalExecutionOriginV1({ ...request, context: { ...request.context,
      externalActionTarget: { kind: 'machine', machineId: 'different-machine' } } })).toBeNull();
    expect(buildApprovalExecutionOriginV1({ ...request, input: { path: 'docs/note.txt' } }))
      .toMatchObject({ machineId: 'ambient-machine' });
  });
  it.each(['cli', 'agent', 'mcp'] as const)('admits own-Account %s notice read, mark-read and CAS dismissal without producer authority', async surface => {
    const initial = accountNoticeArtifact();
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action });
    const context = { surface, authority: 'account_automation', runtimeAccountId: 'owner', expectedAccountId: 'owner',
      actionCaller: { kind: 'host' }, bypassApprovals: true } as const;
    expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: initial } });
    if (surface === 'agent') {
      expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, { ...context,
        actionCaller: { kind: 'session', sessionId: 'own-session', starterDepth: 0, turnDepth: 0 } }))
        .toMatchObject({ ok: true, result: { artifact: initial } });
    }
    const readHeader = { ...initial.header, readAt: 2000 };
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: readHeader, body: initial.body }, context)).toMatchObject({ ok: true });
    const revision = boundary.read()!.revision;
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: revision,
      header: { ...readHeader, resolved: true }, body: initial.body }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: { ...readHeader, status: 'dismissed' }, body: initial.body }, context))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: revision,
      header: { ...readHeader, status: 'dismissed' }, body: initial.body }, context)).toMatchObject({ ok: true });
    expect(boundary.read()).toMatchObject({ header: { status: 'dismissed', readAt: 2000, resolved: false }, body: initial.body });
    for (const invalidContext of [{ ...context, expectedAccountId: 'foreign' }, { ...context, runtimeAccountId: undefined },
      { ...context, rpcSessionAuthorization: { kind: 'session.write', sessionId: 'session' } } as const,
      { ...context, externalActionCredential: { accountId: 'owner', principalId: 'api', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1 } },
      { ...context, actionCaller: { kind: 'plugin', pluginId: 'acme.review' } } as const]) {
      expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, invalidContext))
        .toMatchObject({ ok: false });
    }
  });
  it('admits owned notice reads and exact CAS dismissal from host Voice with the ordinary dangerous approval default', async () => {
    const initial = accountNoticeArtifact();
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context = { surface: 'voice', authority: 'account_automation', runtimeAccountId: 'owner', actionCaller: { kind: 'host' } } as const;
    expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: initial } });
    expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, { ...context, expectedAccountId: 'foreign' }))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(resolveActionApprovalRouting({ actionId: 'artifact.update', spec: getActionSpec('artifact.update'), context }).required).toBe(true);
    const admitted = { ...context, actionsSettings: normalizeActionsSettingsV1({ v: 1,
      approvalWaivedSurfaces: { 'artifact.update': ['voice'] } }) };
    const update = { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: { ...initial.header, status: 'dismissed' }, body: initial.body };
    expect(await executor.execute('artifact.update', { ...update, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, admitted))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(await executor.execute('artifact.update', update, admitted)).toMatchObject({ ok: true });
    expect(boundary.read()?.header.status).toBe('dismissed');
  });
  it('admits workspace export as an approved machine write and refuses internal client downloads', async () => {
    expect(ActionIdSchema.safeParse('artifact.export').success).toBe(true);
    const spec = getActionSpec('artifact.export');
    expect(spec).toMatchObject({ safety: 'danger', sideEffectClass: 'write', executionPlacement: 'machine',
      surfaces: { agent: true, mcp: true, cli: true } });
    expect(resolveActionApprovalRouting({ actionId: 'artifact.export', spec,
      context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    const artifact = usageNoticeArtifact();
    const executor = createActionExecutor({ artifactAction: openedArtifactBoundary(artifact).action });
    expect(await executor.execute('artifact.export', { artifactId: artifact.artifactId, destination: 'client' },
      { surface: 'ui', authority: 'present_user', bypassApprovals: true }))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
  });
  it('admits only the captured present-user Account usage notice read and dismiss through the existing Artifact revision writer', async () => {
    const initial = usageNoticeArtifact();
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context = { surface: 'ui', authority: 'present_user', expectedAccountId: 'owner', actionCaller: { kind: 'host' },
      actionsSettings: usageNoticeActionsSettings } as const;
    expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: initial } });
    const dismiss = { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: { ...initial.header, status: 'dismissed' }, body: initial.body };
    expect(await executor.execute('artifact.update', { ...dismiss, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, context))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(boundary.read()).toEqual(initial);
    expect(await executor.execute('artifact.update', dismiss, context)).toMatchObject({ ok: true,
      result: { artifactId: initial.artifactId, revision: { headerVersion: 2, bodyVersion: 2 } } });
    expect(boundary.read()).toMatchObject({ header: { ...initial.header, status: 'dismissed' }, body: initial.body });
    expect(await executor.execute('artifact.update', { ...dismiss, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
      header: initial.header }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(boundary.read()?.header.status).toBe('dismissed');
  });
  it('refuses usage notice Account, audience, authority and content bypasses without admitting generic internal mutations', async () => {
    const initial = usageNoticeArtifact();
    const context = { surface: 'ui', authority: 'present_user', expectedAccountId: 'owner', actionCaller: { kind: 'host' },
      actionsSettings: usageNoticeActionsSettings } as const;
    const invalidCases: ReadonlyArray<Readonly<{ artifact: z.infer<typeof ArtifactDocumentV1Schema>; context: ActionExecutorContext }>> = [
      { artifact: initial, context: { ...context, expectedAccountId: 'foreign' } },
      { artifact: initial, context: { ...context, expectedAccountId: undefined } },
      { artifact: { ...initial, access: 'view' }, context },
      { artifact: { ...initial, publicAudience: 'retained' }, context },
      { artifact: { ...initial, publicAudience: 'unknown' }, context },
      { artifact: { ...initial, body: '{}' }, context },
      { artifact: initial, context: { ...context, authority: 'account_automation', bypassApprovals: true } },
      { artifact: initial, context: { ...context, surface: 'agent', bypassApprovals: true } },
    ];
    for (const sample of invalidCases) {
      const boundary = openedArtifactBoundary(sample.artifact);
      const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
      expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, sample.context)).toMatchObject({ ok: false });
      expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
        header: { ...initial.header, status: 'dismissed' }, body: initial.body }, sample.context)).toMatchObject({ ok: false });
      expect(boundary.read()).toEqual(sample.artifact);
    }
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    for (const header of [{ ...initial.header, title: 'Altered', status: 'dismissed' }, { title: 'Retagged' }]) {
      expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
        header, body: initial.body }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    }
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: { ...initial.header, status: 'dismissed' }, body: '{}' }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(await executor.execute('artifact.delete', { artifactId: initial.artifactId, expectedRevision: initial.revision }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(await executor.execute('artifact.create', { artifactId: '22222222-2222-4222-8222-222222222222',
      header: initial.header, body: initial.body }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(boundary.read()).toEqual(initial);
    const ordinary = { ...initial, header: { title: 'Ordinary' }, body: 'before' };
    const ordinaryBoundary = openedArtifactBoundary(ordinary);
    const ordinaryExecutor = createActionExecutor({ artifactAction: ordinaryBoundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    expect(await ordinaryExecutor.execute('artifact.update', { artifactId: ordinary.artifactId,
      expectedRevision: ordinary.revision, header: { ...initial.header, status: 'dismissed' }, body: initial.body }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(ordinaryBoundary.read()).toEqual(ordinary);
  });
  it('admits current notice read acknowledgement and dismissal without rewriting content, and retains revision CAS', async () => {
    const initial = accountNoticeArtifact();
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    const context = { surface: 'ui', authority: 'present_user', expectedAccountId: 'owner', actionCaller: { kind: 'host' },
      actionsSettings: usageNoticeActionsSettings } as const;
    expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, context))
      .toMatchObject({ ok: true, result: { artifact: initial } });
    const header = { ...initial.header, readAt: 2000 };
    const read = { artifactId: initial.artifactId, expectedRevision: initial.revision, header, body: initial.body };
    expect(await executor.execute('artifact.update', { ...read, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, context))
      .toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(boundary.read()).toEqual(initial);
    expect(await executor.execute('artifact.update', read, context)).toMatchObject({ ok: true,
      result: { revision: { headerVersion: 2, bodyVersion: 2 } } });
    expect(boundary.read()).toEqual({ ...initial, header, revision: { headerVersion: 2, bodyVersion: 2 } });
    expect(await executor.execute('artifact.update', { ...read, expectedRevision: { headerVersion: 2, bodyVersion: 2 },
      header: { ...header, status: 'dismissed' } }, context)).toMatchObject({ ok: true,
      result: { revision: { headerVersion: 3, bodyVersion: 3 } } });
    expect(boundary.read()).toEqual({ ...initial, header: { ...header, status: 'dismissed' }, revision: { headerVersion: 3, bodyVersion: 3 } });
  });
  it('keeps current notice read and dismiss admission closed to changed content, caller, audience or non-informational state', async () => {
    const initial = accountNoticeArtifact();
    const context = { surface: 'ui', authority: 'present_user', expectedAccountId: 'owner', actionCaller: { kind: 'host' },
      actionsSettings: usageNoticeActionsSettings } as const;
    for (const sample of [
      { artifact: initial, context: { ...context, expectedAccountId: 'foreign' } },
      { artifact: initial, context: { ...context, expectedAccountId: undefined } },
      { artifact: { ...initial, access: 'view' as const }, context },
      { artifact: { ...initial, publicAudience: 'retained' as const }, context },
      { artifact: initial, context: { ...context, authority: 'account_automation' as const, bypassApprovals: true } },
      { artifact: initial, context: { ...context, surface: 'agent' as const, bypassApprovals: true } },
      { artifact: initial, context: { ...context, surface: 'mcp' as const, bypassApprovals: true } },
    ]) {
      const boundary = openedArtifactBoundary(sample.artifact);
      const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
      expect(await executor.execute('artifact.get', { artifactId: initial.artifactId }, sample.context)).toMatchObject({ ok: false });
      expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
        header: { ...initial.header, readAt: 2000 }, body: initial.body }, sample.context)).toMatchObject({ ok: false });
      expect(boundary.read()).toEqual(sample.artifact);
    }
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    for (const header of [
      { ...initial.header, readAt: -1 }, { ...initial.header, readAt: 1.5 },
      { ...initial.header, readAt: 2000, title: 'Changed' },
      { ...initial.header, status: 'dismissed', resolved: true },
      { ...initial.header, status: 'dismissed', source: { kind: 'plugin', pluginId: 'foreign', itemId: 'review-42' } },
      { ...initial.header, status: 'dismissed', page: { pageId: 'other' } },
      { ...initial.header, status: 'dismissed', readAt: 2000 },
      { ...usageNoticeArtifact().header, status: 'dismissed' },
    ]) {
      expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
        header, body: initial.body }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
      expect(boundary.read()).toEqual(initial);
    }
    expect(await executor.execute('artifact.update', { artifactId: initial.artifactId, expectedRevision: initial.revision,
      header: { ...initial.header, readAt: 2000 }, body: JSON.stringify(JSON.parse(initial.body)) }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(await executor.execute('artifact.delete', { artifactId: initial.artifactId, expectedRevision: initial.revision }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(await executor.execute('artifact.create', { artifactId: '22222222-2222-4222-8222-222222222222',
      header: initial.header, body: initial.body }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(boundary.read()).toEqual(initial);
    const ordinary = { ...initial, header: { title: 'Ordinary' }, body: 'ordinary body' };
    const ordinaryBoundary = openedArtifactBoundary(ordinary);
    const ordinaryExecutor = createActionExecutor({ artifactAction: ordinaryBoundary.action, readActionsSettings: usageNoticeApprovalPolicy });
    expect(await ordinaryExecutor.execute('artifact.update', { artifactId: ordinary.artifactId, expectedRevision: ordinary.revision,
      header: { ...initial.header, readAt: 2000 }, body: initial.body }, context))
      .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    expect(ordinaryBoundary.read()).toEqual(ordinary);
    for (const changed of [{ type: 'decision' as const }, { resolved: true }, { readAt: 1000 }, { status: 'dismissed' as const }]) {
      const content = { ...initial.header, ...changed };
      const { kind: _kind, title: _title, status: _status, readAt: _readAt, ...body } = content;
      const artifact = { ...initial, header: content, body: JSON.stringify(body) };
      const guarded = openedArtifactBoundary(artifact);
      const guardedExecutor = createActionExecutor({ artifactAction: guarded.action, readActionsSettings: usageNoticeApprovalPolicy });
      expect(await guardedExecutor.execute('artifact.update', { artifactId: artifact.artifactId, expectedRevision: artifact.revision,
        header: { ...content, readAt: 2000 }, body: artifact.body }, context)).toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
      expect(guarded.read()).toEqual(artifact);
    }
  });
  it('retains the admitted WorkBoard sharing projection on ordinary reads', async () => {
    const board = createWorkBoardV1({ id: 'board', name: 'Shared board' });
    const artifact = { artifactId: board.id, header: buildWorkBoardArtifactHeaderV1(board), body: JSON.stringify(board),
      ownerAccountId: 'owner', access: 'owner' as const, shared: true, revision: { headerVersion: 1, bodyVersion: 1 },
      seq: 1, createdAt: 1, updatedAt: 1 };
    const executor = createActionExecutor({ artifactAction: openedArtifactBoundary(artifact).action });
    expect(await executor.execute('artifact.get', { artifactId: board.id }, { surface: 'mcp', bypassApprovals: true }))
      .toMatchObject({ ok: true, result: { artifact: { artifactId: board.id, shared: true, access: 'owner' } } });
  });
  it('refuses default dashboard deletion and shared-dashboard raw edits through ordinary Artifact admission', async () => {
    const base = { serverId: 'home', accountId: 'owner', owner: { kind: 'project', projectId: 'project' } } as const;
    for (const actionId of ['artifact.delete', 'artifact.update'] as const) {
      const surface = actionId === 'artifact.delete' ? base : { ...base, owner: { ...base.owner, layoutId: 'shared' } };
      const layout = { v: 1 as const, surface, name: 'Dashboard', instances: [] };
      const artifactId = buildWidgetSurfaceArtifactIdV1(surface);
      const initial = { artifactId, header: buildWidgetSurfaceArtifactHeaderV1(layout), body: JSON.stringify(layout),
        revision: { headerVersion: 1, bodyVersion: 1 }, ownerAccountId: 'owner', access: actionId === 'artifact.delete' ? 'owner' as const : 'edit' as const,
        seq: 1, createdAt: 1, updatedAt: 1 };
      const boundary = openedArtifactBoundary(initial);
      const executor = createActionExecutor({ artifactAction: boundary.action });
      const input = { artifactId, expectedRevision: initial.revision, ...(actionId === 'artifact.update'
        ? { header: { kind: 'ordinary', sortKey: 'overwrite-owner-order' }, body: JSON.stringify({ ...layout, surface: { ...surface, accountId: 'recipient' },
          instances: [{ instance: { v: 1, id: 'pin', definition: { kind: 'builtin', id: 'count' }, bindings: { connection: {
            kind: 'value', value: { service: { pluginId: 'cloud', localId: 'service' }, accountId: 'private' } } } } }] }) } : {}) };
      expect(await executor.execute(actionId, input, { surface: 'mcp', bypassApprovals: true }))
        .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
      expect(boundary.read()).toEqual(initial);
    }
  });
  it('refuses manufacturing an internal dashboard header through generic create or an ordinary-document update', async () => {
    const artifactId = '11111111-1111-4111-8111-111111111111';
    const initial = { artifactId, header: { title: 'Ordinary' }, body: 'text', revision: { headerVersion: 1, bodyVersion: 1 },
      ownerAccountId: 'owner', access: 'owner' as const, seq: 1, createdAt: 1, updatedAt: 1 };
    const boundary = openedArtifactBoundary(initial);
    const executor = createActionExecutor({ artifactAction: boundary.action });
    for (const actionId of ['artifact.create', 'artifact.update'] as const) {
      expect(await executor.execute(actionId, { artifactId: actionId === 'artifact.create' ? '22222222-2222-4222-8222-222222222222' : artifactId, header: { kind: 'widget-area-layout.v1' }, body: '{}',
        ...(actionId === 'artifact.update' ? { expectedRevision: initial.revision } : {}) }, { surface: 'mcp', bypassApprovals: true }))
        .toMatchObject({ ok: false, errorCode: 'artifact_kind_internal' });
    }
    expect(boundary.read()).toEqual(initial);
    expect(boundary.exists('22222222-2222-4222-8222-222222222222')).toBe(false);
  });
  it('retains ordinary-document mutation receipts and stale or missing transport refusals', async () => {
    const artifactId = 'ordinary';
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const boundary = openedArtifactBoundary({ artifactId, header: { kind: 'untyped-predecessor' }, body: 'before', revision,
      ownerAccountId: 'owner', access: 'owner', seq: 1, createdAt: 1, updatedAt: 1 });
    const executor = createActionExecutor({ artifactAction: boundary.action });
    const context = { surface: 'mcp', bypassApprovals: true } as const;
    expect(await executor.execute('artifact.update', { artifactId, expectedRevision: revision, header: { kind: 'untyped-predecessor' }, body: 'after' }, context))
      .toEqual({ ok: true, result: { artifactId, revision: { headerVersion: 2, bodyVersion: 2 } } });
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision: revision }, context)).toMatchObject({ ok: false, errorCode: 'version_mismatch' });
    expect(boundary.read()?.body).toBe('after');
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision: { headerVersion: 2, bodyVersion: 2 } }, context))
      .toEqual({ ok: true, result: { artifactId, deleted: true } });
    expect(await executor.execute('artifact.delete', { artifactId, expectedRevision: revision }, context)).toMatchObject({ ok: false, errorCode: 'not_found' });
  });
  it('offers owner public-link audit as an approval-default egress read', () => {
    const actionId = 'artifact.public_link.audit' as ActionId;
    expect(ActionIdSchema.safeParse(actionId).success).toBe(true);
    const spec = getActionSpec(actionId);
    expect(spec.sideEffectClass).toBe('read');
    expect(spec.safety).toBe('safe');
    expect(spec.inputSchema.safeParse({ artifactId: 'artifact', shareId: 'share' }).success).toBe(true);
    expect(spec.inputSchema.safeParse({ artifactId: 'artifact', shareId: 'share', accountId: 'foreign' }).success).toBe(false);
    expect(resolveActionApprovalRouting({ actionId, spec, context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
    expect(resolveActionApprovalRouting({ actionId, spec, context: { surface: 'ui', authority: 'present_user' } }).required).toBe(false);
  });
  it('keeps public-link material out of Action inputs and requires approval by default', () => {
    for (const id of ['artifact.public_link.create', 'artifact.public_link.list', 'artifact.public_link.revoke'] as const) {
      expect(ActionIdSchema.safeParse(id).success).toBe(true);
      const spec = getActionSpec(id as ActionId);
      const input = id.endsWith('revoke') ? { artifactId: 'artifact-1', shareId: 'share-1' } : { artifactId: 'artifact-1' };
      expect(spec.inputSchema.safeParse(input).success).toBe(true);
      expect(spec.inputSchema.safeParse({ ...input, secret: 'must-remain-local' }).success).toBe(false);
      if (id === 'artifact.public_link.create') expect(spec.inputSchema.safeParse({ ...input, expiresAt: 0 }).success).toBe(true);
      expect(spec.sideEffectClass).toBe(id === 'artifact.public_link.list' ? 'read' : 'write');
      expect(resolveActionApprovalRouting({ actionId: id as ActionId, spec,
        context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(true);
      expect(spec.outputSchema.safeParse({ publicShare: { secret: 'must-remain-local' } }).success).toBe(false);
    }
  });
  it.each(['artifact.public_link.create', 'session.public_link.create'] as const)('returns %s URL to the caller while redacting shared observations', async actionId => {
    const settings = { id: 'share', expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' };
    const output = actionId === 'artifact.public_link.create'
      ? { publicShare: { ...settings, subject: { kind: 'artifact', id: 'artifact' } }, url: 'https://public.example/s/lookup#k=SECRET_FOR_CALLER' }
      : { id: settings.id, expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, updatedAt: 1, url: 'https://public.example/s/lookup#k=SECRET_FOR_CALLER' };
    const observeActionExecution = vi.fn(async () => {});
    const executor = createActionExecutor({ artifactAction: async () => output, sessionAccessAction: async () => output,
       interceptActionExecution: async ({ input }) => ({ status: 'continue', input }),
      observeActionExecution });
    const result = await executor.execute(actionId, actionId === 'artifact.public_link.create' ? { artifactId: 'artifact' } : { sessionId: 'session' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } });
    expect(result).toEqual({ ok: true, result: actionId === 'artifact.public_link.create'
      ? { ...output, publicShare: { ...output.publicShare, networkOff: false } } : output });
    expect(observeActionExecution).toHaveBeenCalled();
    expect(JSON.stringify(observeActionExecution.mock.calls)).not.toContain('SECRET_FOR_CALLER');
  });
  it.each(['artifact.public_link.create', 'session.public_link.create'] as const)('publishes %s for an agent once the user waives its Ask (no present-user floor)', async actionId => {
    let published = false;
    const publish = async () => { published = true; return actionId === 'artifact.public_link.create'
      ? { publicShare: { id: 'share', subject: { kind: 'artifact', id: 'artifact' }, expiresAt: null, maxUses: null,
          useCount: 0, isConsentRequired: false, createdAt: 1, updatedAt: 1, keyDerivation: 'fragment_v1' }, url: 'https://public.example/s/link' }
      : { id: 'share', expiresAt: null, maxUses: null, useCount: 0, isConsentRequired: false, updatedAt: 1, url: 'https://public.example/s/link' }; };
    const executor = createActionExecutor({ artifactAction: publish, sessionAccessAction: publish,

      approvalsCreate: async () => ({ artifactId: 'approval' }) });
    const actionsSettings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } });
    const result = await executor.execute(actionId, actionId === 'artifact.public_link.create'
      ? { artifactId: 'artifact' } : { sessionId: 'session' },
      { surface: 'agent', authority: 'account_automation', serverId: 'home', runtimeAccountId: 'account',
        defaultSessionId: 'session', actionRequestId: 'share',
        actionCaller: { kind: 'session', sessionId: 'session', starterDepth: 0, turnDepth: 0 }, actionsSettings });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(published).toBe(true);
  });
  it('offers reads and approval-based writes to Agents, MCP and CLI through the canonical catalog', () => {
    for (const id of ids) {
      expect(ActionIdSchema.safeParse(id).success).toBe(true);
      const spec = getActionSpec(id as ActionId);
      expect(spec.surfaces).toMatchObject({ agent: true, mcp: true, cli: true, ui: true });
      expect(spec.requiredAuthority).toBe('account_automation');
      const read = ['artifact.get', 'artifact.list', 'artifact.revisions.list', 'storage.inventory.read'].includes(id);
      expect(spec.safety).toBe(read ? 'safe' : 'danger');
      expect(resolveActionApprovalRouting({ actionId: id as ActionId, spec,
        context: { surface: 'agent', authority: 'account_automation' } }).required).toBe(!read);
    }
  });

  it('settles quota refusal without losing the configured budget details', async () => {
    const quota = { ok: false, errorCode: 'quota_exceeded', error: 'quota_exceeded',
      details: { budget: 'account', limitBytes: 100, usedBytes: 110 } };
    const executor = createActionExecutor({ artifactAction: async () => quota } as unknown as ActionExecutorDeps);
    expect(await executor.execute('artifact.create' as ActionId, { header: { title: 'Test' }, body: 'text' },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } })).toMatchObject(quota);
  });

  it('requires a read revision for destructive mutation and refuses caller-authored publish provenance', () => {
    expect(getActionSpec('artifact.delete' as ActionId).inputSchema.safeParse({ artifactId: 'artifact-1' }).success).toBe(false);
    expect(getActionSpec('artifact.publish_from_file' as ActionId).inputSchema.safeParse({ path: 'result.md',
      source: { sessionId: 'foreign', machineId: 'foreign', path: '/private' } }).success).toBe(false);
  });

  it('accepts one caller-workspace upload path instead of text and refuses ambiguous or caller-authored blob inputs', () => {
    for (const id of ['artifact.create', 'artifact.update'] as const) {
      const spec = getActionSpec(id);
      const identity = id === 'artifact.update' ? { artifactId: 'artifact-1', expectedRevision: { headerVersion: 1, bodyVersion: 1 } } : {};
      expect(spec.inputSchema.safeParse({ ...identity, header: {}, uploadPath: 'images/result.png', mime: 'image/png' }).success).toBe(true);
      expect(spec.inputSchema.safeParse({ ...identity, header: {}, body: 'text', uploadPath: 'images/result.png' }).success).toBe(false);
      expect(spec.inputSchema.safeParse({ ...identity, header: {}, body: { blobId: 'foreign' } }).success).toBe(false);
    }
  });

  it('restores Board list and Inbox membership from the historical body, not the displaced header', () => {
    const current = createWorkBoardV1({ id: 'board-1', name: 'Current' });
    const historical = { ...current, name: 'Prior', pinnedInSessions: true,
      source: { picked: [], sections: ['needs_you'] } };
    const header = prepareArtifactHeaderForRevisionV1({ artifactId: current.id,
      header: { ...buildWorkBoardArtifactHeaderV1(current), source: { sessionId: 'session-1' } },
      body: JSON.stringify(historical), expectedRevision: { headerVersion: 2, bodyVersion: 2 },
      nextRevision: { headerVersion: 3, bodyVersion: 3 } });
    expect(readWorkBoardArtifactSummaryV1(current.id, header)).toEqual({
      id: 'board-1', name: 'Prior', pinnedInSessions: true, source: { sections: ['needs_you'] },
      counts: { widgets: 0, picked: 0, filtered: true },
    });
    expect(header).not.toHaveProperty('source');
  });
  it('restores Workflow preview labels from the selected definition rather than its displaced header', () => {
    const definitionId = '11111111-1111-4111-8111-111111111111';
    const header = prepareArtifactHeaderForRevisionV1({ artifactId: definitionId,
      header: { kind: 'workflow-definition.v1', definitionId, revision: { headerVersion: 2, bodyVersion: 2 },
        metadata: { title: 'Workflow' }, previewSteps: ['Displaced step'] },
      body: JSON.stringify({ kind: 'workflow-definition.v1', definition: { version: 1,
        defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
        blocks: [{ kind: 'step', id: 'prior', document: { text: 'Historical step', references: [], attachments: [] },
          input: [], result: { kind: 'text' } }] } }),
      expectedRevision: { headerVersion: 2, bodyVersion: 2 }, nextRevision: { headerVersion: 3, bodyVersion: 3 } });
    expect(header.previewSteps).toEqual(['Historical step']);
    expect(header.revision).toEqual({ headerVersion: 3, bodyVersion: 3 });
  });
});

describe('documents that can start work, saved by an Agent or an external MCP client', () => {
  const artifactId = '11111111-1111-4111-8111-111111111111';
  const waived = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: Object.fromEntries(
    ['artifact.create', 'artifact.update', 'artifact.publish_from_file', 'artifact.revisions.restore']
      .map(id => [id, ['agent', 'mcp', 'plugin', 'ui']]).concat([['approval.request.decide', ['agent']]])) });
  const callers = {
    agent: { surface: 'agent', authority: 'account_automation', defaultSessionId: 'session-1', defaultSessionMachineId: 'machine-1',
      actionCaller: { kind: 'session', sessionId: 'session-1', starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default',
      actionRequestId: 'request-1', sessionInputSource: { sourceSessionId: 'session-1', sourceTurnId: 'turn-1', via: 'action' } },
    // A step of a Workflow, whoever wrote and started it.
    workflow: { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId: 'run-1' } },
    mcp: { surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' } },
    plugin: { surface: 'plugin', authority: 'account_automation', actionCaller: { kind: 'plugin', pluginId: 'acme.notes' } },
    person: { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' } },
  } as const satisfies Record<string, ActionExecutorContext>;
  const kinds = [
    ['workflow-definition.v1', 'workflow.definition.create', 'workflow.definition.update'],
    ['role.v1', 'roles.create', 'roles.update'],
    ['launch-profile.v1', 'launch_profiles.create', 'launch_profiles.save'],
    ['crew.v1', 'crews.create', 'crews.update'],
    ['prompt_bundle.v2', 'skills.create', 'prompt_bundle.update'],
  ] as const;

  /** The keyholding Artifact store is the boundary: it opens the stored document and records each write. */
  function setup(kind: string) {
    const writes: string[] = [];
    const requests = new Map<string, unknown>();
    const revision = { headerVersion: 2, bodyVersion: 2 };
    const executor = createActionExecutor({ randomUUID: () => '44444444-4444-4444-8444-444444444444',
      artifactAction: async ({ actionId }) => {
        if (actionId === 'artifact.get') return { artifact: { ...usageNoticeArtifact(), artifactId, revision,
          header: ArtifactHeaderMetadataV1Schema.parse({ kind, title: 'Release' }), body: '{}' } };
        writes.push(actionId);
        return { artifactId, revision: { headerVersion: 3, bodyVersion: 3 } };
      },
      approvalsCreate: async ({ request, prepareNewRequest }) => {
        const saved = await prepareNewRequest?.('ask-1') ?? request;
        requests.set('ask-1', saved);
        return { artifactId: 'ask-1', request: saved };
      },
      approvalsGet: async ({ artifactId: id }) => requests.get(id) ?? null,
      approvalsUpdate: async ({ artifactId: id, request }) => { requests.set(id, request); return { ok: true }; },
      isApprovalExecutionOriginCurrent: async () => true,
      readActionsSettings: () => waived });
    const run = (caller: keyof typeof callers, actionId: ActionId, input: unknown) => executor.execute(actionId, input, {
      ...callers[caller], runtimeAccountId: 'owner', expectedAccountId: 'owner', serverId: 'home', actionsSettings: waived });
    return { writes, requests, revision, run };
  }
  const workflowBody = (change: Record<string, unknown>) => JSON.stringify({ kind: 'workflow-definition.v1',
    definition: { version: 1, ...change, blocks: [] } });

  it.each([
    ['agent', 'a looser approval profile', { approvalProfileId: 'builtin:allow-everything' }],
    ['agent', 'a wider permission', { permissionMode: 'yolo' }],
    ['mcp', 'a looser approval profile', { approvalProfileId: 'builtin:allow-everything' }],
  ] as const)('refuses an update by %s that saves a Workflow with %s after the Ask was waived', async (caller, _what, change) => {
    const { run, writes, revision } = setup('workflow-definition.v1');
    expect(await run(caller, 'artifact.update', { artifactId, expectedRevision: revision,
      header: { kind: 'workflow-definition.v1', title: 'Release' }, body: workflowBody(change) }))
      .toMatchObject({ ok: false, errorCode: 'artifact_typed_action_required', details: { actionId: 'workflow.definition.update' } });
    expect(writes).toEqual([]);
  });

  it.each(kinds)('sends an Agent and an MCP client to the own Actions of %s for each generic write', async (kind, create, update) => {
    for (const caller of ['agent', 'mcp'] as const) {
      const { run, writes, revision } = setup(kind);
      const header = { kind, title: 'Release' };
      expect(await run(caller, 'artifact.create', { header, body: '{}' })).toMatchObject({ ok: false, details: { kind, actionId: create } });
      expect(await run(caller, 'artifact.create', { header, body: '{}', owner: { kind: 'team', teamId: 'team-1' } }))
        .toMatchObject({ ok: false, details: { actionId: create }, error: `Use ${create} to save this kind of document.` });
      expect(await run(caller, 'artifact.publish_from_file', { path: 'release.json', kind })).toMatchObject({ ok: false, details: { actionId: create } });
      expect(await run(caller, 'artifact.update', { artifactId, expectedRevision: revision, header, body: '{}' }))
        .toMatchObject({ ok: false, details: { actionId: update } });
      // The stored document decides, not only the kind the write names.
      expect(await run(caller, 'artifact.update', { artifactId, expectedRevision: revision, header: { kind: 'markdown', title: 'Release' }, body: '{}' }))
        .toMatchObject({ ok: false, details: { actionId: update } });
      expect(writes).toEqual([]);
    }
  });

  it('keeps the person when an Agent files the request itself and may decide requests', async () => {
    const { run, writes, requests, revision } = setup('workflow-definition.v1');
    const header = { kind: 'workflow-definition.v1', title: 'Release' };
    const request = { summary: 'Save the release Workflow', createdBy: { surface: 'agent', sessionId: 'session-1' } };
    expect(await run('agent', 'approval.request.create', { ...request, actionId: 'artifact.update',
      actionArgs: { artifactId, expectedRevision: revision, header, body: '{}' } }))
      .toMatchObject({ ok: false, errorCode: 'artifact_typed_action_required' });
    expect(requests.size).toBe(0);
    const asked = await run('agent', 'approval.request.create', { ...request, actionId: 'artifact.revisions.restore',
      actionArgs: { artifactId, bodyVersion: 1, expectedRevision: revision } });
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { artifactId: 'ask-1' } });
    expect(requests.get('ask-1')).toMatchObject({ deciderRequirement: 'person' });
    expect(await run('agent', 'approval.request.decide', { artifactId: 'ask-1', decision: 'approve' }))
      .toMatchObject({ ok: false, errorCode: 'present_user_required' });
    expect(writes).toEqual([]);
  });

  it('treats a Workflow step like an Agent', async () => {
    const { run, writes, revision } = setup('role.v1');
    expect(await run('workflow', 'artifact.update', { artifactId, expectedRevision: revision, header: { kind: 'role.v1', title: 'Release' }, body: '{}' }))
      .toMatchObject({ ok: false, details: { actionId: 'roles.update' } });
    expect(writes).toEqual([]);
  });

  it.each(['agent', 'mcp'] as const)('asks a person before %s restores an earlier Workflow, although the Ask was waived', async caller => {
    const { run, writes, requests, revision } = setup('workflow-definition.v1');
    const asked = await run(caller, 'artifact.revisions.restore', { artifactId, bodyVersion: 1, expectedRevision: revision });
    expect(asked, JSON.stringify(asked)).toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'ask-1' } });
    expect(writes).toEqual([]);
    expect(requests.get('ask-1')).toMatchObject({ actionId: 'artifact.revisions.restore', deciderRequirement: 'person' });
  });

  it('keeps a person’s and a plugin’s saves, a person’s restore, and an Agent’s ordinary documents', async () => {
    for (const caller of ['person', 'plugin'] as const) for (const [kind] of kinds) {
      const { run, writes, revision } = setup(kind);
      const header = { kind, title: 'Release' };
      const created = await run(caller, 'artifact.create', { header, body: '{}' });
      expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { artifactId } });
      expect(await run(caller, 'artifact.update', { artifactId, expectedRevision: revision, header, body: '{}' })).toMatchObject({ ok: true, result: { artifactId } });
      if (caller === 'person') expect(await run(caller, 'artifact.revisions.restore', { artifactId, bodyVersion: 1, expectedRevision: revision }))
        .toMatchObject({ ok: true, result: { artifactId } });
      expect(writes).toEqual(['artifact.create', 'artifact.update', ...(caller === 'person' ? ['artifact.revisions.restore'] : [])]);
    }
    const { run, writes, revision } = setup('markdown');
    const header = { kind: 'markdown', title: 'Notes' };
    for (const [id, input] of [['artifact.create', { header, body: 'Notes' }],
      ['artifact.update', { artifactId, expectedRevision: revision, header, body: 'Notes' }],
      ['artifact.revisions.restore', { artifactId, bodyVersion: 1, expectedRevision: revision }]] as const) {
      expect(await run('agent', id, input)).toMatchObject({ ok: true, result: { artifactId } });
    }
    expect(writes).toEqual(['artifact.create', 'artifact.update', 'artifact.revisions.restore']);
  });
});
