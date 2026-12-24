import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { createSessionHandoffSourceExportStore } from '@/session/handoff/state/sessionHandoffSourceExportStore';
import { createSessionHandoffPrepareTargetJobStore } from '@/session/handoff/prepare/sessionHandoffPrepareTargetJobStore';
import { prepareMemberSessionHandoffImport, type MemberSessionHandoffImport } from '@/session/handoff/agentBundle/memberImport';
import { createSessionHandoffPrepareTargetActionHandler } from './prepareTarget';

// HANDOFF-MEMBER-CAPTURE-1114 V2 (owner ruling 2026-11-15): a requester without Manage
// on a separate-users Machine gets the Session import and its cwd from a member process,
// inside their own member folder. The member process is the OS identity boundary here;
// admission, the prepare job and its stores stay real.
it('imports a Can use handoff through the member, inside the member folder, and refuses any other path', async () => {
  const activeServerDir = await mkdtemp(
    join(tmpdir(), 'handoff-member-import-'),
  );
  const activePrepareJobs = new Map<string, Promise<void>>();
  try {
    const memberRoot = join(activeServerDir, 'members', 'member-a');
    await mkdir(memberRoot, { recursive: true });
    const sourceExportStore = createSessionHandoffSourceExportStore({
      activeServerDir,
    });
    for (const handoffId of ['outside', 'foreign-root', 'no-isolation', 'inside', 'full-access']) {
      const agentBundle = await sourceExportStore.writeAgentBundleFile({
        handoffId,
        agentBundle: {
          agentId: 'claude',
          remoteSessionId: 'native',
          transcriptBase64: 'e30K',
        },
      });
      await sourceExportStore.save({ handoffId, exportedAtMs: 1, sourceMachineId: 'source', targetMachineId: 'source', agentBundle });
    }
    const prepareJobStore = createSessionHandoffPrepareTargetJobStore({
      activeServerDir,
    });
    const hostImport = vi.fn(async () => {
      throw new Error('The host must not import a Can use handoff');
    });
    const memberImports: Array<
      Parameters<MemberSessionHandoffImport['import']>[0]
    > = [];
    const memberImport: MemberSessionHandoffImport = {
      workspaceRoot: memberRoot,
      agentUid: 1001,
      import: async (input) => {
        memberImports.push(input);
        return {
          remoteSessionId: 'native',
          directSource: {
            kind: 'claudeConfig',
            configDir: null,
            projectId: null,
          },
          resume: {
            directory: input.targetPath,
            agent: 'claude',
            agentTarget: {
              kind: 'agent',
              identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
            },
            resume: 'native',
            transcriptStorage: 'persisted',
            approvedNewDirectoryCreation: true,
          },
        };
      },
    };
    let fullAccess = false;
    const handler = createSessionHandoffPrepareTargetActionHandler({
      prepareJobStore,
      sourceExportStore,
      activePrepareJobs,
      prepareTargetJobLeaseOwnerId: 'member-import-test',
      runtimeConfig: { activeServerDir },
      importSessionBundle: hostImport,
      prepareMemberImport: async (context) => context?.machineAdmission
        ? prepareMemberSessionHandoffImport(context, { platform: 'linux' })
        : fullAccess ? { agentUid: memberImport.agentUid, import: memberImport.import } : memberImport,
    });
    const request = (handoffId: string, targetPath: string) => ({
      handoffId,
      sourceMachineId: 'source',
      targetMachineId: 'source',
      sourceSessionStorageMode: 'persisted' as const,
      negotiatedTransportStrategy: 'direct_peer' as const,
      targetPath,
    });
    const context = { signal: new AbortController().signal };

    expect(
      await handler.handle(request('outside', '/srv/host/.ssh'), context),
    ).toMatchObject({ ok: false, errorCode: 'workspace_private_checkout_review_required' });
    expect(await prepareJobStore.read('prepare_outside')).toBeNull();

    const targetPath = join(memberRoot, 'workspace');
    expect(await handler.handle({
      ...request('foreign-root', targetPath),
      workspaceRootPath: join(activeServerDir, 'custodian'),
      workspaceSessionRelativeCwd: 'workspace',
    }, context)).toMatchObject({ ok: false, errorCode: 'workspace_private_checkout_review_required' });
    expect(await prepareJobStore.read('prepare_foreign-root')).toBeNull();

    expect(await handler.handle(request('no-isolation', join(activeServerDir, 'custodian')), {
      ...context,
      machineAdmission: {
        actorAccountId: 'guest', custodianAccountId: 'owner',
        machineId: 'source', installationId: 'receiver', role: 'use', encryptionMode: 'plain',
      },
    })).toMatchObject({ ok: false, errorCode: 'agent_isolation_unavailable' });
    expect(await prepareJobStore.read('prepare_no-isolation')).toBeNull();

    await handler.handle(request('inside', targetPath), context);
    await Promise.all(activePrepareJobs.values());
    const job = await prepareJobStore.read('prepare_inside');
    expect(job?.lastErrorMessage).toBeUndefined();
    expect(hostImport).not.toHaveBeenCalled();
    expect(memberImports).toEqual([
      expect.objectContaining({
        targetPath,
        sessionStorageMode: 'persisted',
        bundle: expect.objectContaining({ agentId: 'claude' }),
      }),
    ]);

    // Full access: still the member's process, in the folder the person chose, which the computer creates as before.
    const workspaceRootPath = join(activeServerDir, 'custodian');
    await mkdir(workspaceRootPath);
    fullAccess = true;
    const chosen = join(workspaceRootPath, 'app');
    await handler.handle({ ...request('full-access', chosen), workspaceRootPath, workspaceSessionRelativeCwd: 'app' }, context);
    await Promise.all(activePrepareJobs.values());
    expect((await prepareJobStore.read('prepare_full-access'))?.lastErrorMessage).toBeUndefined();
    expect(hostImport).not.toHaveBeenCalled();
    expect(memberImports[1]).toMatchObject({ targetPath: chosen });
    expect((await stat(chosen)).isDirectory()).toBe(true);
  } finally {
    await Promise.all(activePrepareJobs.values());
    await rm(activeServerDir, { recursive: true, force: true });
  }
});
