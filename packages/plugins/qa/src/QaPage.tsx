import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { defineUiSurface, usePluginHostApi, usePluginSurfaceActivity, useSurfaceContext } from '@happier-dev/plugin-ui';
import { APP_FEATURE_PAGE_FOLDER } from '@happier-dev/plugin-sdk/resources';

import { buildAppMap, type AppFeature } from './appMap.js';
import { PictureInView } from './AppPicture.js';
import { EMPTY_QA_OVERVIEW, readQaOverview, type QaOverview, type QaProject } from './overview.js';
import { QaOverviewPage, testsPartialIn } from './QaOverviewPage.js';
import { confirmedQaPasses, qaNewSuiteHref, qaRunHref, qaTestHref, type QaTest } from './qaTests.js';
import { useAppMap } from './useAppMap.js';

/** The agent's instruction. The person's own sentence follows it and stays theirs to change before they send it. */
const TRY_PROMPT = 'Try this in the running app once and tell me what you saw. When it works, save the steps as a Workflow with the purpose test in this repository, so it can run again without you.\n\nThis should always work: ';

/** What the request of an exploration says first. The skill carries the rules; this is the person's own part. */
const EXPLORE_PROMPT = 'Go through this app and find out what it can do.';

/** The same for a feature of the app, in the words of its page. */
const TRY_FEATURE_PROMPT = 'Try this in the running app once and tell me what you saw.';
const makeTestPrompt = ({ page }: AppFeature) => 'Try this in the running app once and tell me what you saw. When it works, save it as a test of this feature: '
    + 'a Workflow with the purpose test in this repository, so it can run again without you. '
    // A try whose last step was refused leaves a test that no page names, and the button is still there.
    + 'If .happier/workflows already has a test of this feature, use that one, changed where it needs to be, and add no second. '
    + `Then name it under "## Tests" in ${APP_FEATURE_PAGE_FOLDER}/${page.name}.md, as "- [its title](/.happier/workflows/its-file.yaml)". `
    + `If only that last step fails, keep the test, tell me "Saved .happier/workflows/its-file.yaml. Couldn't link it to ${page.title}." and why, and when I ask you to try again, repeat only that step.`;

function featureWords({ page }: AppFeature): string {
    return [
        page.title,
        page.way.length === 0 ? null : `The way in:\n${page.way.map((step, index) => `${index + 1}. ${step}`).join('\n')}`,
        page.worksWhen === undefined ? null : `You know it works when ${page.worksWhen}`,
        page.notReached === undefined ? null : `It wasn't reached the last time: ${page.notReached}`,
    ].filter(part => part !== null).join('\n\n');
}

const NO_PROJECTS: readonly QaProject[] = [];

function readAppLocation(subPath: string | undefined) {
    const match = /^app\/([^/]+)(?:\/([^/]+)\.md)?$/u.exec(subPath ?? '');
    if (!match) return undefined;
    try {
        return {
            projectKey: decodeURIComponent(match[1]!),
            featureName: match[2] === undefined ? undefined : decodeURIComponent(match[2]),
        };
    } catch { return undefined; }
}

const mapLocation = (project: QaProject) => `app/${encodeURIComponent(project.key)}`;

function QaPage(props: RenderContext) {
    const { accountScope, target } = useSurfaceContext();
    const checkoutId = target.kind === 'project' ? target.checkout?.id : undefined;
    const branch = target.kind === 'project' ? target.branch : undefined;
    const inProject = target.kind === 'project';
    const key = JSON.stringify([accountScope?.serverId, accountScope?.accountId,
        inProject ? target.projectKey : null, checkoutId, branch]);
    return <ScopedQaPage key={key} render={props} inProject={inProject} checkoutId={checkoutId} branch={branch} />;
}

function ScopedQaPage({ render: { subPath, signal }, inProject, checkoutId, branch }: Readonly<{
    render: RenderContext; inProject: boolean; checkoutId?: string; branch?: string;
}>) {
    const hostApi = usePluginHostApi();
    const { active } = usePluginSurfaceActivity();
    const account = useSurfaceContext().accountScope;
    const location = readAppLocation(subPath);
    const view = location ? 'app' : 'tests';
    const serverId = account?.serverId;
    const [overview, setOverview] = useState<QaOverview>(EMPTY_QA_OVERVIEW);
    const shown = useRef(overview);
    const [reading, setReading] = useState(0);
    const [openFailed, setOpenFailed] = useState(false);
    const lastMapProject = useRef<string | undefined>(undefined);
    const [inView, setInView] = useState<ReadonlySet<string>>(new Set());

    // Coming back to the page reads again and keeps what it shows until the new answers are here.
    useEffect(() => {
        const controller = new AbortController();
        const projectScope = inProject ? {
            ...(checkoutId === undefined ? {} : { workspaceId: checkoutId }), ...(branch === undefined ? {} : { branch }),
        } : undefined;
        if (!active) return;
        const previous = shown.current;
        void readQaOverview({ hostApi, serverId, active, signal: controller.signal, previous, confirmedPasses: confirmedQaPasses(previous),
            ...(projectScope ? { projectScope } : {}), onChange: next => {
            shown.current = next;
            setOverview(next);
        } });
        return () => controller.abort();
    }, [active, branch, checkoutId, hostApi, inProject, reading, serverId]);

    const open = useCallback(async (href: string) => {
        setOpenFailed(false);
        try {
            await hostApi.executeAction('workspace.tabs.open', { href });
        } catch {
            setOpenFailed(true);
        }
    }, [hostApi]);

    const navigate = async (path: string, backLocation?: string) => {
        setOpenFailed(false);
        try {
            await hostApi.replacePageLocation(path, { signal, ...(backLocation === undefined ? {} : { backLocation }) });
        } catch {
            if (!signal.aborted) setOpenFailed(true);
        }
    };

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

    /** Going through the whole app is a Review of its own; the person sees its request before it starts. */
    const explore = async (project: QaProject) => {
        const place = project.target?.kind === 'machine' ? project.target.project : undefined;
        if (!place || serverId === undefined) return;
        setOpenFailed(false);
        try {
            await hostApi.openNewSession({
                exploreApp: { workspaceId: project.workspaceId },
                prompt: EXPLORE_PROMPT,
                placement: { kind: 'exactTarget', serverId, machineId: place.machineId, directory: place.directory },
            });
        } catch {
            setOpenFailed(true);
        }
    };
    // A list of Projects that can't be read for a moment takes no map away.
    const listed = useRef(NO_PROJECTS);
    if (overview.projects?.value) listed.current = overview.projects.value;
    const projects = useMemo(() => listed.current.filter(project => project.target?.kind === 'machine'), [overview.projects]);
    const project = location ? projects.find(({ key }) => key === location.projectKey) : projects[0];
    const currentMapProject = location && project?.key;
    useEffect(() => {
        if (currentMapProject) lastMapProject.current = currentMapProject;
    }, [currentMapProject]);
    const pictureNames = useMemo(() => [...inView], [inView]);
    const app = useAppMap(project, active && view === 'app', pictureNames, location?.featureName);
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
            featureName: location?.featureName,
            onViewChange: next => {
                if (next === view) return;
                if (next === 'tests') {
                    void navigate('');
                    return;
                }
                const last = projects.find(({ key }) => key === lastMapProject.current);
                void navigate(mapLocation(last ?? projects.find(({ offline }) => !offline) ?? project), '');
            },
            onProjectChange: next => void navigate(mapLocation(next), ''),
            onFeatureChange: name => {
                const map = mapLocation(project);
                if (name === null) void navigate(map, '');
                else void navigate(`${map}/${encodeURIComponent(name)}.md`, map);
            },
            ...(serverId === undefined ? {} : { onMakeMap: () => void explore(project), onGoAgain: () => void explore(project) }),
            read: project.offline ? 'offline' : unavailable ? (unavailable.code ? 'not_answered' : unavailable.reason) : mapOf ? 'ready' : 'loading',
            onRetry: () => { setReading(count => count + 1); retry(); },
            onTryNow: feature => start(`${TRY_FEATURE_PROMPT}\n\n${featureWords(feature)}`, feature.project),
            onMakeTest: feature => start(`${makeTestPrompt(feature)}\n\n${featureWords(feature)}`, feature.project),
        } } : {})}
    /></PictureInView.Provider>;
}

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(QaPage);
