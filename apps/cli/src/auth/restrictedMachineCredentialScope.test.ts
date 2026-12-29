import { WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { describe, expect, it } from 'vitest';

import { matchesInstalledRestrictedWorkflowStartScope } from './restrictedMachineCredentialScope';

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
