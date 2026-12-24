import { describe, expect, it } from 'vitest';

import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1, setScopedActionApprovalPreference } from './actionSettings.js';
import { getActionSpec } from './actionSpecs.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';
import {
  ApprovalProfileV1Schema,
  EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
  EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1,
  getBuiltInApprovalProfileV1,
  isExternalRestrictedApprovalProfileIdV1,
  resolveAutomationRunSourceKindV1,
  resolveDefaultSessionApprovalProfileIdForSource,
} from './approvalProfiles.js';
import { buildSessionSpawnNewArgs } from './executor/sessionSpawn.js';
import {
  AutomationAuthoredPullRequestTriggerSchema,
  AutomationPluginEventDefinitionTriggerSchema,
} from '../automations/automationTriggerDefinition.js';

describe('External / Restricted built-in ApprovalProfileV1 preset (U2)', () => {
  it('holds a sensitive clipboard read under the implicit outside-event default', () => {
    const actionId = 'computer.clipboard.read';
    const settings = normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [actionId]: ['agent'] } });
    const route = (newSessionApprovalProfileId?: string) => resolveActionApprovalRouting({
      actionId, settings, spec: getActionSpec(actionId),
      context: { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'workflowRun', runId: 'run' },
        newSessionApprovalProfileId },
    });
    expect(route().required).toBe(false);
    expect(route(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).toMatchObject({
      required: true, approvalProfileSource: 'outside_start',
    });
  });

  it('restricts a pull request trigger but not a conversation whose people the owner chose', () => {
    const cause = { kind: 'conversation', occurrenceKey: 'telegram:update:1', occurredAt: 1 } as const;
    expect(resolveAutomationRunSourceKindV1(cause)).toBe('interactive');
    expect(resolveAutomationRunSourceKindV1({ ...cause, triggerId: 'pull-request-comments' })).toBe('external_channel');
  });

  it('exposes a schema-valid built-in preset and resolves it without affecting legacy missing IDs', () => {
    expect(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID).toBe('builtin:external_restricted');
    expect(ApprovalProfileV1Schema.safeParse(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1).success).toBe(true);
    expect(isExternalRestrictedApprovalProfileIdV1(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).toBe(true);
    expect(isExternalRestrictedApprovalProfileIdV1('custom:other')).toBe(false);
    expect(isExternalRestrictedApprovalProfileIdV1(null)).toBe(false);

    expect(getBuiltInApprovalProfileV1(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).toEqual(
      EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1,
    );
    expect(bindApprovalProfileV1([], EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID)).toEqual({
      profile: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_V1,
      resolution: { status: 'available', requestedId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
    });

    for (const legacyId of ['deleted', 'builtin:full-trust', 'builtin:read-propose']) {
      expect(getBuiltInApprovalProfileV1(legacyId)).toBeNull();
      expect(bindApprovalProfileV1([], legacyId)).toEqual({
        profile: null,
        resolution: { status: 'missing', requestedId: legacyId },
      });
    }
  });

  it('tightens outbound sends, memory writes, and mutating/dangerous Actions even when Account auto-allow waivers exist', () => {
    const restrictedActionIds = [
      'session.message.send',
      'execution.run.send',
      'memory.remember',
      'memory.update',
      'memory.forget',
      'deployments.deploy',
      'session.stop',
    ] as const;

    let settings = normalizeActionsSettingsV1({
      v: 1,
      actions: {},
      approvalWaivedSurfaces: Object.fromEntries(restrictedActionIds.map(id => [id, ['agent', 'mcp', 'plugin']])),
    });
    settings = setScopedActionApprovalPreference({
      settings,
      actionId: 'deployments.deploy',
      scope: { kind: 'environment', environmentId: 'prod' },
      surface: 'agent',
      mode: 'waived',
    });

    const restrictedContext = {
      surface: 'agent' as const,
      authority: 'account_automation' as const,
      approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
    };

    for (const actionId of restrictedActionIds) {
      const decision = resolveActionApprovalRouting({
        actionId,
        spec: getActionSpec(actionId),
        settings,
        context: restrictedContext,
        ...(actionId === 'deployments.deploy'
          ? { approvalScope: { kind: 'environment' as const, environmentId: 'prod' } }
          : {}),
      });
      expect(decision, `expected ${actionId} to require person approval under External / Restricted`).toMatchObject({
        required: true,
        profile: { status: 'available', requestedId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
      });
    }

    // Without the restricted profile, the Account waiver applies as before.
    const normalDecision = resolveActionApprovalRouting({
      actionId: 'session.message.send',
      spec: getActionSpec('session.message.send'),
      settings,
      context: { surface: 'agent', authority: 'account_automation' },
    });
    expect(normalDecision.required).toBe(false);
  });

  it('does not block read-only Actions and still prevents agent self-weakening of the Session approval profile', () => {
    const settings = normalizeActionsSettingsV1({
      v: 1,
      actions: {},
      approvalWaivedSurfaces: {
        'session.approval_profile.set': ['agent'],
        'session.spawn_new': ['agent'],
      },
    });
    const restrictedContext = {
      surface: 'agent' as const,
      authority: 'account_automation' as const,
      approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
    };

    const readDecision = resolveActionApprovalRouting({
      actionId: 'memory.read',
      spec: getActionSpec('memory.read'),
      settings,
      context: restrictedContext,
    });
    expect(readDecision.required).toBe(false);

    // Agent trying to switch its own Session back to Account default (null) must still require person approval.
    const selfWeakenDecision = resolveActionApprovalRouting({
      actionId: 'session.approval_profile.set',
      spec: getActionSpec('session.approval_profile.set'),
      settings,
      input: { approvalProfileId: null },
      context: restrictedContext,
    });
    expect(selfWeakenDecision.required).toBe(true);
  });
});

describe('resolveDefaultSessionApprovalProfileIdForSource and trigger schemas (U2)', () => {
  it('defaults untrusted external sources to External / Restricted and interactive sessions to undefined', () => {
    for (const sourceKind of [
      'webhook',
      'external_channel',
      'external_event',
      'github_event',
      'mcp_event',
      'folder_drop',
      'plugin_event',
    ] as const) {
      expect(resolveDefaultSessionApprovalProfileIdForSource({ sourceKind })).toBe(
        EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
      );
    }

    expect(resolveDefaultSessionApprovalProfileIdForSource({ sourceKind: 'interactive' })).toBeUndefined();
    expect(resolveDefaultSessionApprovalProfileIdForSource({ sourceKind: 'schedule' })).toBeUndefined();
  });

  it('respects user-configured per-source defaultApprovalProfileId overrides including explicit null opt-out', () => {
    expect(
      resolveDefaultSessionApprovalProfileIdForSource({
        sourceKind: 'webhook',
        defaultApprovalProfileId: 'custom:github-triage',
      }),
    ).toBe('custom:github-triage');

    expect(
      resolveDefaultSessionApprovalProfileIdForSource({
        sourceKind: 'external_channel',
        defaultApprovalProfileId: null,
      }),
    ).toBeNull();

    expect(
      resolveDefaultSessionApprovalProfileIdForSource({
        sourceKind: 'interactive',
        defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
      }),
    ).toBe(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
  });

  it('accepts optional defaultApprovalProfileId on event and PR trigger definitions', () => {
    const prParsed = AutomationAuthoredPullRequestTriggerSchema.safeParse({
      kind: 'prComment',
      pullRequest: { repository: 'happier-dev/happier', number: 42 },
      defaultApprovalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID,
    });
    expect(prParsed.success).toBe(true);
    if (prParsed.success) {
      expect(prParsed.data.defaultApprovalProfileId).toBe(EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID);
    }

    const pluginEventParsed = AutomationPluginEventDefinitionTriggerSchema.safeParse({
      kind: 'pluginEvent',
      eventRef: { pluginId: 'com.acme.github', localId: 'issues-opened' },
      sourceInstanceId: 'src-1',
      sourceContractVersion: 1,
      sourceConfig: {},
      displayLabel: 'GitHub issues',
      observationTransport: {
        kind: 'checkpointedPull',
        watcherMaterializationRef: {
          machineId: 'machine-1',
          materializationId: 'mat-1',
          pluginId: 'com.acme.github',
        },
      },
      filter: null,
      maximumObservationAgeMs: null,
      defaultApprovalProfileId: 'custom:issues-profile',
    });
    expect(pluginEventParsed.success).toBe(true);
    if (pluginEventParsed.success) {
      expect(pluginEventParsed.data.defaultApprovalProfileId).toBe('custom:issues-profile');
    }
  });

  it('separates ordinary plugin births from admitted channel and event profiles', () => {
    const baseData = {
      creationKey: 'ext-birth-1',
    };

    // A plugin identity alone does not establish a verified external channel.
    const pluginBirth = buildSessionSpawnNewArgs(baseData, {
      surface: 'plugin',
      authority: 'account_automation',
      actionCaller: { kind: 'plugin', pluginId: 'com.acme.slack' },
    });
    expect(pluginBirth).toMatchObject({ ok: true, args: { approvalProfileId: undefined } });

    // Verified channel ingress already materializes its admitted selection in the operand.
    const admittedChannelBirth = buildSessionSpawnNewArgs(
      { ...baseData, approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID },
      { surface: 'plugin', authority: 'account_automation',
        actionCaller: { kind: 'plugin', pluginId: 'com.acme.slack' } },
    );
    expect(admittedChannelBirth).toMatchObject({ ok: true, args: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } });

    // Explicit override on data or context is respected.
    const pluginOverride = buildSessionSpawnNewArgs(
      { ...baseData, approvalProfileId: 'custom:slack-triage' },
      {
        surface: 'plugin',
        authority: 'account_automation',
        actionCaller: { kind: 'plugin', pluginId: 'com.acme.slack' },
      },
    );
    expect(pluginOverride).toMatchObject({ ok: true, args: { approvalProfileId: 'custom:slack-triage' } });

    // Explicit null opt-out on data or context is respected (not replaced by builtin:external_restricted).
    const pluginOptOutData = buildSessionSpawnNewArgs(
      { ...baseData, approvalProfileId: null },
      {
        surface: 'plugin',
        authority: 'account_automation',
        actionCaller: { kind: 'plugin', pluginId: 'com.acme.slack' },
      },
    );
    expect(pluginOptOutData).toMatchObject({ ok: true, args: { approvalProfileId: null } });

    const pluginOptOutContext = buildSessionSpawnNewArgs(baseData, {
      surface: 'plugin',
      authority: 'account_automation',
      actionCaller: { kind: 'plugin', pluginId: 'com.acme.slack' },
      approvalProfileId: null,
    });
    expect(pluginOptOutContext).toMatchObject({ ok: true, args: { approvalProfileId: null } });

    // Verified external event automation run defaults to External / Restricted.
    const eventRunCaller = {
      kind: 'automationRun' as const,
      runId: 'run-evt-1',
      automationId: 'auto-1',
      cause: {
        kind: 'trigger' as const,
        triggerId: 'trig-1',
        triggerRevision: 1,
        triggerKind: 'pluginEvent' as const,
        occurrenceKey: 'occ-1',
        occurredAt: 1_700_000_000_000,
        evidence: {
          eventRef: { pluginId: 'com.acme.github', localId: 'issues-opened' },
          sourceSelectorId: 'sel-1',
        },
      },
    };
    const eventBirth = buildSessionSpawnNewArgs(
      { creationKey: 'automation-run:run-evt-1' },
      { authority: 'account_automation', actionCaller: eventRunCaller },
    );
    expect(eventBirth).toMatchObject({ ok: true, args: { approvalProfileId: EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID } });

    const eventOptOut = buildSessionSpawnNewArgs(
      { creationKey: 'automation-run:run-evt-1' },
      { authority: 'account_automation', actionCaller: eventRunCaller, approvalProfileId: null },
    );
    expect(eventOptOut).toMatchObject({ ok: true, args: { approvalProfileId: null } });

    // Scheduled automation run and interactive user births stay undefined when omitted.
    const scheduleBirth = buildSessionSpawnNewArgs(
      { creationKey: 'automation-run:run-sched-1' },
      {
        authority: 'account_automation',
        actionCaller: {
          kind: 'automationRun',
          runId: 'run-sched-1',
          automationId: 'auto-2',
          cause: {
            kind: 'trigger',
            triggerId: 'trig-2',
            triggerRevision: 1,
            triggerKind: 'schedule',
            occurrenceKey: 'occ-2',
            occurredAt: 1_700_000_000_000,
            evidence: { scheduledFor: 1_700_000_000_000 },
          },
        },
      },
    );
    expect(scheduleBirth).toMatchObject({ ok: true, args: { approvalProfileId: undefined } });

    const interactiveBirth = buildSessionSpawnNewArgs(baseData, {
      surface: 'ui',
      authority: 'present_user',
    });
    expect(interactiveBirth).toMatchObject({ ok: true, args: { approvalProfileId: undefined } });
  });
});
