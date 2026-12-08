import { describe, expect, it } from 'vitest';

import {
  createRequestOrigin,
  encodeRequestOrigin,
  projectRequestOriginForLog,
  readRequestOrigin,
} from './telemetryRequestOrigin.js';

describe('request origin', () => {
  it('carries declared code and existing trace context while logging code only', () => {
    const traceId = 'c0d29d6e-bdd7-4e00-a9a7-6c2b905ef9ae';
    const declaration = { owner: 'session-list', purpose: 'load-page', callSite: 'sync/api/session/apiSessions.ts#loadPage' } as const;
    const origin = createRequestOrigin({ process: 'ui', declaration, traceId });
    const wire = encodeRequestOrigin(origin);
    expect(readRequestOrigin(wire)).toEqual({ process: 'ui', ...declaration, traceId });
    expect(projectRequestOriginForLog(wire)).toEqual({ process: 'ui', ...declaration });
    expect(readRequestOrigin(wire.replace(declaration.callSite, '/home/private/secret'))).toBeUndefined();
  });

  it('samples once every sixteen undeclared requests and emits a single project-relative frame', () => {
    const stack = () => 'Error\n at origin (file:///home/private/apps/cli/src/api/client/credentialAxios.ts:50:11)\n at caller (file:///home/private/apps/cli/src/api/session/pendingQueueV2Transport.ts:8:42)';
    let captures = 0;
    const requests = Array.from({ length: 16 }, () => createRequestOrigin({
      process: 'daemon', captureStack: () => { captures++; return stack(); },
    }));
    expect(captures).toBe(1);
    expect(requests.find(row => row.callSite)).toEqual({
      process: 'daemon', owner: 'unattributed', purpose: 'unattributed',
      callSite: 'api/session/pendingQueueV2Transport.ts:8:42',
    });
  });
});
