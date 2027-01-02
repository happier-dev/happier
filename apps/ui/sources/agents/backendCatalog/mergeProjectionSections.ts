import {
    DAEMON_PROJECTION_LIST_EXTENSIONS,
    DAEMON_PROJECTION_SESSION_ACTIONS,
    DAEMON_PROJECTION_SESSION_INBOX_RESOURCES,
    DAEMON_PROJECTION_SESSION_PLUGIN_UI,
    daemonProjectionSectionsCover,
    readDaemonProjectionSectionPlugins,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { MachineContributionRegistryProjectionDescribeResult } from '@/sync/ops/machineContributionRegistryProjection';

type ReadyProjection = Extract<MachineContributionRegistryProjectionDescribeResult, { supported: true }>;

/** Independent demands publish into one held answer, qualified by its admitted manifest. */
export function mergeProjectionSections(incoming: ReadyProjection, previous: ReadyProjection): ReadyProjection {
    const next = incoming.deferredProjection;
    const before = previous.deferredProjection;
    if (!next || next.manifest.projectionDigest !== (before?.manifest.projectionDigest ?? previous.projectionDigest)) return incoming;
    // A full answer already covers every section of this same manifest.
    if (!before) return previous;
    if (daemonProjectionSectionsCover(next.manifest, next.loadedSections, before.loadedSections)) return incoming;
    if (daemonProjectionSectionsCover(next.manifest, before.loadedSections, next.loadedSections)) return previous;

    const loaded = new Set(next.loadedSections);
    const field = <K extends keyof ReadyProjection['projection']>(name: K): ReadyProjection['projection'][K] =>
        loaded.has(name) ? incoming.projection[name] : previous.projection[name];
    // Plugin slices of one manifest join: each answer holds exact entries for the plugins it read.
    const sliced = (section: string) => readDaemonProjectionSectionPlugins(next.loadedSections, section) instanceof Set;
    const joined = <T extends object>(section: string, before: T | undefined, after: T | undefined): T | undefined =>
        sliced(section) ? { ...before, ...after } as T : undefined;
    const partialPluginUi = !loaded.has('familiesById.pluginUi') && (sliced('familiesById.pluginUi')
        || loaded.has('searchProviders') || loaded.has(DAEMON_PROJECTION_LIST_EXTENSIONS)
        || loaded.has(DAEMON_PROJECTION_SESSION_PLUGIN_UI));
    const pluginUi = partialPluginUi ? { ...previous.projection.familiesById.pluginUi?.entriesById,
        ...incoming.projection.familiesById.pluginUi?.entriesById } : undefined;
    const partialAgents = !loaded.has('agentsById') && sliced('agentsById');
    const partialActions = !loaded.has('actionsById')
        && (loaded.has('searchProviders') || loaded.has(DAEMON_PROJECTION_SESSION_ACTIONS) || sliced('actionsById'));
    const partialResources = !loaded.has('resourcesById')
        && (loaded.has(DAEMON_PROJECTION_SESSION_INBOX_RESOURCES) || sliced('resourcesById'));
    const machineProvisioners = joined('familiesById.machineProvisioners',
        previous.projection.familiesById.machineProvisioners?.entriesById,
        incoming.projection.familiesById.machineProvisioners?.entriesById);
    // An unchanged response refers to the issuer's held inputs. A concurrent
    // section publication has expanded that answer, so publish the joined facts.
    const { unchanged: _unchanged, ...response } = incoming;
    return {
        ...previous,
        ...response,
        projection: {
            ...previous.projection,
            ...incoming.projection,
            installedPackagesById: field('installedPackagesById'),
            agentsById: partialAgents
                ? { ...previous.projection.agentsById, ...incoming.projection.agentsById } : field('agentsById'),
            actionsById: partialActions
                ? { ...previous.projection.actionsById, ...incoming.projection.actionsById } : field('actionsById'),
            resourcesById: partialResources
                ? { ...previous.projection.resourcesById, ...incoming.projection.resourcesById } : field('resourcesById'),
            settingsById: field('settingsById'),
            familiesById: { ...previous.projection.familiesById, ...incoming.projection.familiesById,
                ...(pluginUi ? { pluginUi: { family: 'pluginUi' as const, entriesById: pluginUi } } : {}),
                ...(machineProvisioners ? {
                    machineProvisioners: { family: 'machineProvisioners' as const, entriesById: machineProvisioners },
                } : {}),
            },
        },
        deferredProjection: {
            manifest: next.manifest,
            loadedSections: [...new Set([...before.loadedSections, ...next.loadedSections])],
        },
        sectionBodies: new Map([...(previous.sectionBodies ?? []), ...(incoming.sectionBodies ?? [])]),
    };
}
