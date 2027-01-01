import { SESSION_SPAWN_NEW_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { describe, expect, it } from 'vitest';

import { matchesInstalledRestrictedSpawnBinding, matchesInstalledRestrictedWorkflowStartScope } from './restrictedMachineCredentialScope';

const machineId = 'owners-full-computer';
const installationId = '11c4d65c-d3b7-4868-a416-b18d9ee29c1c';
const homeId = `srv_${'r'.repeat(32)}`;
const owner = 'computer-owner';

const guestStart = ExternalActionExecutionAuthorizationV1Schema.parse({
  v: 1,
  token: 'test-home-authorization',
  binding: {
    serverIdentityId: homeId,
    machineId,
    installationId,
    accountId: 'encrypted-guest',
    custodianAccountId: owner,
    authentication: { kind: 'account', tokenEpoch: 0 },
    accountEncryptionMode: 'e2ee',
    admittedMachineRole: 'use',
    actionId: WORKFLOW_RUN_START_ACTION_ID_V1,
    requestId: 'guest-workflow-start',
    requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId },
    restrictedTarget: true,
    restrictedWorkflowStart: true,
    workflowRequesterConfirmation: {
      runId: '7be4d65c-d3b7-4868-a416-b18d9ee29c1c',
      inputDigest: 'b'.repeat(43),
      requesterDisclosure: { custodianAccountId: owner, effectiveAccessClass: 'restricted' },
    },
  },
  requesterAccountContext: {
    kind: 'installation_sealed_v1',
    installationId,
    ciphertext: 'sealed-workflow-start-test-input',
  },
});

describe('installed pressed Workflow start admission', () => {
  it('accepts a guest’s scoped encrypted start on an App-paired Full computer', () => {
    expect(matchesInstalledRestrictedWorkflowStartScope(undefined, guestStart)).toBe(true);
  });

  it('accepts a plain guest start sealed to the named installation', () => {
    const plainGuestStart = ExternalActionExecutionAuthorizationV1Schema.parse({
      ...guestStart,
      binding: { ...guestStart.binding, accountEncryptionMode: 'plain' },
    });
    expect(matchesInstalledRestrictedWorkflowStartScope(undefined, plainGuestStart)).toBe(true);
  });

  it('requires an installation-bound carrier and refuses a malformed Restricted sign-in', () => {
    expect(matchesInstalledRestrictedWorkflowStartScope(undefined, { ...guestStart, requesterAccountContext: undefined })).toBe(false);
    expect(matchesInstalledRestrictedWorkflowStartScope(undefined, {
      ...guestStart,
      requesterAccountContext: { ...guestStart.requesterAccountContext!, installationId: 'other-installation' },
    })).toBe(false);
    expect(matchesInstalledRestrictedWorkflowStartScope(null, guestStart)).toBe(false);
  });

  it('accepts the same start on its Restricted installation and refuses another installation', () => {
    const scope = { v: 1, homeId, machineId, installationId } as const;
    expect(matchesInstalledRestrictedWorkflowStartScope(scope, guestStart)).toBe(true);
    expect(matchesInstalledRestrictedWorkflowStartScope({ ...scope, installationId: 'other-installation' }, guestStart)).toBe(false);
  });
});

describe('installed Workflow step Session birth', () => {
  const runId = guestStart.binding.workflowRequesterConfirmation!.runId;
  const scope = { v: 1, homeId, machineId, installationId,
    managedEnrollment: { managedId: 'managed-rental', requestId: runId, pressedWorkflow: true },
  } as const;

  it.each(['plain', 'e2ee'] as const)('keeps a pressed %s step in the exact enrolled rental Run', accountEncryptionMode => {
    const child = ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'test-home-step-authorization',
      binding: {
        serverIdentityId: homeId, machineId, installationId, accountEncryptionMode,
        accountId: 'workflow-requester', custodianAccountId: owner,
        authentication: { kind: 'account', tokenEpoch: 0 },
        actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
        requestId: `workflow:${runId}:step-record`,
        requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId },
        restrictedTarget: true,
        enrolledWorkflowRunStep: { runId, creationKey: `workflow:${runId}:step-record`, pressed: true },
        ...(accountEncryptionMode === 'e2ee' ? {
          restrictedSessionSpawnCodec: true, restrictedSpawnBeforeActionSelection: [],
        } : {}),
      },
    }).binding;

    expect(matchesInstalledRestrictedSpawnBinding(scope, child)).toBe(true);
    expect(matchesInstalledRestrictedSpawnBinding({ ...scope, machineId: 'other-machine' }, child)).toBe(false);
    expect(matchesInstalledRestrictedSpawnBinding({ ...scope, installationId: 'other-installation' }, child)).toBe(false);
    expect(matchesInstalledRestrictedSpawnBinding({ ...scope, managedEnrollment: { ...scope.managedEnrollment,
      requestId: 'a4e4d65c-d3b7-4868-a416-b18d9ee29c1c' } }, child)).toBe(false);
    const scheduled = { ...scope, managedEnrollment: { managedId: scope.managedEnrollment.managedId, requestId: runId } };
    expect(matchesInstalledRestrictedSpawnBinding(scheduled, child)).toBe(false);
    expect(matchesInstalledRestrictedSpawnBinding(scheduled, { ...child,
      enrolledWorkflowRunStep: { runId, creationKey: child.requestId } })).toBe(true);
  });
});
