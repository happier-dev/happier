import type { DemoStory } from '@happier-dev/protocol/demo/story';
import { MACHINE_VITALS_ACTION_INPUT_SCHEMAS } from '@happier-dev/protocol/actions/specs/machineVitals';
import { ProjectsListInputSchema } from '@happier-dev/protocol/actions/specs/projects';
import { PROJECT_DEFINITION_INSPECT_ACTION_ID } from '@happier-dev/protocol/actions/projectDefinitionActionIdsV1';
import { ProjectDefinitionInspectInputSchema, type ProjectDefinitionInspectOutput } from '@happier-dev/protocol/actions/projectDefinitionActionFamily';
import { PROJECT_SOURCE_LIST_ACTION_ID_V1, PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { projectMachineVitalsSeriesV1 } from '@happier-dev/protocol/machines/resources/machineResourceSummaryV1';
import type { MachineVitalsSnapshotV1 } from '@happier-dev/protocol/machines/vitals/machineVitalsRpcV1';
import { ProjectSourcesListInputV1Schema, ProjectSourcesReadInputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { WorkspaceRefV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import {
    WidgetInstanceActionInputSchemasV1,
    createWidgetAreaActionPortV1, createWidgetAreaLayoutArtifactPortV1, createWidgetSurfaceArtifactPortV1, resolveHostWidgetAreaPresetsV1,
    type WidgetAreaLayoutArtifactTransportV1, type WidgetSurfaceRefV1,
} from '@happier-dev/protocol/widgets';
import { storage } from '@/sync/domains/state/storage';
import type { DefaultActionExecutorOptions } from '@/sync/ops/actions/defaultActionExecutor';
import { listProjectsForActions } from '@/sync/ops/actions/listProjects';
import { demoUnavailableError, demoUnavailableResult } from '@/sync/runtime/demoUnavailable';
import type { DemoBackend } from './demoBackend';

export function registerDemoBrowse(backend: DemoBackend, story: DemoStory) {
    const { sample, history } = story.vitals;
    const points = history.points.filter(point => point !== null);
    const series = (value: (point: (typeof points)[number]) => number | null) => points.map(point => ({ t: point.t, y: value(point) }));
    const rate = (bytes: number | null, observedMs = history.bucketMs) => bytes === null ? null : bytes * 1000 / observedMs;
    const vitals: MachineVitalsSnapshotV1 = {
        state: 'unavailable', sample, series5m: projectMachineVitalsSeriesV1({
            cpu: series(point => point.cpu),
            memory: series(point => sample.memory.reported && point.mem !== null ? Math.max(0, sample.memory.totalBytes - point.mem) : null),
            networkRx: series(point => rate(point.rx, point.rxObservedMs)), networkTx: series(point => rate(point.tx, point.txObservedMs)),
        }, sample.sampledAt),
    };
    backend.registerAction('machines.vitals.get', input => {
        const target = MACHINE_VITALS_ACTION_INPUT_SCHEMAS['machines.vitals.get'].parse(input);
        return target.machineId === story.plugins.machineId ? { ok: true, result: vitals } : demoUnavailableResult();
    });
    backend.registerAction('machines.vitals.history.get', input => {
        const target = MACHINE_VITALS_ACTION_INPUT_SCHEMAS['machines.vitals.history.get'].parse(input);
        return target.machineId === story.plugins.machineId && !target.serviceId
            ? { ok: true, result: { ...history, range: target.range } } : demoUnavailableResult();
    });

    const sources = story.projects.sources;
    backend.registerAction('projects.list', async input => ({
        ok: true, result: await listProjectsForActions(ProjectsListInputSchema.parse(input)),
    }));
    backend.registerAction(PROJECT_SOURCE_LIST_ACTION_ID_V1, input => {
        const { cursor, query, audience, sharedWithTeamId } = ProjectSourcesListInputV1Schema.parse(input);
        const matches = cursor || audience || sharedWithTeamId ? []
            : sources.filter(source => source.name.toLowerCase().includes(query?.trim().toLowerCase() ?? ''));
        return { ok: true, result: { ok: true, sources: matches, coverage: { complete: true, nextCursor: null } } };
    });
    backend.registerAction(PROJECT_SOURCE_READ_ACTION_ID_V1, input => {
        const { sourceId } = ProjectSourcesReadInputV1Schema.parse(input);
        const source = sources.find(row => row.id === sourceId);
        return { ok: true, result: source
            ? { ok: true, source, canManage: false } : { ok: false, error: 'source_unavailable' } };
    });

    const scope = { serverId: story.serverId, accountId: story.profile.id };
    const workspaceRefs = story.projects.rows.flatMap(row => row.content?.t === 'plain' && row.key.kind === 'workspace-ref'
        ? [WorkspaceRefV1Schema.parse(row.content.v.value)] : []);
    storage.getState().applyProjectAccountRowsForScope(scope, {
        scope, status: 'ready', coverage: 'complete', lastReadyAtMs: story.nowMs,
        workspaceRefs,
        relationships: [], organizations: [], revisionsByPhysicalKey: {},
    });

    // The story checkouts have no Project manifest or detected command declarations.
    const inspection = {
        definition: { basis: { kind: 'absent' }, document: null },
        detection: { entries: [], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
        importCandidates: [],
    } satisfies ProjectDefinitionInspectOutput;
    backend.registerAction(PROJECT_DEFINITION_INSPECT_ACTION_ID, (input, context) => {
        const { workspace, read, reviewSetupConsent, reviewSharedSetup } = ProjectDefinitionInspectInputSchema.parse(input);
        if (context?.expectedAccountId && context.expectedAccountId !== scope.accountId) return demoUnavailableResult();
        if (reviewSetupConsent || reviewSharedSetup || !workspaceRefs.some(ref => ref.id === workspace.workspaceId
            && ref.serverId === workspace.serverId && ref.machineId === workspace.machineId && ref.rootPath === workspace.rootPath)) {
            return demoUnavailableResult();
        }
        switch (read?.kind ?? 'scripts') {
            case 'overview':
            case 'rail':
            case 'scripts':
            case 'services':
                return { ok: true, result: inspection };
            default:
                return demoUnavailableResult();
        }
    });

    // The HTTP reader and the demo Action port share the story's empty saved-view inventory.
    const savedWidgetLayouts = { items: [], hasUnclassified: false };
    backend.registerHttp('/v1/artifacts', (url, init, input) => {
        const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
        const kinds = url.searchParams.getAll('kind');
        if (method.toUpperCase() !== 'GET' || kinds.length !== 1 || kinds[0] !== 'widget_area_layout'
            || Array.from(url.searchParams.keys()).some(key => key !== 'kind' && key !== 'limit' && key !== 'cursor')) {
            return Response.json(demoUnavailableResult(), { status: 403 });
        }
        return Response.json(savedWidgetLayouts);
    });

    const refuseLayoutWrite = async () => { throw demoUnavailableError('Widget layout edit'); };
    const transport: WidgetAreaLayoutArtifactTransportV1 = {
        read: async () => null,
        list: async () => savedWidgetLayouts,
        create: refuseLayoutWrite, update: refuseLayoutWrite, delete: refuseLayoutWrite,
    };
    const presetsFor = (surface: WidgetSurfaceRefV1, options?: DefaultActionExecutorOptions) => {
        const { serverId, accountId, artifactId, owner } = surface;
        if (serverId !== scope.serverId || accountId !== scope.accountId || artifactId) return undefined;
        if (owner.kind === 'project' && workspaceRefs.some(ref => (ref.projectKey ?? ref.id) === owner.projectId)) {
            return resolveHostWidgetAreaPresetsV1(surface);
        }
        if (owner.kind === 'corePage') {
            return options?.resolveWidgetAreaPresets?.(surface) ?? resolveHostWidgetAreaPresetsV1(surface);
        }
        return undefined;
    };
    backend.registerAction('widgets.item.list', async (input, context, options) => {
        const { surface } = WidgetInstanceActionInputSchemasV1['widgets.item.list'].parse(input);
        const presets = presetsFor(surface, options);
        if (!presets) return demoUnavailableResult();
        const area = createWidgetAreaActionPortV1(target => createWidgetSurfaceArtifactPortV1(transport, {
            surface: target, presets, isCurrent: () => true,
        }));
        const result = await area.read(surface, context ?? {}, context?.signal);
        if ('ok' in result && result.ok === false) return result;
        return { ok: true, result: surface.owner.kind === 'project' ? { ...result, canEdit: false } : result };
    });
    backend.registerAction('widgets.area.layout.list', async (input, context, options) => {
        const { surface } = WidgetInstanceActionInputSchemasV1['widgets.area.layout.list'].parse(input);
        const presets = presetsFor(surface, options);
        if (!presets) return demoUnavailableResult();
        const port = createWidgetAreaLayoutArtifactPortV1(transport, { surface, presets, isCurrent: () => true });
        return { ok: true, result: { surface, layouts: await port.list(context?.signal) } };
    });
}
