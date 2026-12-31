import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineUiSurface, usePluginHostApi, usePluginSurfaceActivity, useSurfaceContext } from '@happier-dev/plugin-ui';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/protocol/qa/appFeaturePageV1';

import { buildAppMap, type AppFeature } from './appMap.js';
import { PictureInView } from './AppPicture.js';
import { EMPTY_QA_OVERVIEW, readQaOverview, type QaOverview, type QaProject } from './overview.js';
import { QaOverviewPage, testsPartialIn, type QaAppView } from './QaOverviewPage.js';
import { qaNewSuiteHref, qaRunHref, qaTestHref, type QaTest } from './qaTests.js';
import { useAppMap } from './useAppMap.js';

/** The agent's instruction. The person's own sentence follows it and stays theirs to change before they send it. */
const TRY_PROMPT = 'Try this in the running app once and tell me what you saw. When it works, save the steps as a Workflow with the purpose test in this repository, so it can run again without you.\n\nThis should always work: ';

/** The same for a feature of the app, in the words of its page. */
const TRY_FEATURE_PROMPT = 'Try this in the running app once and tell me what you saw.';
const makeTestPrompt = ({ page }: AppFeature) => 'Try this in the running app once and tell me what you saw. When it works, save it as a test of this feature: '
    + 'a Workflow with the purpose test in this repository, so it can run again without you. '
    + `Then name it under "## Tests" in ${APP_FEATURE_PAGE_FOLDER}/${page.name}.md, as "- [its title](/.happier/workflows/its-file.yaml)".`;

function featureWords({ page }: AppFeature): string {
    return [
        page.title,
        page.way.length === 0 ? null : `The way in:\n${page.way.map((step, index) => `${index + 1}. ${step}`).join('\n')}`,
        page.worksWhen === undefined ? null : `You know it works when ${page.worksWhen}`,
        page.notReached === undefined ? null : `It wasn't reached the last time: ${page.notReached}`,
    ].filter(part => part !== null).join('\n\n');
}

const NO_PROJECTS: readonly QaProject[] = [];

function QaPage() {
    const hostApi = usePluginHostApi();
    const { active } = usePluginSurfaceActivity();
    const account = useSurfaceContext().accountScope;
    const serverId = account?.serverId;
    const [overview, setOverview] = useState<QaOverview>(EMPTY_QA_OVERVIEW);
    const shown = useRef(overview);
    const [reading, setReading] = useState(0);
    const [openFailed, setOpenFailed] = useState(false);
    const [view, setView] = useState<QaAppView['view']>('tests');
    const [chosen, setChosen] = useState<string>();
    const [inView, setInView] = useState<ReadonlySet<string>>(new Set());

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

    const start = async (prompt: string, project: QaProject | undefined) => {
        const place = project?.target?.kind === 'machine' ? project.target.project : undefined;
        setOpenFailed(false);
        try {
            await hostApi.openNewSession({
                prompt,
                ...(serverId !== undefined && place ? { placement: { kind: 'exactTarget' as const, serverId, machineId: place.machineId, directory: place.directory } } : {}),
            });
        } catch {
            setOpenFailed(true);
        }
    };

    // A list of Projects that can't be read for a moment takes no map away.
    const listed = useRef(NO_PROJECTS);
    if (overview.projects?.value) listed.current = overview.projects.value;
    const projects = useMemo(() => listed.current.filter(project => project.target?.kind === 'machine'), [overview.projects]);
    const project = projects.find(({ key }) => key === chosen) ?? projects[0];
    const pictureNames = useMemo(() => [...inView], [inView]);
    const app = useAppMap(project, active && view === 'app', pictureNames);
    const { ready, retry, unavailable } = app;
    const testsRead = project !== undefined && overview.tests.has(project.key);
    const testsComplete = testsRead && !testsPartialIn(overview, project);
    const mapOf = useMemo(() => project && ready && testsRead ? (tests: readonly QaTest[]) => buildAppMap({
        project, pages: ready.pages, unreadable: ready.unreadable, tests, testsComplete }) : undefined, [project, ready, testsComplete, testsRead]);
    const lost = unavailable !== undefined;
    const pictures = useMemo(() => new Map((ready?.pages ?? []).flatMap(({ name }): [string, string | null][] => {
        const picture = app.pictures.get(name);
        if (picture) return [[name, `data:image/png;base64,${picture}`]];
        // Nobody can read the rest now, so those say in words what one sees.
        return picture === null || lost ? [[name, null]] : [];
    })), [app.pictures, lost, ready]);
    const tellInView = useCallback((name: string, visible: boolean) => setInView(before => {
        if (before.has(name) === visible) return before;
        const next = new Set(before);
        if (visible) next.add(name);
        else next.delete(name);
        return next;
    }), []);

    return <PictureInView.Provider value={tellInView}><QaOverviewPage
        overview={overview}
        openFailed={openFailed}
        onOpenTest={target => void open(qaTestHref(target, serverId))}
        onNewSuite={project => void open(qaNewSuiteHref(project?.workspaceId, serverId))}
        onOpenRun={run => void open(qaRunHref(run, account))}
        onRetry={() => setReading(count => count + 1)}
        onTry={(sentence, project) => start(`${TRY_PROMPT}${sentence}`, project)}
        {...(project ? { app: {
            view, projects, project, mapOf, pictures,
            onViewChange: next => {
                // The Project stays the one that was opened, also when the list is read again.
                if (next === 'app') setChosen(before => before ?? (projects.find(({ offline }) => !offline) ?? project).key);
                setView(next);
            },
            onProjectChange: ({ key }) => setChosen(key),
            read: project.offline ? 'offline' : unavailable ? unavailable.reason : mapOf ? 'ready' : 'loading',
            onRetry: () => { setReading(count => count + 1); retry(); },
            onTryNow: feature => start(`${TRY_FEATURE_PROMPT}\n\n${featureWords(feature)}`, feature.project),
            onMakeTest: feature => start(`${makeTestPrompt(feature)}\n\n${featureWords(feature)}`, feature.project),
        } } : {})}
    /></PictureInView.Provider>;
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(QaPage);
