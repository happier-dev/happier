import { describe, expect, it } from 'vitest';

import { buildOpenCodeManagedServerAttachSpec } from './attachSpec.js';

describe('buildOpenCodeManagedServerAttachSpec', () => {
  it('does not pin an explicitly V2 attached server to the preview-only health route', () => {
    const spec = buildOpenCodeManagedServerAttachSpec({
      id: 'opencode-server',
      baseUrl: 'http://127.0.0.1:49203',
      requestedDialect: 'v2',
    });
    expect(spec.healthCheck).toEqual({ kind: 'none' });
    expect(spec.clientAccess).toMatchObject({ kind: 'declaredSecretBasic' });
  });

  it('lets the canonical dialect probe choose the route for an Auto attached server', () => {
    const spec = buildOpenCodeManagedServerAttachSpec({
      id: 'opencode-server',
      baseUrl: 'http://127.0.0.1:49203',
      requestedDialect: 'auto',
    });
    expect(spec.healthCheck).toEqual({ kind: 'none' });
  });

  it('retains the legacy readiness route for explicit Stable attach', () => {
    const spec = buildOpenCodeManagedServerAttachSpec({
      id: 'opencode-server',
      baseUrl: 'http://127.0.0.1:49203',
      requestedDialect: 'v1',
    });
    expect(spec.healthCheck).toMatchObject({ target: { path: '/global/health' } });
  });
});
