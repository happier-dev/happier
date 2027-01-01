/** Where each way into a new workflow goes; the editor owns what happens next. */
export const WORKFLOWS_NEW_ROUTE = '/workflows/new';
export const WORKFLOWS_IMPORT_ROUTE = '/workflows/new?importJson=1';
/** An empty suite of the Account. Its address says what it is for, so any page can link to it. */
export const WORKFLOWS_NEW_SUITE_ROUTE = '/workflows/new?purpose=suite';
export const WORKFLOWS_RUN_SETTINGS_ROUTE = '/workflows/settings';
export const WORKFLOWS_LIBRARY_ROUTE = '/workflows';
export const WORKFLOWS_EVENTS_ROUTE = '/workflows/events';
export const WORKFLOWS_RUNS_ROUTE = '/workflows/runs';
/** Runs, narrowed to one saved Workflow through the list's own Workflow filter. */
export function createWorkflowRunsRoute(workflowId: string) {
    return { pathname: WORKFLOWS_RUNS_ROUTE, params: { workflow: workflowId } } as const;
}
/** The library with New schedule open on one saved Data View. */
export function createDataViewScheduleRoute(view: Readonly<{ artifactId: string; name: string }>) {
    return { pathname: WORKFLOWS_LIBRARY_ROUTE, params: { scheduleView: view.artifactId, scheduleViewName: view.name } } as const;
}
/** An empty suite of one Project: Create writes its file into that Project's folder, where it also runs. */
export function createProjectSuiteRoute(projectSourceId: string, serverId: string) {
    return { pathname: WORKFLOWS_NEW_ROUTE, params: { purpose: 'suite', serverId, projectSourceId } } as const;
}
/** One observed event, read in the main pane beside the column or pushed on a phone. */
export function createWorkflowEventRoute(eventKey: string): `/workflows/events/${string}` {
    return `${WORKFLOWS_EVENTS_ROUTE}/${encodeURIComponent(eventKey)}`;
}
export function isWorkflowEventsPath(pathname: string): boolean {
    return pathname === WORKFLOWS_EVENTS_ROUTE || pathname.startsWith(`${WORKFLOWS_EVENTS_ROUTE}/`);
}
