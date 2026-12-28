import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { SessionContextIntentV1 } from '@happier-dev/protocol/sessions/context/sessionContextV1';
import * as React from 'react';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { isStaleSessionIntent } from '@/components/sessions/work/SessionIntentConflictLine';
import { readMemoryActionOutcome, type MemorySessionTarget } from '@/sync/ops/promptLibrary/memoryDocuments';
import { fireAndForget } from '@/utils/system/fireAndForget';

export function useSessionContextUpdate(target: MemorySessionTarget, execute: ReturnType<typeof useMountedActionExecution>['execute']) {
    const [saving, setSaving] = React.useState(false);
    const [refused, setRefused] = React.useState(false);
    const [held, setHeld] = React.useState<SessionContextIntentV1 | null>(null);
    const keep = React.useCallback(() => setHeld(null), []);

    const update = React.useCallback((intent: SessionContextIntentV1) => {
        setSaving(true);
        setRefused(false);
        setHeld(null);
        fireAndForget((async () => {
            let result: ActionExecuteResult | null = null;
            try {
                result = await execute('session.context.update', { ...target, intent });
            } catch { /* reported below */ }
            setSaving(false);
            if (result && isStaleSessionIntent(result)) setHeld(intent);
            else if (!result || readMemoryActionOutcome(result) !== 'applied') setRefused(true);
        })(), { tag: 'useSessionContextUpdate' });
    }, [execute, target]);

    return { saving, refused, held, update, keep };
}
