import { describe, expect, it } from 'vitest';

import { isRequesterAppCliSessionStartV1 } from '../approvals/resolveApprovalExecutor.js';
import { ApprovalRequestV2Schema } from '../approvals/approvalRequestV1.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';

const target = { serverId: 'srv_home', machineId: 'guest' };
const start = {
  creationKey: 'pool-session',
  executionTarget: target,
  directory: { kind: 'path', path: '/workspace' },
  agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
  sessionPlacement: { kind: 'machine', target },
};
const context = { surface: 'cli', authority: 'present_user', serverId: 'home', serverIdentityId: 'srv_home',
  runtimeAccountId: 'requester', actionRequestId: 'start-on-pool-computer' } as const;

function setup(custodianAccountId: string, sessionStart?: 'scoped' | 'run_only') {
  const custodian = { accountId: custodianAccountId, displayName: 'Custodian' };
  const effectiveAccessClass = sessionStart ? 'restricted' : 'full';
  const stored: ReturnType<typeof ApprovalRequestV2Schema.parse>[] = [];
  const deps = {
    machineAccessAction: async () => ({ machineId: target.machineId, custodian, canManage: custodianAccountId === 'requester',
      access: { custodian, role: 'use', resourceMode: 'e2ee', accessState: 'ready', effectiveAccessClass, sessionStart },
      ownDirectGrant: false, ownAccessSources: [], grants: [] }),
    approvalsCreate: async ({ request }: Parameters<NonNullable<ActionExecutorDeps['approvalsCreate']>>[0]) => {
      stored.push(ApprovalRequestV2Schema.parse(request));
      return { artifactId: 'requester-ask' };
    },
  } satisfies Pick<ActionExecutorDeps, 'machineAccessAction' | 'approvalsCreate'>;
  return { executor: createActionExecutor(deps as ActionExecutorDeps), stored };
}

describe('terminal Team Preset Session start after the computer is enrolled', () => {
  it('uses the ordinary start path for the requester’s own Full computer', async () => {
    const { executor, stored } = setup('requester');
    await expect(executor.requestRequesterAppSessionStart(start, context)).resolves.toEqual({ kind: 'own_direct' });
    expect(stored).toEqual([]);
  });

  it.each([['another-account', undefined], ['requester', 'run_only']] as const)(
    'refuses a direct start for custodian %s with Home disposition %s', async (custodian, disposition) => {
      const { executor, stored } = setup(custodian, disposition);
      await expect(executor.requestRequesterAppSessionStart(start, context))
        .resolves.toMatchObject({ ok: false, errorCode: 'target_unavailable', effectAttempted: false });
      expect(stored).toEqual([]);
    });

  it('keeps another custodian’s Scoped start in the requester’s own App', async () => {
    const { executor, stored } = setup('another-account', 'scoped');
    await expect(executor.requestRequesterAppSessionStart(start, context))
      .resolves.toMatchObject({ ok: true, result: { kind: 'approval_request_created', artifactId: 'requester-ask' } });
    expect(stored).toHaveLength(1);
    expect(isRequesterAppCliSessionStartV1(stored[0])).toBe(true);
    expect(stored[0]).toMatchObject({ actionArgs: start, executionOriginV1: { accountId: 'requester' },
      preview: { requesterCredentialDisclosure: { fullSignIn: false, custodian: { accountId: 'another-account' } } } });
  });
});
