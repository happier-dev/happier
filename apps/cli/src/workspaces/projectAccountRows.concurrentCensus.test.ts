import { createServer } from 'node:http';

import { expect, it, vi } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createProjectAccountSnapshotMutation } from './projectAccountRows';
import { createPlainProjectAccountRefRow } from './projectAccountRows.testkit';

it.each([200, 401])('reads the Project census alongside Account mode (mode status %s)', async status => {
  const modeReply = Promise.withResolvers<void>();
  const rowReply = Promise.withResolvers<void>();
  const requests: { path: string; authorization: string | undefined }[] = [];
  const ref = { id: 'exact-ref', serverId: 'home-a', machineId: 'machine-a', rootPath: '/work/repo', createdAtMs: 1 };
  const server = createServer(async (request, response) => {
    const path = request.url ?? '';
    requests.push({ path, authorization: request.headers.authorization });
    response.setHeader('content-type', 'application/json');
    request.resume();
    if (path === '/v1/account/encryption') {
      await modeReply.promise;
      response.statusCode = status;
      response.end(JSON.stringify(status === 200 ? { mode: 'plain', updatedAt: 1 } : { error: 'unauthorized' }));
    } else if (path === '/v1/account/project-rows/list') {
      await rowReply.promise;
      response.end(JSON.stringify({ status: 'listed', coverage: 'complete', rows: [createPlainProjectAccountRefRow(ref)] }));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: 'unknown_route' }));
    }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP fixture address');
  const operation = runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () =>
    createProjectAccountSnapshotMutation({ token: 'exact-project-owner', encryption: null })(snapshot => snapshot))
    .then(value => ({ value }), error => ({ error }));
  try {
    await vi.waitFor(() => expect(requests.map(({ path }) => path).sort()).toEqual([
      '/v1/account/encryption', '/v1/account/project-rows/list',
    ]));
    rowReply.resolve();
    modeReply.resolve();
    if (status === 200) expect(await operation).toMatchObject({ value: {
      status: 'unchanged', snapshot: { accountMode: 'plain', workspaceRefs: [ref] },
    } });
    else expect(await operation).toMatchObject({ error: { code: 'project_account_mode_unavailable' } });
    expect(requests.map(({ authorization }) => authorization)).toEqual([
      'Bearer exact-project-owner', 'Bearer exact-project-owner',
    ]);
  } finally {
    modeReply.resolve();
    rowReply.resolve();
    await operation;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
});
