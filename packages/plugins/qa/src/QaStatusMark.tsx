import type { ReactElement } from 'react';
import { CheckStatusGlyph, Icon, TaskStatusGlyph, type CheckStatusKind } from '@happier-dev/plugin-ui';

import type { QaStatus } from './qaTests.js';

const GLYPH: Readonly<Record<Exclude<QaStatus, 'not_set_up' | 'flaky'>, CheckStatusKind>> = {
    waiting: 'waiting', failed: 'failed', running: 'running', stopped: 'cancelled', passed: 'passed', skipped: 'skipped', not_run: 'unknown',
};

/** The word beside it says the same, so the mark stays silent for a screen reader. */
export function StatusMark({ status }: Readonly<{ status?: QaStatus }>): ReactElement {
    if (status === 'not_set_up') return <TaskStatusGlyph category="backlog" />;
    if (status === 'flaky') return <Icon name="warning" size="small" tone="attention" />;
    return <CheckStatusGlyph status={status === undefined ? 'unknown' : GLYPH[status]} />;
}
