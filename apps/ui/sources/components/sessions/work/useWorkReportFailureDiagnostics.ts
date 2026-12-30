import * as React from 'react';
import type { SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { useShallow } from 'zustand/react/shallow';

import { readRuntimeIssueMessageMeta } from '@/components/sessions/transcript/events/runtimeIssueMessage';
import { readSourceRow, withSourceTranscript } from '@/sync/api/session/sessionMessageInvocationApi';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { WorkReportSessionSource } from './workProjection';

function diagnosticKey(source: WorkReportSessionSource): string | null {
    return source.failureDiagnosticLocalId ? JSON.stringify([source.sessionId, source.failureDiagnosticLocalId]) : null;
}

type DiagnosticRead = Readonly<{
    binding: ServerAccountScopeLifetime;
    controller: AbortController;
    requested: Set<string>;
    /** One row at a time: many helpers failing together must not become as many requests at once. */
    last: { settled: Promise<void> };
}>;

type Diagnostics = Readonly<{
    read: DiagnosticRead;
    rows: ReadonlyMap<string, SessionRuntimeIssueV1>;
}>;

/** Read admitted failure rows on demand for the presented Session. */
export function useWorkReportFailureDiagnostics(
    sources: readonly WorkReportSessionSource[],
    binding: ServerAccountScopeLifetime | undefined,
    enabled: boolean,
): (source: WorkReportSessionSource) => SessionRuntimeIssueV1 | undefined {
    const selectKeys = useShallow((rows: readonly WorkReportSessionSource[]) => rows.flatMap(source => {
        const key = diagnosticKey(source);
        return key ? [key] : [];
    }));
    const keys = enabled ? selectKeys(sources) : null;
    const activeRead = React.useRef<DiagnosticRead | null>(null);
    const [diagnostics, setDiagnostics] = React.useState<Diagnostics>();

    React.useEffect(() => {
        if (!binding?.isCurrent()) return;
        const read = { binding, controller: new AbortController(), requested: new Set<string>(), last: { settled: Promise.resolve() } };
        activeRead.current = read;
        return () => { read.controller.abort(); activeRead.current = null; };
    }, [binding]);

    React.useEffect(() => {
        const read = activeRead.current;
        if (!keys?.length || !read?.binding.isCurrent()) return;
        const { binding, controller, requested, last } = read;
        for (const key of keys) {
            if (requested.has(key)) continue;
            requested.add(key);
            const [sessionId, localId]: [string, string] = JSON.parse(key);
            last.settled = last.settled.then(() => controller.signal.aborted ? null : withSourceTranscript({ scope: binding.scope, sessionId, isCurrent: () => binding.isCurrent(), signal: controller.signal }, async context => {
                const row = await readSourceRow(context, sessionId, localId);
                const meta = row?.raw?.role === 'agent' ? row.raw.meta : null;
                return meta?.runtimeIssueHasNativeReason ? readRuntimeIssueMessageMeta(meta) : null;
            })).catch(() => null).then(issue => {
                if (!issue || controller.signal.aborted || !binding.isCurrent()) return;
                setDiagnostics(current => ({
                    read,
                    rows: new Map([...(current?.read === read ? current.rows : []), [key, issue]]),
                }));
            });
        }
    }, [binding, keys]);

    return React.useCallback(source => {
        if (!enabled || !binding?.isCurrent() || diagnostics?.read.binding !== binding || diagnostics.read.controller.signal.aborted) return undefined;
        const key = diagnosticKey(source);
        return key === null ? undefined : diagnostics.rows.get(key);
    }, [binding, diagnostics, enabled]);
}
