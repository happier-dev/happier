import { describe, expect, it } from 'vitest';

import { SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from './actionIds.js';
import { isScmHostingOperationActionForRootV1, isScmHostingOperationRootActionV1 } from './scmHostingActionIdsV1.js';

const manifest = { id: 'scm-github', contributes: { scmHostingProviders: [{
  id: 'github', title: 'GitHub', kind: 'github', capabilities: ['pullRequest'],
  operationActions: { listPullRequests: 'list', getPullRequest: 'get', createPullRequest: 'create', getRepository: 'repository' },
}] } } satisfies Parameters<typeof isScmHostingOperationActionForRootV1>[2];

describe('SCM hosting credential Action binding', () => {
  it.each(['scm.pullRequest.openOrReuse', SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1])('admits only the declared pull request operations for %s', root => {
    expect(isScmHostingOperationRootActionV1(root)).toBe(true);
    for (const localId of ['list', 'get', 'create']) {
      expect(isScmHostingOperationActionForRootV1(root, { pluginId: manifest.id, localId }, manifest)).toBe(true);
    }
    expect(isScmHostingOperationActionForRootV1(root, { pluginId: manifest.id, localId: 'repository' }, manifest)).toBe(false);
  });

  it('refuses to open hosting credentials for an unlisted Action', () => {
    expect(isScmHostingOperationRootActionV1('scm.branch.list')).toBe(false);
    expect(isScmHostingOperationActionForRootV1('scm.branch.list', { pluginId: manifest.id, localId: 'create' }, manifest)).toBe(false);
  });
});
