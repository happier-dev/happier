import * as React from 'react';
import { expect, it } from 'vitest';
import { UsageWorkFlow } from '@happier-dev/plugin-ui/presentation';
import { renderScreen } from '@/dev/testkit';
import { UsageWorkFlowBody } from '@/components/settings/usage/widgets/UsageWorkFlowBody';
import { createUsageWorkFlowHarnessSlice } from './usageWorkFlowHarnessSlice';

it('draws the development page’s made-up Work through the real chart body', async () => {
  const { slice, query } = createUsageWorkFlowHarnessSlice();
  const screen = await renderScreen(<UsageWorkFlowBody id="usage_project_ledger" testID="flow" slice={slice} query={query} serverId="harness"
    model={{ refresh: async () => {} } as never} />);
  const { model } = screen.findAllByType(UsageWorkFlow)[0]!.props;
  expect(model.projects.map((row: { label: string }) => row.label).slice(0, 2)).toEqual(['relay', 'mobile']);
  expect(model.projects).toHaveLength(8);
  expect(model.outcomes).toHaveLength(5);
});
