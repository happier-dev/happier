import { describe, expect, it } from 'vitest';
import { HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1 } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';

import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { ConnectedServiceGroupHomeCleanupScheduler } from './ConnectedServiceGroupHomeCleanupScheduler';

describe('ConnectedServiceGroupHomeCleanupScheduler', () => {
  it('settles cleanup for a revoked host MCP account with no native homes', async () => {
    const root = await createTempDir('happier-host-mcp-home-cleanup-');
    try {
      const scheduler = new ConnectedServiceGroupHomeCleanupScheduler({
        activeServerDir: root, hasLiveTarget: () => false,
      });
      await expect(scheduler.scheduleDeletedAccountCleanup({ account: {
        service: HOST_CONNECTED_ACCOUNT_SERVICE_REF_V1,
        accountId: '608e92a2-191f-4ff3-9337-c48cbc1ebca1',
      } })).resolves.toMatchObject({ cleaned: true });
      await expect(scheduler.cleanupPendingDeletedGroupHomes()).resolves.toEqual([]);
    } finally {
      await removeTempDir(root);
    }
  });
});
