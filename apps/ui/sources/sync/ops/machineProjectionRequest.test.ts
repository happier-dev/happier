import { expect, it } from 'vitest';

import { buildProjectionDescribeRequest } from './machineProjectionRequest';

it('asks a computer for the secret paths its Actions list, so a confirmation can hide them', async () => {
    expect(await buildProjectionDescribeRequest('machine-1', { locale: 'en' })).toMatchObject({ actionSecretInputPaths: true });
});
