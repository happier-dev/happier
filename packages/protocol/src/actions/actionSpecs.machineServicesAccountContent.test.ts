import { describe, expect, it } from 'vitest';

import { doesExternalActionConsumeRequesterAccountContentV1 } from './actionSpecs.js';

describe('machine services and projects.services.pin requester Account content demand', () => {
  const machineTarget = { kind: 'machine', machineId: 'admitted-machine' } as const;
  const sessionTarget = { kind: 'session', sessionId: 'session-1' } as const;
  const base = { serverId: 'home-1', machineId: 'admitted-machine' };

  const demandingCases = [
    ['machines.services.watch', { ...base, candidateId: 'cand-1', expectedRevision: 'rev-1', lifecyclePurpose: 'development' }],
    ['machines.services.watch', { ...base, selection: [{ candidateId: 'cand-1', expectedRevision: 'rev-1' }], lifecyclePurpose: 'development' }],
    ['machines.services.unwatch', { ...base, watchId: 'watch-1', expectedRevision: 'rev-1' }],
    ['machines.services.control', { ...base, serviceId: 'svc-1', expectedGeneration: 'gen-1', operation: 'restart' }],
    ['machines.services.logs.read', { ...base, serviceId: 'svc-1' }],
    ['machines.services.exec', { ...base, target: { kind: 'current', serviceId: 'svc-1', expectedGeneration: 'gen-1' }, mode: 'exec', argv: ['true'] }],
    ['machines.services.adopt', { ...base, serviceId: 'svc-1', expectedGeneration: 'gen-1', requestKey: 'req-1', mode: 'review', profiles: [] }],
    ['projects.services.pin', { serverId: 'home-1', environmentId: 'env-1', pinned: true }],
  ] as const;

  it.each(demandingCases)('carries requester Account content on a Machine target for %s', (actionId, input) => {
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, target: machineTarget })).toBe(true);
  });

  it.each(demandingCases)('demands nothing without a Machine target or with invalid input for %s', (actionId, input) => {
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input })).toBe(false);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, target: sessionTarget })).toBe(false);
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input: { invalid: true }, target: machineTarget })).toBe(false);
  });

  it.each([
    ['machines.services.list', base],
    ['machines.services.discovery', base],
    ['machines.services.detail', { ...base, serviceId: 'svc-1' }],
  ] as const)('keeps credential-free service read %s free of Account content demand', (actionId, input) => {
    expect(doesExternalActionConsumeRequesterAccountContentV1({ actionId, input, target: machineTarget })).toBe(false);
  });
});
