/**
 * A person's press on Run now outside the Workflow's own page. The route's `intent=run` alone is no press: the
 * same address comes back with a reload or from somebody's link, and then the start sheet waits for Start.
 */
let pressedWorkflowId: string | null = null;

export function openWorkflowToRun(router: Readonly<{ push: (href: never) => void }>, workflowId: string,
    params: Readonly<{ serverId?: string }> = {}): void {
    pressedWorkflowId = workflowId;
    router.push({ pathname: '/workflows/[id]', params: { ...params, id: workflowId, intent: 'run' } } as never);
}

/** Whether this Workflow was opened by that press. True once. */
export function takeWorkflowRunPress(workflowId: string): boolean {
    const pressed = pressedWorkflowId === workflowId;
    pressedWorkflowId = null;
    return pressed;
}
