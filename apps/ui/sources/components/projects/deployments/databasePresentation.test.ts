import { describe, expect, it } from 'vitest';

import { t } from '@/text';
import { describeDatabaseSize } from './databasePresentation';

describe('describeDatabaseSize', () => {
  it('says that a new database needs read-only access instead of reporting a failed read', () => {
    const size = { status: 'unavailable', reason: 'read_role_setup_required' } as const;
    expect(describeDatabaseSize(size, 'labelled')).toBe(t('projects.deployments.services.sizeCellAfterReadAccess'));
    expect(describeDatabaseSize(size, 'inline')).toBe(t('projects.deployments.services.sizeAfterReadAccess'));
    expect(describeDatabaseSize({ status: 'unavailable', reason: 'permission_denied' }, 'labelled'))
      .toBe(t('projects.deployments.services.sizeCellUnavailable'));
  });
});
