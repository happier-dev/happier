import * as React from 'react';
import { afterEach, expect, it } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { t } from '@/text';

import { SessionRowStatusSpecimen } from './SessionRowStatusSpecimen';

afterEach(() => standardCleanup());

it('draws the finished Runs, one of them with an answer that never reached its chat', async () => {
    const screen = await renderScreen(<SessionRowStatusSpecimen only="runs" />);
    expect(screen.getTextContent()).toContain('Answer the refund question');
    expect(screen.getTextContent().split(t('workflows.list.answerUndelivered'))).toHaveLength(2);
});
