import { proposeWidgetInputDefaultBindingsV1, readBuiltinWidgetDescriptorV1 } from '@happier-dev/protocol/widgets';

import {
    applyHomeHubLayoutIntent, getHomeHubDefaultLayoutV1, HOME_HUB_BUILTIN_DEFINITIONS, homeHubDefaultWidgetInstanceId,
    resolveHomeHubLayout,
    type HomeHubWidgetInput,
} from '@/components/hub/layout/homeHubLayout';

const fleetDefinition = { kind: 'builtin', id: 'machine_fleet' } as const;
export const HOME_SPECIMEN_FLEET_ID = homeHubDefaultWidgetInstanceId('builtin:' + fleetDefinition.id);

export function resolveHomeHubSpecimenSections<W extends HomeHubWidgetInput>(
    widgets: readonly W[],
    machines: boolean,
) {
    const preset = getHomeHubDefaultLayoutV1();
    const layout = machines
        ? applyHomeHubLayoutIntent(preset, HOME_HUB_BUILTIN_DEFINITIONS, widgets, {
            kind: 'widget_add',
            instance: {
                v: 1,
                id: HOME_SPECIMEN_FLEET_ID,
                definition: fleetDefinition,
                bindings: proposeWidgetInputDefaultBindingsV1(readBuiltinWidgetDescriptorV1(fleetDefinition)!),
            },
            size: 'small',
        })
        : preset;
    return resolveHomeHubLayout(layout, HOME_HUB_BUILTIN_DEFINITIONS, widgets).sections;
}
