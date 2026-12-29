import { describe, expect, it } from 'vitest';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { resolveGroupRequiredModelIds } from './resolveGroupRequiredModelIds';

describe('resolveGroupRequiredModelIds', () => {
  it('PORT-PS-AB unions launched and current intent models only for live members of the exact group', () => {
    const model = (modelId: string, updatedAt: number) => ({ v: 1 as const, updatedAt,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId } });
    const session = (pid: number, modelId: string) => ({ pid, startedBy: 'daemon',
      spawnOptions: { directory: '/repo', backendTarget: { kind: 'backend' as const, backendId: 'codex' }, modelSelection: model(modelId, 1) } });
    const binding = (groupId: string) => ({ serviceId: 'happier.agent.codex/codex', groupId,
      profileId: 'primary', groupGeneration: 1, credentialRevision: null });
    expect(resolveGroupRequiredModelIds({ serviceId: 'happier.agent.codex/codex', groupId: 'pool',
      targets: [{ pid: 1, sessionId: null, activeBindings: [binding('pool')] },
        { pid: 2, sessionId: null, activeBindings: [binding('other-pool')] }],
      trackedSessions: [{ ...session(1, 'launched'), happySessionMetadataFromLocalWebhook: {
        modelSelectionIntentV1: { v: 1, updatedAt: 2, selection: model('next-model', 2).ref },
      } }, session(2, 'other-pool-model'), session(3, 'historical-model')],
    })).toEqual(['launched', 'next-model']);
  });

  it('uses the tracked launch for each unbound Session in a shared host', () => {
    const serviceId = 'happier.agent.codex/codex';
    const groupId = 'pool';
    const activeBindings = [{ serviceId, groupId, profileId: 'primary', groupGeneration: 1, credentialRevision: null }];
    const session = (modelId: string) => ({
      pid: 7, trackingKey: mintSessionTrackingKey(),
      spawnOptions: { directory: '/repo', modelSelection: { v: 1 as const, updatedAt: 1,
        ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId } } },
    });
    const first = session('first-model');
    const second = session('second-model');
    const target = { pid: 7, sessionId: null, activeBindings };
    expect(resolveGroupRequiredModelIds({ serviceId, groupId, targets: [
      { ...target, spawnTrackingKey: first.trackingKey },
      { ...target, spawnTrackingKey: second.trackingKey },
    ], trackedSessions: [first, second] })).toEqual(['first-model', 'second-model']);
    expect(resolveGroupRequiredModelIds({ serviceId, groupId, targets: [target],
      trackedSessions: [first, second] })).toEqual([]);
  });

  it('knows no model of a Session that was set back to the default of its Agent', () => {
    const ref = { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'launched' };
    expect(resolveGroupRequiredModelIds({ serviceId: 'happier.agent.codex/codex', groupId: 'pool',
      targets: [{ pid: 1, sessionId: null, activeBindings: [{ serviceId: 'happier.agent.codex/codex', groupId: 'pool',
        profileId: 'primary', groupGeneration: 1, credentialRevision: null }] }],
      trackedSessions: [{ pid: 1, spawnOptions: { directory: '/repo', backendTarget: { kind: 'backend' as const, backendId: 'codex' },
        modelSelection: { v: 1 as const, updatedAt: 1, ref } },
        happySessionMetadataFromLocalWebhook: { modelSelectionIntentV1: { v: 1, updatedAt: 2, selection: null } } }],
    })).toEqual([]);
  });
});
