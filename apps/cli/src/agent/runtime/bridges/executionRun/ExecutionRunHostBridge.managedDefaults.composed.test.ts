import { expect, it, vi } from 'vitest';

const { createBundledPluginPublicationFsFixture } = await vi.hoisted(async () => (
  import('@/plugins/projection/registry/builtIn/locators.testkit')
));

// Filesystem publication is the installed-plugin boundary; admission and selection stay real.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return createBundledPluginPublicationFsFixture(actual);
});

import { configuration } from '@/configuration';
import { runRequesterAttributionCase } from './testkit/admittedSessionRun.composed';
import { readRetainedExecutionRunRecord } from '@/daemon/executionRunRegistry';
import { ASK_ME_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfiles';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';

it('consumes the detached Account-default choice while retaining its materialized native bindings', async () => {
  await runRequesterAttributionCase('protected child', false, { directOwner: true, run: async fixture => {
    // Control: the same installed host admits an explicit native detached Run.
    const control = await fixture.start({ sessionId: null, intent: 'task',
      requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
    expect(control.runId).toEqual(expect.any(String));
    await fixture.bridge!.stop(control.runId);

    const started = await fixture.start({ sessionId: null, intent: 'task', childSelection: 'agentDefault',
      modelSelection: undefined, connectedServices: undefined,
      requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
    const retained = await readRetainedExecutionRunRecord(started.runId);
    expect(retained?.state.launch?.connectedServicesSelection).toEqual({ v: 2, bindingsByServiceId: {} });
    await fixture.bridge!.stop(started.runId);
  } });
});

it('retains the saved Account model when consuming its detached default choice', async () => {
  const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent',
    identity: { pluginId: 'test.c42.attribution', localId: 'agent' } });
  await runRequesterAttributionCase('protected child', false, { directOwner: true,
    accountSettings: { providerDefaultModelSelectionsByAgentTargetKeyV1: {
      [agentTargetKey]: { v: 1, updatedAt: 1, ref: {
        agentTargetKey, providerConnectionId: null, modelId: 'account-default-model',
      } },
    } }, run: async fixture => {
      const started = await fixture.start({ sessionId: null, intent: 'task', childSelection: 'agentDefault',
        modelSelection: undefined, connectedServices: undefined,
        requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
      const retained = await readRetainedExecutionRunRecord(started.runId);
      expect(retained?.state.launch?.modelSelection).toMatchObject({ agentTargetKey,
        providerConnectionId: null, modelId: 'account-default-model' });
      expect(retained?.state.launch?.connectedServicesSelection).toEqual({ v: 2, bindingsByServiceId: {} });
      await fixture.bridge!.stop(started.runId);
    } });
});

it('retains the organization-locked model and clears the authored Team credential in a detached Run', async () => {
  await runRequesterAttributionCase('protected child', false, { directOwner: true, run: async fixture => {
    const agentTargetKey = buildBackendTargetKeyV2({ kind: 'agent', identity: fixture.agentIdentity });
    const descriptor = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy')!;
    Object.defineProperty(configuration, 'organizationPolicy', { ...descriptor, value: {
      status: 'loaded',
      policy: { schemaVersion: 2, organization: 'Example', sessionDefaults: { locked: true,
        values: { modelByAgentTargetKey: { [agentTargetKey]: { v: 1, updatedAt: 1,
          ref: { agentTargetKey, providerConnectionId: null, modelId: 'organization-model' },
        } } },
      } },
    } });
    try {
      const started = await fixture.start({ sessionId: null, intent: 'task', modelSelection: undefined,
        connectedServices: undefined, requesterWorkAttributionV1: fixture.requesterWorkAttributionV1,
        teamCredentialModel: { kind: 'team_credential_provider_model', teamId: 'team', resourceId: 'resource',
          expectedResourceRevision: 3, deliveryMode: 'brokered', agentTargetKey, modelId: 'requester-team-model' },
      });
      const retained = await readRetainedExecutionRunRecord(started.runId);
      expect(retained?.state.launch?.modelSelection).toEqual({ agentTargetKey,
        providerConnectionId: null, modelId: 'organization-model' });
      expect(retained?.state.launch?.teamCredentialModel).toBeUndefined();
      await fixture.bridge!.stop(started.runId);
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', descriptor);
    }
  } });
});

it('keeps the organization-locked Ask me above a detached Run that names its own approval profile', async () => {
  await runRequesterAttributionCase('protected child', false, { directOwner: true, run: async fixture => {
    const startWith = async (approvalProfileId: string | null) => {
      const started = await fixture.start({ sessionId: null, intent: 'task', approvalProfileId,
        requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 });
      const state = (await readRetainedExecutionRunRecord(started.runId))?.state;
      await fixture.bridge!.stop(started.runId);
      return [state?.approvalProfileId ?? null, state?.approvalProfileTeamOrGroupDerived === true];
    };
    // Control: without a policy the person's own choice stays their own.
    expect(await startWith(ASK_ME_APPROVAL_PROFILE_ID)).toEqual([ASK_ME_APPROVAL_PROFILE_ID, false]);
    const descriptor = Object.getOwnPropertyDescriptor(configuration, 'organizationPolicy')!;
    Object.defineProperty(configuration, 'organizationPolicy', { ...descriptor, value: {
      status: 'loaded',
      policy: { schemaVersion: 2, organization: 'Example',
        sessionDefaults: { locked: true, values: { settings: { approvalInvolvement: 'ask' } } } },
    } });
    try {
      for (const chosen of [null, ASK_ME_APPROVAL_PROFILE_ID]) {
        expect(await startWith(chosen)).toEqual([ASK_ME_APPROVAL_PROFILE_ID, true]);
      }
    } finally {
      Object.defineProperty(configuration, 'organizationPolicy', descriptor);
    }
  } });
});

it('still rejects an Account-default choice combined with an explicit native reset', async () => {
  await runRequesterAttributionCase('protected child', false, { directOwner: true, run: async fixture => {
    await expect(fixture.start({ sessionId: null, intent: 'task', childSelection: 'agentDefault',
      modelSelection: null, connectedServices: undefined,
      requesterWorkAttributionV1: fixture.requesterWorkAttributionV1 }))
      .rejects.toThrow('Account default choice conflicts with an explicit child selection');
    expect(fixture.nativeDetachedOpen).not.toHaveBeenCalled();
  } });
});

it('retains the quiet choice for helpers started by a lead from an ordinary Send', async () => {
  const parentProject: {
    projectKey: string;
    defaults: import('@happier-dev/protocol/projects/projectSessionDefaultsV1').ProjectSessionDefaultsV1;
    unreadable?: boolean;
    readByLead?: import('@happier-dev/protocol/teams/managedDefaults').ManagedSessionDefaultsContext;
  } = {
    projectKey: 'accepted-project',
    defaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 5 } } },
  };
  await runRequesterAttributionCase('ordinary accepted marker', false, {
    parentRuntime: true, nativeParentTurn: true, parentProject,
    accountSettings: { coordinationHelperQuietReport: { afterMinutes: null } },
    run: async fixture => {
      await fixture.submitLeadPrompt('Delegate the inspection.');
      const first = await fixture.startAttachedFromLead();
      expect((await readRetainedExecutionRunRecord(first.runId))?.state.launch).toMatchObject({
        launchOrigin: { kind: 'session', sessionId: fixture.session.sessionId },
        tellLeadWhenQuietAfterMs: 300_000,
      });
      parentProject.defaults = {};
      const next = await fixture.startAttachedFromLead();
      expect((await readRetainedExecutionRunRecord(next.runId))?.state.launch)
        .toMatchObject({ tellLeadWhenQuietAfterMs: null });
      expect((await readRetainedExecutionRunRecord(first.runId))?.state)
        .toMatchObject({ status: 'running', launch: { tellLeadWhenQuietAfterMs: 300_000 } });

      // A shared Project belongs to a Team: its choice reaches the Run through the lead's own read.
      parentProject.readByLead = { projectDefaults: { settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } };
      const shared = await fixture.startAttachedFromLead();
      expect((await readRetainedExecutionRunRecord(shared.runId))?.state.launch).toMatchObject({ tellLeadWhenQuietAfterMs: 180_000 });
      parentProject.readByLead = undefined;

      const opened = fixture.nativeOpen.mock.calls.length + fixture.nativeDetachedOpen.mock.calls.length;
      parentProject.unreadable = true;
      await expect(fixture.startAttachedFromLead()).rejects.toThrow(/"errorCode":"defaults_unavailable"/u);
      expect(fixture.nativeOpen.mock.calls.length + fixture.nativeDetachedOpen.mock.calls.length).toBe(opened);
    },
  });
}, 60_000);

it('retains the quiet choice of the attached Run requester on another Account’s Machine', async () => {
  await runRequesterAttributionCase('protected child', false, {
    parentRuntime: true, nativeParentTurn: true, parentProject: { projectKey: 'accepted-project', defaults: {} },
    installedAccountId: 'alice', computerOwnerAccountId: 'alice', agentNativeHome: true,
    accountSettings: { coordinationHelperQuietReport: { afterMinutes: 8 } },
    run: async fixture => {
      await fixture.submitLeadPrompt('Delegate as the requester.');
      const started = await fixture.startAttachedFromLead();
      const retained = await readRetainedExecutionRunRecord(started.runId);
      expect(retained?.state.launch).toMatchObject({ tellLeadWhenQuietAfterMs: 480_000 });
      expect(retained?.state.launch.actionRequestAttributionV1?.requester).toMatchObject({ accountId: 'bob' });
    },
  });
}, 60_000);

it('uses the lead Bot’s saved interval for a helper started on another Account’s Machine', async () => {
  await runRequesterAttributionCase('protected child', false, {
    parentRuntime: true, nativeParentTurn: true, parentProject: { projectKey: 'accepted-project', defaults: {} },
    installedAccountId: 'alice', computerOwnerAccountId: 'alice', agentNativeHome: true,
    accountSettings: { coordinationHelperQuietReport: { afterMinutes: 8 } },
    parentMetadata: { bot: { kind: 'bot' }, work: { settings: { coordinationHelperQuietReport: { afterMinutes: 3 } } } },
    run: async fixture => {
      await fixture.submitLeadPrompt('Delegate as the Bot.');
      const started = await fixture.startAttachedFromLead();
      const retained = await readRetainedExecutionRunRecord(started.runId);
      expect(retained?.state.launch.actionRequestAttributionV1?.requester).toMatchObject({ accountId: 'bob' });
      expect(retained?.state.launch.tellLeadWhenQuietAfterMs).toBe(180_000);
    },
  });
}, 60_000);
