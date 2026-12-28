import * as React from 'react';

import { Redirect, useLocalSearchParams } from '@/components/appShell/workspace/destinationRoute';
import { machineLegacyRouteHref } from './machinePageHref';

import type { MachinePageTabParams } from './machinePageTabQuery';

/** The 0.2 route (and older notifications) still open it. Delete when 0.2 links are no longer supported. */
export function MachineLegacyRouteRedirect(props: Readonly<{ tab?: MachinePageTabParams }>) {
    const params = useLocalSearchParams<Record<string, string | string[] | undefined>>();
    return <Redirect href={machineLegacyRouteHref(params, props.tab) as never} />;
}
