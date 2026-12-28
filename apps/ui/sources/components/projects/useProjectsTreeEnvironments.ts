import * as React from 'react';
import type { DeploymentEnvironmentCollectionV1 } from '@happier-dev/deployments/contracts/v1';

import { useCurrentRouteParamsSelector } from '@/components/appShell/workspace/currentRouteLocation';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { retainDeep, retainKeyedRows } from '@/sync/domains/state/structuralSharing';

import { useDeploymentEnvironmentRowParts } from './deployments/DeploymentEnvironmentCollection';
import { deploymentEnvironmentRowFact, deploymentEnvironmentRunsOnMachine } from './deployments/rows/deploymentEnvironmentRowFact';
import { useDeploymentPresentationDemand } from './deployments/useDeploymentPresentationDemand';
import { groupDeploymentRowsByProject } from './deployments/deploymentProjectGroups';
import { useActiveDeploymentAccountLifetime, useDeploymentInventory } from './deployments/useDeploymentProject';
import { readProjectRouteStringParam } from './detail/projectRouteState';
import { useProjectSourceName } from './sources/useProjectSources';
import type {
  ProjectsTreeEnvironment,
  ProjectsTreeProject,
} from './projectsTreeRows';

type EnvironmentItem = DeploymentEnvironmentCollectionV1['items'][number];
const NO_ITEMS: readonly EnvironmentItem[] = Object.freeze([]);
const selectOpenProject = (params: Readonly<Record<string, string | string[] | undefined>>) => ({
  projectSourceId: readProjectRouteStringParam(params.projectSourceId),
  serverId: readProjectRouteStringParam(params.serverId),
});

/**
 * The Projects tree's Environments (pfc-redesign dProject, reach board "One tree"): each tree Project whose Source
 * deploys gets its Environments, read as the one environment row at rail density, and a Project that only deploys
 * (no checkout on this Home; lab rdProj: plausible, status) is listed with its Environments after them, grouped by
 * the owner Services groups through. One read serves the whole tree: the Account's Environment collection Services
 * already demands (the same owner and push invalidation), only while the tree is presented. Unchanged Projects keep
 * their identity.
 */
export function useProjectsTreeEnvironments(
  projects: readonly ProjectsTreeProject[],
  hiddenSourceIds?: ReadonlySet<string>,
): readonly ProjectsTreeProject[] {
  const lifetime = useActiveDeploymentAccountLifetime();
  const demand = useDeploymentPresentationDemand(useLayoutPresentationActive());
  const read = useDeploymentInventory(lifetime, demand);
  const items = read.snapshot.value?.items ?? NO_ITEMS;
  const parts = useDeploymentEnvironmentRowParts(items, 'projects-tree.environment', lifetime, 'rail');
  const serverId = lifetime?.scope.serverId ?? null;
  const open = useCurrentRouteParamsSelector(selectOpenProject);
  const missingProject = open.projectSourceId && (!open.serverId || open.serverId === serverId)
    && !hiddenSourceIds?.has(open.projectSourceId)
    && !projects.some((project) => project.source?.source.id === open.projectSourceId)
    && !parts.some((row) => row.projectSourceId === open.projectSourceId && row.projectName)
    ? open.projectSourceId : null;
  const openProjectName = useProjectSourceName(lifetime, missingProject);
  const previous = React.useRef<readonly ProjectsTreeProject[] | null>(null);
  return React.useMemo(() => {
    const projectBySource = new Map<string, ProjectsTreeProject>();
    for (const project of projects) {
      const id = project.source?.source.id;
      if (id && !projectBySource.has(id)) projectBySource.set(id, project);
    }
    const itemById = new Map(items.map((item) => [item.environment.id, item] as const));
    const bySource = new Map<string, ProjectsTreeEnvironment[]>();
    const deployOnly: Array<Readonly<{ projectSourceId: string; projectName: string | null; environment: ProjectsTreeEnvironment }>> = [];
    for (const part of parts) {
      const project = projectBySource.get(part.projectSourceId);
      if (!project && hiddenSourceIds?.has(part.projectSourceId)) continue;
      const environmentServerId = project?.source?.serverId ?? serverId;
      if (!environmentServerId) continue;
      const environment: ProjectsTreeEnvironment = {
        serverId: environmentServerId,
        projectSourceId: part.projectSourceId,
        environmentId: part.environmentId,
        title: part.title,
        titleQualifier: part.titleQualifier ?? null,
        // The row's end (lab rdProj): its state through the one Environment state mark, else its one quiet fact.
        fact: deploymentEnvironmentRowFact(part, itemById.get(part.environmentId)),
        state: part.state,
        platform: part.platformMark,
        ...(part.catalog ? { catalog: part.catalog } : {}),
        unlinked: part.unlinked,
        // A collapsed Project's rollup: a state that speaks needs you; a deploy at work is working.
        attention: part.state ? (part.state.tone === null ? 'working' : 'needs-you') : null,
        // Opened, a deployed Environment reads what runs on its Machine; one never deployed has nothing beneath.
        machineId: deploymentEnvironmentRunsOnMachine(itemById.get(part.environmentId)),
      };
      if (!project) { deployOnly.push({ projectSourceId: part.projectSourceId, projectName: part.projectName, environment }); continue; }
      const list = bySource.get(part.projectSourceId);
      if (list) list.push(environment);
      else bySource.set(part.projectSourceId, [environment]);
    }
    const before = new Map(previous.current?.map((project) => [project.key, project] as const));
    const withEnvironments = (project: ProjectsTreeProject, incoming: readonly ProjectsTreeEnvironment[]): ProjectsTreeProject => {
      const prior = before.get(project.key);
      const environments = retainKeyedRows(prior?.environments, incoming, (environment) => environment.environmentId);
      return retainDeep(prior, { ...project, environments });
    };
    const joined = projects.map((project) => {
      const incoming = project.source ? bySource.get(project.source.source.id) : undefined;
      return incoming ? withEnvironments(project, incoming) : project;
    });
    // Environments whose Project name the read withholds stay in Services only: one placeholder never names a Project.
    const openProject = missingProject && openProjectName ? { key: missingProject, title: openProjectName } : null;
    const deployOnlyProjects = serverId ? groupDeploymentRowsByProject(deployOnly, openProject).named.map((group) => withEnvironments({
      key: `deployments:${group.key}`, name: group.title, checkouts: [],
      deploymentSource: { serverId, projectSourceId: group.key },
    }, group.rows.map((row) => row.environment))) : [];
    const output = deployOnlyProjects.length === 0 ? joined : [...joined, ...deployOnlyProjects];
    previous.current = output;
    return output;
  }, [items, parts, projects, serverId, missingProject, openProjectName, hiddenSourceIds]);
}

const selectOpenEnvironmentId = (params: Readonly<Record<string, string | string[] | undefined>>): string | null =>
  typeof params.deploymentEnvironment === 'string' ? params.deploymentEnvironment : null;

/** The Environment on screen (the Environment route's own param), so its tree row is selected and its Project open. */
export function useProjectsTreeOpenEnvironmentId(): string | null {
  return useCurrentRouteParamsSelector(selectOpenEnvironmentId);
}
