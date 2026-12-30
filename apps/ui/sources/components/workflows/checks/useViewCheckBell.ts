import * as React from 'react';
import { isAnalyticsViewWidgetV1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';

import type { WidgetFrameBell } from '@/components/widgets/frame/WidgetFrame';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { t } from '@/text';

import { readViewChecks } from './viewCheck';

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;

/** The saved Data View a widget shows, or null for any other widget. */
function readWidgetViewId(instance: WidgetInstanceV1): string | null {
    const { definition, bindings } = instance;
    const artifactId = bindings.artifactId;
    return definition.kind === 'installed' && isAnalyticsViewWidgetV1(definition.surface)
        && artifactId?.kind === 'value' && typeof artifactId.value === 'string' ? artifactId.value : null;
}

/** The bell of a widget whose number can be read again: "Tell me when…", and where its checks open once it has some. */
export function useViewCheckBell(instance: WidgetInstanceV1, name: string, available: boolean): WidgetFrameBell | undefined {
    const artifactId = available ? readWidgetViewId(instance) : null;
    const { sets } = useWorkflowTriggerSets(ACCOUNT_INLINE, undefined, { demanded: artifactId !== null });
    const active = React.useMemo(() => artifactId !== null && readViewChecks(sets, artifactId).length > 0, [sets, artifactId]);
    return React.useMemo(() => artifactId === null ? undefined : {
        active,
        label: active ? t('viewChecks.openCheck', { name }) : t('viewChecks.open'),
        onPress: () => { void import('./ViewCheckSheet').then(({ showViewCheckSheet }) => showViewCheckSheet({ artifactId, name })); },
    }, [artifactId, active, name]);
}
