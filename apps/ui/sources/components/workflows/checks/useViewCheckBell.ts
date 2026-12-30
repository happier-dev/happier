import * as React from 'react';
import type { WidgetInstanceV1 } from '@happier-dev/protocol/widgets/widgetInstanceV1';

import type { WidgetFrameBell } from '@/components/widgets/frame/WidgetFrame';
import { readWidgetViewId } from '@/components/widgets/frame/widgetFrameTitle';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import { t } from '@/text';

import { readViewChecks } from './viewCheck';

const ACCOUNT_INLINE = { scope: 'account_inline' } as const;

/** The bell of a widget whose number can be read again: "Tell me when…", and where its checks open once it has some. */
export function useViewCheckBell(instance: WidgetInstanceV1 | null, name: string, available: boolean): WidgetFrameBell | undefined {
    const artifactId = available && instance !== null ? readWidgetViewId(instance) : null;
    const { sets } = useWorkflowTriggerSets(ACCOUNT_INLINE, undefined, { demanded: artifactId !== null });
    const active = React.useMemo(() => artifactId !== null && readViewChecks(sets, artifactId).length > 0, [sets, artifactId]);
    return React.useMemo(() => artifactId === null ? undefined : {
        active,
        label: active ? t('viewChecks.openCheck', { name }) : t('viewChecks.open'),
        ...(active ? {} : { hint: t('viewChecks.openHint') }),
        onPress: () => { void import('./ViewCheckSheet').then(({ showViewCheckSheet }) => showViewCheckSheet({ artifactId, name })); },
    }, [artifactId, active, name]);
}
