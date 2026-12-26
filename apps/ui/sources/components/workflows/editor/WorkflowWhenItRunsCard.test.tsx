import * as React from 'react';
import { expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { WorkflowWhenItRunsCard } from './WorkflowWhenItRunsCard';

it.each([[true, false], [false, false], [true, true]])('says on the closed card that the schedule is off (off=%s, open=%s)', async (off, expanded) => {
  const screen = await renderScreen(<WorkflowWhenItRunsCard summary="Every day at 9:00 AM" off={off} expanded={expanded}
    onExpandedChange={() => {}} testIDPrefix="editor">{null}</WorkflowWhenItRunsCard>);
  expect(screen.getTextContent().includes(t('workflows.destination.off'))).toBe(off && !expanded);
});
