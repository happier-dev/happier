import * as pending from '@/api/session/pendingQueueV2Transport';
import { observeTransitionTargetSpawn, resolveFailedFirstLaunchAccountSwitch, runFirstTransitionLaunch } from '@/session/agentTransition/failedFirstLaunch';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';

import { resolveSharedStateRequiredSwitchContinuity } from './sharedStateContinuity';

describe('resolveSharedStateRequiredSwitchContinuity', () => {
  const tempDirs: string[] = [];
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.codex', 'happier.agent.claude', 'happier.agent.pi', 'happier.agent.kilo'] },
    });
  });

  afterAll(async () => {
    await runtime?.dispose();
    await pluginReloadController.shutdown();
  });

  afterEach(async () => {
    await Promise.all(tempDirs.map(async (dir) => {
      await rm(dir, { recursive: true, force: true });
    }));
    tempDirs.length = 0;
  });

  it.each([
    { agentId: 'codex', serviceId: 'happier.agent.codex/openai-codex' },
    { agentId: 'claude', serviceId: 'happier.agent.claude/claude-subscription' },
  ])('retains the missing $agentId resume input cause before provider reachability can run', async ({ agentId, serviceId }) => {
    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId,
      accountSettings: accountSettingsParse({
        connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'linked', stateMode: 'shared' }, byAgentId: {},
        },
      }),
      serviceId,
      targetMaterializedRoot: '/tmp/materialized',
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: null,
    })).resolves.toMatchObject({
      mode: 'unsupported', errorCode: 'provider_session_state_unavailable_for_resume',
      diagnostics: {
        vendorResumeId: null,
        reachabilityMissReason: 'resume_reachability_inputs_missing',
      },
    });
  });

  it('only admits the original refused launch while its handoff and queued input stay current', async () => {
    const attempt = { sessionId: 'first-launch', agentId: 'claude', localId: 'original-input', metadataVersion: 4, pendingVersion: 2 };
    const current = { ...attempt, token: 'test-token', active: false };
    const pendingEligibility = vi.spyOn(pending, 'readPendingQueueV2ActivationEligibilityFromServer');
    try {
      pendingEligibility.mockResolvedValue('eligible');
      await runFirstTransitionLaunch(attempt, async nonce => {
        const launch = observeTransitionTargetSpawn(attempt.sessionId, nonce);
        launch?.credentialRefused();
        launch?.finish();
      });
      const input = {
        agentId: 'claude' as const,
        accountSettings: accountSettingsParse({
          connectedServicesProviderStateSharingSettingsV1: {
            v: 1,
            defaults: { configMode: 'linked', stateMode: 'shared' },
          },
        }),
      };
      await expect(resolveSharedStateRequiredSwitchContinuity({
        ...input,
        failedFirstLaunch: await resolveFailedFirstLaunchAccountSwitch(current),
      })).resolves.toMatchObject({ mode: 'restart_rematerialize' });
      expect(pendingEligibility).toHaveBeenLastCalledWith({
        token: 'test-token', sessionId: 'first-launch', requestId: 'original-input',
      });
      expect(await resolveFailedFirstLaunchAccountSwitch({ ...current, metadataVersion: 5 })).toBeUndefined();
      expect(await resolveFailedFirstLaunchAccountSwitch({ ...current, active: true })).toBeUndefined();
      expect(await resolveFailedFirstLaunchAccountSwitch({ ...current, pendingVersion: 3 })).toBeUndefined();
      pendingEligibility.mockResolvedValue('missing');
      expect(await resolveFailedFirstLaunchAccountSwitch(current)).toBeUndefined();
      pendingEligibility.mockResolvedValue('eligible');
      observeTransitionTargetSpawn(attempt.sessionId, 'later-attempt');
      expect(await resolveFailedFirstLaunchAccountSwitch(current)).toBeUndefined();
    } finally {
      pendingEligibility.mockRestore();
    }
  });

  it.each([
    { candidatePersistedSessionFile: '/tmp/project/session.jsonl' },
    { vendorResumeId: 'existing-conversation' },
  ])('requires continuity proof with existing native evidence %j', async (nativeEvidence) => {
    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'claude',
      accountSettings: accountSettingsParse({
        connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'linked', stateMode: 'shared' },
        },
      }),
      failedFirstLaunch: 'retry_original_transition',
      ...nativeEvidence,
    })).resolves.toMatchObject({
      mode: 'unsupported',
      errorCode: 'provider_session_state_unavailable_for_resume',
    });
  });

  it('fails closed for Codex shared-state switches when resume reachability cannot be proven', async () => {
    const accountSettings = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'linked',
          stateMode: 'isolated',
        },
        byAgentId: {
          codex: {
            stateMode: 'shared',
          },
        },
      },
    });

    const targetMaterializedRoot = await mkdtemp(join(tmpdir(), 'happier-shared-state-miss-'));
    tempDirs.push(targetMaterializedRoot);
    await mkdir(join(targetMaterializedRoot, 'sessions'));
    await mkdir(join(targetMaterializedRoot, 'archived_sessions'));

    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'codex',
      accountSettings,
      serviceId: 'happier.agent.codex/openai-codex',
      targetMaterializedRoot,
      targetMaterializedEnv: {},
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: 'resume-id',
      cwd: '/tmp/project',
      warnings: ['codex_shared_state_required'],
    })).resolves.toMatchObject({
      mode: 'unsupported',
      errorCode: 'provider_session_state_unavailable_for_resume',
      warnings: ['codex_shared_state_required', 'codex_session_file_not_found'],
      diagnostics: {
        materializationIdentityId: 'csm_1',
        targetMaterializedRoot,
        vendorResumeId: 'resume-id',
        cwd: '/tmp/project',
        candidatePersistedSessionFile: null,
        reachabilityMissReason: 'codex_session_file_not_found',
      },
    });
  });

  it('allows a rematerializing restart when Codex shared-state reachability is proven', async () => {
    const accountSettings = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'linked',
          stateMode: 'isolated',
        },
        byAgentId: {
          codex: {
            stateMode: 'shared',
          },
        },
      },
    });

    const materializedRoot = await mkdtemp(join(tmpdir(), 'happier-codex-shared-state-'));
    tempDirs.push(materializedRoot);
    const rolloutDir = join(materializedRoot, 'sessions', '2026', '05', '28');
    const rolloutPath = join(rolloutDir, 'rollout-2026-05-28T12-00-00-resume-id.jsonl');
    await mkdir(rolloutDir, { recursive: true });
    await writeFile(rolloutPath, `${JSON.stringify({ type: 'session_meta', payload: { id: 'resume-id' } })}\n`);

    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'codex',
      accountSettings,
      warnings: ['codex_shared_state_required'],
      serviceId: 'happier.agent.codex/openai-codex',
      targetMaterializedRoot: materializedRoot,
      targetMaterializedEnv: {
        CODEX_HOME: materializedRoot,
      },
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: 'resume-id',
      cwd: '/tmp/project',
    })).resolves.toEqual({
      mode: 'restart_rematerialize',
      warnings: ['codex_shared_state_required'],
    });
  });

  it('fails closed for PI when shared-state reachability cannot be proven', async () => {
    const accountSettings = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'linked',
          stateMode: 'isolated',
        },
        byAgentId: {
          pi: {
            stateMode: 'shared',
          },
        },
      },
    });

    const targetMaterializedRoot = await mkdtemp(join(tmpdir(), 'happier-shared-state-miss-'));
    tempDirs.push(targetMaterializedRoot);
    await mkdir(join(targetMaterializedRoot, 'sessions'));

    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'pi',
      accountSettings,
      warnings: ['pi_session_state_sharing_required'],
      serviceId: 'happier.agent.codex/openai-codex',
      targetMaterializedRoot,
      targetMaterializedEnv: {
        PI_CODING_AGENT_DIR: targetMaterializedRoot,
      },
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: 'pi-session-1',
      cwd: '/tmp/project',
    })).resolves.toMatchObject({
      mode: 'unsupported',
      errorCode: 'provider_session_state_unavailable_for_resume',
      warnings: ['pi_session_state_sharing_required', 'pi_session_file_not_found'],
      diagnostics: {
        materializationIdentityId: 'csm_1',
        targetMaterializedRoot,
        vendorResumeId: 'pi-session-1',
        cwd: '/tmp/project',
        candidatePersistedSessionFile: null,
        reachabilityMissReason: 'pi_session_file_not_found',
      },
    });
  });

  it('keeps the switch unsupported when provider state sharing is isolated', async () => {
    const accountSettings = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'linked',
          stateMode: 'isolated',
        },
      },
    });

    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'codex',
      accountSettings,
      serviceId: 'happier.agent.codex/openai-codex',
      targetMaterializedRoot: '/tmp/materialized',
      targetMaterializedEnv: {},
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: 'resume-id',
      cwd: '/tmp/project',
      warnings: ['codex_shared_state_required'],
    })).resolves.toEqual({
      mode: 'unsupported',
      errorCode: 'provider_state_sharing_required',
      warnings: ['codex_shared_state_required'],
    });
  });

  it('reports a RETRYABLE settings-unavailable outcome (not generic sharing-unavailable) when account settings are not loaded', async () => {
    // Incident Jun-11 H-A: a missing in-memory account-settings snapshot (freshly
    // restarted daemon) is an infrastructure gap, not proof that sharing is
    // unsupported — it must surface a distinct, retryable error code.
    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'codex',
      accountSettings: null,
      serviceId: 'happier.agent.codex/openai-codex',
      targetMaterializedRoot: '/tmp/materialized',
      targetMaterializedEnv: {},
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: 'resume-id',
      cwd: '/tmp/project',
      warnings: ['codex_shared_state_required'],
    })).resolves.toEqual({
      mode: 'unsupported',
      errorCode: 'provider_state_sharing_settings_unavailable',
      warnings: ['codex_shared_state_required'],
    });
  });

  it('reports provider state sharing as unavailable when the provider cannot share session state', async () => {
    const accountSettings = accountSettingsParse({
      connectedServicesProviderStateSharingSettingsV1: {
        v: 1,
        defaults: {
          configMode: 'linked',
          stateMode: 'shared',
        },
      },
    });

    await expect(resolveSharedStateRequiredSwitchContinuity({
      agentId: 'kilo',
      accountSettings,
      serviceId: 'openai',
      targetMaterializedRoot: '/tmp/materialized',
      targetMaterializedEnv: {},
      materializationIdentity: { v: 1, id: 'csm_1' },
      vendorResumeId: 'resume-id',
      cwd: '/tmp/project',
      warnings: ['kilo_shared_state_required'],
    })).resolves.toEqual({
      mode: 'unsupported',
      errorCode: 'provider_state_sharing_unavailable',
      warnings: ['kilo_shared_state_required'],
    });
  });
});
