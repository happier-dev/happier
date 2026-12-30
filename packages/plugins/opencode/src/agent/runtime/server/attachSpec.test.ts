import { expect, it } from 'vitest';

import { buildOpenCodeManagedServerAttachSpec } from './attachSpec.js';

it('lets OpenCode read the response to an authenticated attached-server request', () => {
  const spec = buildOpenCodeManagedServerAttachSpec({
    id: 'opencode-server',
    baseUrl: 'http://127.0.0.1:49203',
  });

  expect(spec.healthCheck).toEqual({ kind: 'none' });
  expect(spec.clientAccess).toMatchObject({ kind: 'declaredSecretBasic' });
});
