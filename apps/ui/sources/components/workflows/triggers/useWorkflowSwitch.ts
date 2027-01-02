import * as React from 'react';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { readDefinitionToggle } from '../library/workflowDefinitionToggle';
import { useAccountWorkflowEditor } from './useAccountWorkflowEditor';

/** A Workflow's own on and off as the Workflows list has it, for its page. Null where nothing starts it by itself. */
export function useWorkflowSwitch(props: Readonly<{
    set: WorkflowTriggerSetV1 | null;
    accountLifetime?: ServerAccountScopeLifetime | null;
    onRetry: () => void;
}>) {
    const { set, onRetry } = props;
    const read = React.useMemo(() => ({ sets: set === null ? [] : [set], retry: onRetry, attachedPage: undefined }), [set, onRetry]);
    const { pending, toggle } = useAccountWorkflowEditor({ read, titlesEnabled: false,
        ...(props.accountLifetime === undefined ? {} : { accountLifetime: props.accountLifetime }) });
    return React.useMemo(() => {
        const own = set === null ? null : readDefinitionToggle([set]);
        return own === null ? null : {
            off: own.off,
            pending: own.targets.some(target => pending.has(target.automationId)),
            change: () => { for (const target of own.targets) void toggle(target, own.off); },
        };
    }, [pending, set, toggle]);
}
