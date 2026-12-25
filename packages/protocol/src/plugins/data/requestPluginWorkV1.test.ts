import { expect, it } from 'vitest';

import { readRequestPluginWorkV1 } from './requestPluginWorkV1.js';

it('counts a restart of a service as the start it does again', () => {
  for (const actionId of ['localServices.launcher.start', 'localServices.actions.restartManaged']) {
    expect(readRequestPluginWorkV1({ actionId, input: {} }), actionId).toEqual({ kind: 'serviceLaunchEnvironments' });
  }
  expect(readRequestPluginWorkV1({ actionId: 'localServices.actions.stopManaged', input: {} })).toBeNull();
});
