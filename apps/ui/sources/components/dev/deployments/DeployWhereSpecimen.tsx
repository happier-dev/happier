import * as React from 'react';

import { DeploymentComparePlansLine, DeploymentTargetPlans } from '@/components/projects/deployments/DeploymentTargetPlans';
import { PluginMark } from '@/components/settings/plugins/PluginMark';
import { SelectionTiles, type SelectionTile } from '@/components/ui/forms/SelectionTiles';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { DEPLOYMENT_TARGET_PLAN_FIXTURES } from '@/dev/testkit/fixtures/deploymentTargetPlanFixtures';

/**
 * Dev-only: Deploy an app's Where cards over the four bundled deploy targets and their declared plans, drawn by the
 * real tiles, plugin marks and plans owner the picker uses (DeploymentEnvironmentDraft's stepped Where). `lead`
 * spans the first card across its row, as the recommended target does.
 */
export function DeployWhereSpecimen(props: Readonly<{ phone: boolean; lead: boolean }>) {
  const [value, setValue] = React.useState<string | null>(null);
  const options = React.useMemo(() => DEPLOYMENT_TARGET_PLAN_FIXTURES.map((target, index): SelectionTile<string> => ({
    id: target.key, title: target.title, subtitle: target.description,
    mark: <PluginMark title={target.title} pluginId={target.pluginId} />,
    ...(props.lead && index === 0 ? { span: 'row' as const } : {}),
  })), [props.lead]);
  return (
    <ItemList>
      <ItemGroup surface="none">
        <BareSectionContent>
        <SelectionTiles<string>
          accessibilityLabel="Where it runs"
          testIdPrefix="deploy-where-specimen"
          options={options}
          value={value}
          onChange={setValue}
          minimumColumns={1}
          maximumColumns={props.phone ? 1 : 2}
          descriptionPlacement="below"
          renderOptionFooter={({ option }) => {
            const target = DEPLOYMENT_TARGET_PLAN_FIXTURES.find((candidate) => candidate.key === option.id);
            return target ? <DeploymentTargetPlans plans={target.plans} platform={target.title}
              columns={!props.phone && props.lead && option.id === DEPLOYMENT_TARGET_PLAN_FIXTURES[0]?.key}
              phone={props.phone} testID={`deploy-where-specimen:${option.id}`} /> : null;
          }}
        />
        {/* Where's line under the places: it opens Compare plans over every target's declared plans (lab dt13). */}
        <DeploymentComparePlansLine places={DEPLOYMENT_TARGET_PLAN_FIXTURES} testID="deploy-where-specimen:comparePlans" />
        </BareSectionContent>
      </ItemGroup>
    </ItemList>
  );
}
