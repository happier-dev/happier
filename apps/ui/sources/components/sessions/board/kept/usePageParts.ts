import * as React from 'react';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { KeptPageArrangementV1 } from '@happier-dev/protocol/widgets';

import type { HostedHtmlPagePart, HostedHtmlPagePartsBinding } from '@/components/plugins/hostedWeb/hostedHtmlVisualSnapshotCapture';
import { useKeepPage } from './useKeepPage';

export function usePageParts(input: Readonly<{
    serverId: string;
    accountId: string | null;
    sessionId: string;
    itemId: string;
    revision: string | null;
    enabled: boolean;
}>) {
    const { serverId, accountId, sessionId, itemId, revision, enabled } = input;
    const { arrangement: saved, arrange, pending, failure } = useKeepPage(input);
    // What the person is trying out: the page shows it, nothing is kept. `undefined` is the kept arrangement again.
    const [draft, preview] = React.useState<KeptPageArrangementV1 | null | undefined>(undefined);
    const arrangement = draft === undefined ? saved : draft;
    const target = React.useMemo(() => ({}), [serverId, accountId, sessionId, itemId, revision, enabled]);
    const [report, setReport] = React.useState<{ target: typeof target; parts: readonly HostedHtmlPagePart[] | null } | null>(null);
    const onParts = React.useCallback((parts: readonly HostedHtmlPagePart[] | null) => {
        setReport(previous => previous?.target === target && sameStrictJsonValue(previous.parts, parts)
            ? previous : { target, parts });
    }, [target]);
    const bridge = React.useMemo<HostedHtmlPagePartsBinding | null>(() =>
        enabled ? { arrangement, onParts } : null, [arrangement, enabled, onParts]);
    return { parts: report?.target === target ? report.parts : null, arrangement, preview, arrange, pending, failure, bridge };
}
