import { useCallback, useEffect, useRef, useState } from 'react';
import { defineUiSurface, usePluginHostApi, usePluginSurfaceActivity, useSurfaceContext } from '@happier-dev/plugin-ui';

import { EMPTY_QA_OVERVIEW, readQaOverview, type QaOverview } from './overview.js';
import { QaOverviewPage } from './QaOverviewPage.js';
import { qaNewSuiteHref, qaRunHref, qaTestHref } from './qaTests.js';

/** The agent's instruction. The person's own sentence follows it and stays theirs to change before they send it. */
const TRY_PROMPT = 'Try this in the running app once and tell me what you saw. When it works, save the steps as a Workflow with the purpose test in this repository, so it can run again without you.\n\nThis should always work: ';

function QaPage() {
    const hostApi = usePluginHostApi();
    const { active } = usePluginSurfaceActivity();
    const account = useSurfaceContext().accountScope;
    const serverId = account?.serverId;
    const [overview, setOverview] = useState<QaOverview>(EMPTY_QA_OVERVIEW);
    const shown = useRef(overview);
    const [reading, setReading] = useState(0);
    const [openFailed, setOpenFailed] = useState(false);

    // Coming back to the page reads again and keeps what it shows until the new answers are here.
    useEffect(() => {
        const controller = new AbortController();
        void readQaOverview({ hostApi, serverId, active, signal: controller.signal, previous: shown.current, onChange: next => {
            shown.current = next;
            setOverview(next);
        } });
        return () => controller.abort();
    }, [active, hostApi, reading, serverId]);

    const open = useCallback(async (href: string) => {
        setOpenFailed(false);
        try {
            await hostApi.executeAction('workspace.tabs.open', { href });
        } catch {
            setOpenFailed(true);
        }
    }, [hostApi]);

    return <QaOverviewPage
        overview={overview}
        openFailed={openFailed}
        onOpenTest={target => void open(qaTestHref(target, serverId))}
        onNewSuite={project => void open(qaNewSuiteHref(project?.workspaceId, serverId))}
        onOpenRun={run => void open(qaRunHref(run, account))}
        onRetry={() => setReading(count => count + 1)}
        onTry={async (sentence, project) => {
            const place = project?.target?.kind === 'machine' ? project.target.project : undefined;
            setOpenFailed(false);
            try {
                await hostApi.openNewSession({
                    prompt: `${TRY_PROMPT}${sentence}`,
                    ...(serverId !== undefined && place ? { placement: { kind: 'exactTarget' as const, serverId, machineId: place.machineId, directory: place.directory } } : {}),
                });
            } catch {
                setOpenFailed(true);
            }
        }}
    />;
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(QaPage);
