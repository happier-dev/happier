import * as React from 'react';

import { useMountedActionExecution } from './useMountedActionExecution';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { fireAndForget } from '@/utils/system/fireAndForget';

type Execution = ReturnType<typeof useMountedActionExecution>;

export type ApprovalProfileActionRequest = Readonly<{
    binding: ServerCredentialAccountScopeBinding;
    run: (execute: Execution['execute']) => Promise<void>;
}>;

/** Own the Action only while a submitted profile choice is settling. */
export function ApprovalProfileAction({ request }: Readonly<{ request: ApprovalProfileActionRequest }>) {
    const { executeCaptured } = useMountedActionExecution(null);
    const executeRef = React.useRef(executeCaptured);
    executeRef.current = executeCaptured;
    React.useEffect(() => {
        let mounted = true;
        // Let the mounted Action install its lifetime first, including after development effect replay.
        fireAndForget(Promise.resolve().then(() => {
            if (mounted) return request.run((...args) => executeRef.current(request.binding, ...args));
        }), { tag: 'ApprovalProfile.action' });
        return () => { mounted = false; };
    }, [request]);
    return null;
}
