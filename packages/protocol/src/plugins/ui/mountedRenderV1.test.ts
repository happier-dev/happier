import { expect, it } from 'vitest';
import { MountedRenderRequestV1Schema, mountedRenderMethodV1 } from './mountedRenderV1.js';

const target = {
  ref: { serverId: 'home', artifactId: 'work' },
  revision: { headerVersion: 1, bodyVersion: 2 },
  frameId: 'frame', frameRevision: 3, viewportId: 'phone', modeId: 'light',
};

it('cannot send executable source or address a different revision using the same mounted method', () => {
  const request = { v: 1, requesterAccountId: 'account', target, operation: { kind: 'styles', nodeIds: ['title'], properties: ['color'] } };
  expect(MountedRenderRequestV1Schema.safeParse(request).success).toBe(true);
  expect(MountedRenderRequestV1Schema.safeParse({ ...request, operation: { ...request.operation, expression: 'arbitrary code' } }).success).toBe(false);
  const address = { target, requesterAccountId: 'account' };
  expect(mountedRenderMethodV1(address)).not.toBe(mountedRenderMethodV1({
    ...address, target: { ...target, revision: { ...target.revision, bodyVersion: 3 } },
  }));
  expect(mountedRenderMethodV1(address)).not.toBe(mountedRenderMethodV1({ ...address, requesterAccountId: 'other' }));
});
