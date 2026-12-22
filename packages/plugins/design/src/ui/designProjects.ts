import type { JsonValue } from '@happier-dev/plugin-sdk';
import { ProjectsListOutputV1Schema } from '@happier-dev/plugin-sdk/actions';

type ExecuteAction = (
  actionId: string,
  input: JsonValue,
  options: { signal: AbortSignal },
) => Promise<unknown>;

export type DesignProjectChoice = Readonly<{
  projectKey: string;
  sourceId?: string;
  /** What Design calls the Project (`designProjectLabel`): the person's label, else its checkout folder. */
  label: string;
  /** The person added this Project (the host's Project list shows it); a folder only a Session brought is not. */
  listed: boolean;
}>;

/** Read the Project owner's list. Consumers choose between Projects or exact checkouts. */
export async function readDesignProjectRows(executeAction: ExecuteAction, serverId: string, signal: AbortSignal) {
  return ProjectsListOutputV1Schema.parse(await executeAction('projects.list', { serverId }, { signal }));
}

/** The Projects a Work can be linked to: one row per Project, preferring the listing that carries its Project Source. */
export async function listDesignProjects(
  executeAction: ExecuteAction,
  serverId: string,
  signal: AbortSignal,
) {
  const page = await readDesignProjectRows(executeAction, serverId, signal);
  const projects = new Map<string, (typeof page.items)[number]>();
  for (const item of page.items) {
    const current = projects.get(item.project.projectKey);
    if (
      !current ||
      (current.sourceId === undefined && item.sourceId !== undefined)
    )
      projects.set(item.project.projectKey, item);
  }
  return {
    complete: page.coverage === 'complete' && !page.truncated,
    projects: [...projects.values()].map((item): DesignProjectChoice => ({
      projectKey: item.project.projectKey,
      label: designProjectLabel(item.label ?? item.rootPath),
      listed: item.listed,
      ...(item.sourceId ? { sourceId: item.sourceId } : {}),
    })),
  };
}

/**
 * A Project without its own label is listed by its checkout path; like the host's Project list, Design names it by
 * the checkout folder ("Landing", never a path or a key). A label the person gave the Project is shown as it is.
 */
export function designProjectLabel(label: string) {
  if (!/^(?:[/\\~]|[A-Za-z]:[/\\])/u.test(label)) return label;
  return (
    label
      .split(/[/\\]+/u)
      .filter(Boolean)
      .at(-1) ?? label
  );
}
