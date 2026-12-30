import * as React from 'react';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { DEPLOYMENT_STATUS_WIDGET_ID_V1, WidgetAreaReadFailureDetailsV1Schema, getWidgetSupportedSizesV1, isPublicProfileWidgetSurfaceV1, resolveWidgetGroupWidthFitV1, resolveWidgetSizeChoicesV1, supportsWidgetGroupsV1, type WidgetGroupWidthV1, type WidgetLayoutFragmentSummaryV1, type WidgetProjectAreaV1, type WidgetInputBindingsV1, type WidgetInstanceV1, type WidgetSurfaceRefV1, type WidgetSizeV1 } from '@happier-dev/protocol/widgets';

import { useAddressedWidgetAreaRuntime, useWidgetAreaRuntime } from '@/components/widgets/surface/WidgetAreaPluginUi';
import { prepareCurrentAppShellWidgetDeclarations } from '@/components/appShell/plugins/committedPluginUiProjection';
import { useHomeWidgetCandidates } from '@/components/hub/layout/useHomeWidgetCandidates';
import { useWidgetCatalogueOffers } from '@/components/widgets/widgetCatalogueOffers';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { useYourWidgetCandidatesState, type AccountInventoryStatus } from '@/components/widgets/definitions/useYourWidgetCandidates';
import { useYourWidgetLayoutFragments } from '@/components/widgets/definitions/useYourWidgetLayoutFragments';
import { reviewAddWidgetLayoutFragmentCommandV1, runAddWidgetLayoutFragmentCommandV1 } from '@/components/widgets/definitions/widgetLayoutFragmentCommands';
import { buildWidgetGroupFragmentEntry, WidgetGroupFragmentPreview } from '@/components/widgets/group/widgetGroupFragmentSetup';
import { useDeviceType } from '@/utils/platform/responsive';
import type { ItemAction } from '@/components/ui/lists/itemActions';
import {
    buildWidgetCandidateSetup,
    countWidgetInstances,
    groupWidgetCandidatesByPlugin,
    isConfigurableWidgetCandidate,
    partitionWidgetCandidatesBySource,
    runAcknowledgedWidgetSetupCommand,
    runWidgetSetupCommand,
    widgetDefinitionOfCandidate,
    widgetProvidedContext,
    widgetSetupRefusal,
    type WidgetSurfaceContext,
    type WidgetSetupCommandResult,
} from '@/components/widgets/surface/widgetSurfaceSetup';
import { WidgetSetupPreview } from '@/components/widgets/surface/WidgetSetupPreview';
import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { randomUUID } from '@/platform/randomUUID';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { t } from '@/text';

import type { SessionPluginRuntimeState } from '@/components/sessions/plugins/useSessionPluginRuntime';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { BUILTIN_WIDGET_FAMILIES, builtinWidgetFamilyOf, type BuiltinWidgetFamily } from './builtinWidgetFamilies';
import type { WidgetAddEntry, WidgetAddSection, WidgetAddWriter } from './widgetAddModel';
import type { WidgetSetupAdmissionResult, WidgetSetupDraft } from './widgetSetupModel';

/**
 * Home and a WorkBoard have no Session or page of their own: a Session input is chosen, never
 * borrowed. A personal area (a plugin page, a Project aside) passes the slots it fills instead.
 */
const NO_CONTEXT: WidgetSurfaceContext = Object.freeze({});
const NO_PROVIDED_CONTEXT = Object.freeze({});
const HOME_MONITORING_WIDGET_ORDER = ['service_check', 'machine_fleet', DEPLOYMENT_STATUS_WIDGET_ID_V1] as const;

/** What a personal surface says about its copies and where an add goes ("2 on Home", "Add to Home"). */
export type AccountWidgetSurfaceLabels = Readonly<{
    count: (count: number) => string;
    submit: string;
}>;

export type AccountWidgetAddInput = Readonly<{
    /** The catalogue has admitted these candidates for the selected surface. */
    candidates: readonly WidgetCandidate[];
    /** The surface's current copies; the gallery counts them by definition. */
    instances: readonly WidgetInstanceV1[];
    /** The surface's one add intent: rejects on refusal or returns its explicit acknowledged step result. */
    addInstance: WidgetAddWriter;
    scope: WidgetSurfaceRefV1 | null;
    labels: AccountWidgetSurfaceLabels;
    groupWidth?: WidgetGroupWidthV1;
    audience?: 'personal' | 'shared';
    /** What the surface fills on its own ("This page", "This checkout"); none on Home or a WorkBoard. */
    context?: WidgetSurfaceContext;
    renderSetupPreview?: (candidate: WidgetCandidate, preview: Readonly<{ draft: WidgetSetupDraft }>) => React.ReactNode;
    /** Saved groups (A7), on surfaces that hold groups: each adds one copy of the whole group. */
    fragments?: readonly WidgetLayoutFragmentSummaryV1[];
    fragmentActions?: (fragment: WidgetLayoutFragmentSummaryV1) => ItemAction[];
    addGroup?: (fragment: WidgetLayoutFragmentSummaryV1, draft: WidgetSetupDraft) => Promise<WidgetSetupCommandResult>;
    reviewGroup?: (fragment: WidgetLayoutFragmentSummaryV1, signal: AbortSignal) => Promise<WidgetSetupAdmissionResult>;
    /** A saved group's live preview in its pane. */
    renderGroupPreview?: (fragment: WidgetLayoutFragmentSummaryV1, draft: WidgetSetupDraft, waiting?: string) => React.ReactNode;
}>;

/**
 * What a personal surface's Add offers (lab `widget-add` wsplit A): Happier's own widgets (Built in),
 * each plugin's widgets under its name, and Your widgets, counted by the copies already there. Every
 * widget is added from its pane — inputs first, its live body at the chosen size, then Add — and a
 * widget without inputs that is already here stays Added. Every add is the surface's one add intent,
 * the same operation `widgets.item.add` performs for an agent.
 */
export function buildAccountWidgetAddSections(input: AccountWidgetAddInput): readonly WidgetAddSection[] {
    const context = input.context ?? NO_CONTEXT;
    const entry = (candidate: WidgetCandidate): WidgetAddEntry => {
        const definition = widgetDefinitionOfCandidate(candidate);
        const copies = countWidgetInstances(input.instances, definition);
        const configurable = isConfigurableWidgetCandidate(candidate);
        const buildSetup = (addInstance: WidgetAddWriter) => {
            let instanceId: string | null = null;
            let pending: Promise<WidgetSetupCommandResult> | null = null;
            const add = (bindings: WidgetInputBindingsV1, size?: WidgetSizeV1) => {
                if (pending) return pending;
                instanceId ??= randomUUID();
                const instance: WidgetInstanceV1 = { v: 1, id: instanceId, definition, bindings };
                pending = Promise.resolve().then(() => addInstance(instance, input.scope ? size : undefined))
                    .then(result => {
                        // Approval has custody too. Only a resolved successful invocation
                        // permits an intentional Add another to allocate a different copy.
                        if (!result || result.ok) instanceId = null;
                        return result;
                    }).finally(() => { pending = null; });
                return pending;
            };
            const renderSetupPreview = input.renderSetupPreview;
            return buildWidgetCandidateSetup({
                candidate, context, audience: input.audience ?? 'personal', mode: { kind: 'add', submitLabel: input.labels.submit },
                submit: (draft) => runWidgetSetupCommand(() => add(draft.bindings, draft.size), t('widgetAdd.addFailed')),
                scope: input.scope,
                ...(renderSetupPreview ? { renderPreview: (preview) => renderSetupPreview(candidate, preview) } : {}),
            });
        };
        const setup = buildSetup(input.addInstance);
        return {
            id: `plugin-${candidate.key}`,
            title: candidate.title,
            // Its sections already name where it comes from, so the row's line is its purpose.
            // A purpose that only repeats the name says nothing: the row then shows the name alone.
            ...(candidate.description && candidate.description.trim() !== candidate.title.trim() ? { subtitle: candidate.description } : {}),
            icon: candidate.icon,
            ...(configurable
                ? (copies > 0 ? { count: input.labels.count(copies) } : {})
                : { added: copies > 0 }),
            setup: (addInstance) => addInstance ? buildSetup(addInstance) : setup,
        };
    };
    const surfaceKind = input.scope?.owner.kind;
    const groupWidth = input.groupWidth;
    const candidates = surfaceKind && groupWidth && getWidgetSupportedSizesV1(surfaceKind).length > 0
        ? input.candidates.flatMap(candidate => {
            const choices = resolveWidgetSizeChoicesV1(surfaceKind, candidate.sizeDeclaration);
            const sizes = choices.sizes.filter(size =>
                resolveWidgetGroupWidthFitV1([{ instance: { id: candidate.key }, size }]).availableWidths.includes(groupWidth));
            const defaultSize = choices.defaultSize && sizes.includes(choices.defaultSize) ? choices.defaultSize : sizes[0];
            return defaultSize ? [{ ...candidate, sizeDeclaration: { sizes, defaultSize } }] : [];
        }) : input.candidates;
    const widgets = partitionWidgetCandidatesBySource(candidates);
    const { addGroup, reviewGroup } = input;
    const groupDraft = (saved: WidgetLayoutFragmentSummaryV1, draft: WidgetSetupDraft) => ({ ...saved, group: {
        ...saved.group, context: draft.bindings, ...(draft.width ? { width: draft.width } : {}),
    } });
    const groups = addGroup && reviewGroup ? (input.fragments ?? []).map(fragment => ({ ...buildWidgetGroupFragmentEntry({
        fragment, candidates: input.candidates, scope: input.scope, context, submitLabel: input.labels.submit,
        add: (saved, draft) => runWidgetSetupCommand(() => addGroup(groupDraft(saved, draft), draft), t('widgetAdd.addFailed')),
        review: (saved, draft, signal) => reviewGroup(groupDraft(saved, draft), signal),
        renderGroupPreview: input.renderGroupPreview ?? (() => null),
    }), ...(input.fragmentActions ? { actions: input.fragmentActions(fragment) } : {}) })) : [];
    const yours = [...widgets.yours.map(entry), ...groups];
    const owner = input.scope?.owner;
    const ownScope = (family: BuiltinWidgetFamily) => owner !== undefined && family.ownerKind === owner.kind
        && (owner.kind !== 'corePage' || family.pageId === owner.pageId);
    const monitoring = owner?.kind === 'home' ? HOME_MONITORING_WIDGET_ORDER.flatMap(id =>
        widgets.builtIn.find(candidate => candidate.definition?.kind === 'builtin' && candidate.definition.id === id) ?? []) : [];
    const otherCandidates = widgets.builtIn.filter(candidate => !monitoring.includes(candidate));
    const families = [...BUILTIN_WIDGET_FAMILIES].sort((a, b) => Number(ownScope(b)) - Number(ownScope(a)))
        .map(family => ({ family, candidates: otherCandidates.filter(candidate => builtinWidgetFamilyOf(candidate) === family) }))
        .filter(({ candidates }) => candidates.length > 0)
        .map(({ family, candidates }) => ({ id: `builtins:${family.id}`, title: family.title(),
            hint: t('widgetAdd.builtIn').toLocaleLowerCase(), family: true as const, entries: candidates.map(entry) }));
    const otherBuiltIns = otherCandidates.filter(candidate => builtinWidgetFamilyOf(candidate) === null);
    const builtInSection = { id: 'builtins', title: t('widgetAdd.builtIn'), entries: [...monitoring, ...otherBuiltIns].map(entry) };
    const builtInsForPluginSections = input.scope && isPublicProfileWidgetSurfaceV1(input.scope) ? [] : widgets.builtIn;
    return [
        ...(monitoring.length > 0 ? [builtInSection, ...families] : [...families, builtInSection]),
        ...groupWidgetCandidatesByPlugin(widgets.fromPlugins, builtInsForPluginSections).map((group) => ({
            id: `plugin:${group.id}`, title: group.title, hint: t('widgetAdd.pluginTag'), pluginId: group.id, entries: group.candidates.map(entry),
        })),
        // Definitions the person or their agents made (lab dbind G), only when there are any.
        ...(yours.length > 0 ? [{ id: 'yours', title: t('widgetDefinition.yourWidgets'), hint: t('widgetDefinition.yourWidgetsHint'),
            entries: yours }] : []),
    ];
}

/**
 * One saved-inventory state projection for every Gallery: only an unresolved section waits, and a
 * refused read offers Retry rather than continuing to claim it is loading.
 */
export function useYourWidgetPendingSections(status: AccountInventoryStatus, retry: () => void): readonly (
    Pick<WidgetAddSection, 'id' | 'title'> & Readonly<{ retry?: () => void }>
)[] {
    return React.useMemo(() => status === 'ready' ? []
        : [{ id: 'yours', title: t('widgetDefinition.yourWidgets'), ...(status === 'failed' ? { retry } : {}) }], [retry, status]);
}

/**
 * A Session's plugin widgets come from its Machine. Until that reading is current the gallery holds only
 * built-in widgets, so it says plugins are still loading, or why they cannot be read.
 */
export function useSessionPluginPendingSections(runtime: SessionPluginRuntimeState | null | undefined): readonly (
    Pick<WidgetAddSection, 'id' | 'title'> & Readonly<{ reason?: string }>
)[] {
    const phase = runtime?.phase;
    const reasonCode = runtime?.unavailableReasonCode;
    return React.useMemo(() => phase === undefined || phase === 'current' ? []
        : [{ id: 'plugins', title: t('workflows.plugins.fromPlugins'),
            ...(phase === 'establishing' ? {} : { reason: resolveReasonCopy({ kind: 'pluginRuntime', reasonCode }).message }) }], [phase, reasonCode]);
}

/**
 * The live sections for a personal surface's Add: the app shell's widget candidates and the selected
 * widget's exact-authority preview. Mount it only while the Add is open, so a closed control reads
 * and previews nothing.
 */
export function useAccountWidgetAddSections(input: Readonly<{
    scope: WidgetSurfaceRefV1 | null;
    instances: readonly WidgetInstanceV1[];
    addInstance: WidgetAddWriter;
    labels: AccountWidgetSurfaceLabels;
    audience?: 'personal' | 'shared';
    context?: WidgetSurfaceContext;
    /** A Project area places a saved group in its own column. */
    area?: WidgetProjectAreaV1;
    /** A destination group accepts individual widgets sized for its width. */
    groupWidth?: WidgetGroupWidthV1;
    testID: string;
}>): Readonly<{
    sections: readonly WidgetAddSection[];
    /** Aggregate saved-inventory state retained for callers migrating to pendingSections. */
    loading: boolean;
    /** Local sections are ready independently; only these remote sections are still unresolved. */
    pendingSections: readonly (Pick<WidgetAddSection, 'id' | 'title'> & Readonly<{ retry?: () => void }>)[];
}> {
    const { pluginUiProjection } = useWidgetAreaRuntime();
    const addressed = useAddressedWidgetAreaRuntime();
    const localize = usePluginLocalizedTextResolver({ projection: pluginUiProjection });
    const installed = useHomeWidgetCandidates(localize, input.context?.projectContext?.policyContext, true, addressed?.pluginUiProjection);
    const { scope, instances, addInstance, labels, audience, context, groupWidth, testID } = input;
    const presented = useLayoutPresentationActive();
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const accountScope = React.useMemo(() => serverId && accountId ? { serverId, accountId } : null, [accountId, serverId]);
    const active = useActiveServerAccountScopeLifetime();
    const lifetime = active && accountScope && areServerAccountScopesEqual(active.scope, accountScope) ? active : null;
    const availability = usePluginAccountAvailabilityReader(accountScope, undefined, { enabled: presented && !addressed });
    const installationInventory = presented ? availability?.readInstalledPlugins() : undefined;
    const installations = installationInventory?.kind === 'available' ? installationInventory.plugins : null;
    React.useEffect(() => {
        if (!accountScope || !installations?.length) return;
        const request = new AbortController();
        fireAndForget(prepareCurrentAppShellWidgetDeclarations({ scope: accountScope, signal: request.signal }),
            { tag: 'WidgetAdd.declarations' });
        return () => request.abort();
    }, [accountScope, installations]);
    const { candidates: yours, status: yoursStatus, retry: retryYours } = useYourWidgetCandidatesState(scope ? { serverId: scope.serverId, accountId: scope.accountId } : null, pluginUiProjection);
    const discovered = React.useMemo(() => yours.length > 0 ? [...installed, ...yours] : installed, [installed, yours]);
    const candidates = useWidgetCatalogueOffers(discovered, scope, presented ? lifetime : null);
    const phone = useDeviceType() === 'phone';
    // Saved groups only where groups can be placed (Home, Project, plugin and core-page areas).
    const groupCapable = scope !== null && groupWidth === undefined && supportsWidgetGroupsV1(scope.owner.kind);
    const { fragments, status: fragmentsStatus, retry: retryFragments, actionsFor: fragmentActions } = useYourWidgetLayoutFragments(groupCapable ? { serverId: scope.serverId, accountId: scope.accountId } : null);
    const area = input.area;
    const providedContext = React.useMemo(() => context ? widgetProvidedContext(context) : NO_PROVIDED_CONTEXT, [context]);
    const widgetAreaContext = React.useMemo(() => scope ? { surface: scope, values: providedContext } : undefined, [providedContext, scope]);
    const addGroup = React.useCallback(async (fragment: WidgetLayoutFragmentSummaryV1) => {
        if (!scope) throw new Error('widget_area_unavailable');
        return runAcknowledgedWidgetSetupCommand(() => runAddWidgetLayoutFragmentCommandV1(fragment.group, scope,
            { name: fragment.name, ...(area ? { area } : {}), widgetAreaContext }), t('widgetAdd.addFailed'));
    }, [area, scope, widgetAreaContext]);
    const reviewGroup = React.useCallback(async (fragment: WidgetLayoutFragmentSummaryV1, signal: AbortSignal): Promise<WidgetSetupAdmissionResult> => {
        if (!scope) return null;
        const review = await reviewAddWidgetLayoutFragmentCommandV1(fragment.group, scope,
            { name: fragment.name, ...(area ? { area } : {}), widgetAreaContext, signal });
        if (review.kind === 'ready') return { ok: true };
        if (review.result.ok || WidgetAreaReadFailureDetailsV1Schema.safeParse(review.result.details).success) return null;
        return widgetSetupRefusal(review.result, t('widgetAdd.addFailed'));
    }, [area, scope, widgetAreaContext]);
    const sections = React.useMemo(() => buildAccountWidgetAddSections({
        candidates,
        instances,
        addInstance,
        scope,
        labels,
        audience,
        ...(groupWidth ? { groupWidth } : {}),
        ...(context ? { context } : {}),
        ...(groupCapable && scope ? { fragments, fragmentActions, addGroup, reviewGroup, renderGroupPreview: (fragment: WidgetLayoutFragmentSummaryV1, draft: WidgetSetupDraft, waiting?: string) => (
            <WidgetGroupFragmentPreview fragment={fragment} draft={draft} candidates={candidates} scope={scope} phone={phone} waiting={waiting}
                providedContext={providedContext} projectContext={context?.projectContext} testID={`${testID}.groupPreview.${fragment.artifactId}`} />
        ) } : {}),
        ...(scope ? {
            renderSetupPreview: (candidate: WidgetCandidate, preview: Readonly<{ draft: WidgetSetupDraft }>) => (
                <WidgetSetupPreview
                    scope={scope}
                    providedContext={providedContext}
                    projectContext={context?.projectContext}
                    candidate={candidate}
                    draft={preview.draft}
                    testID={`${testID}.setupPreview.${candidate.key}`}
                />
            ),
        } : {}),
    }), [addGroup, addInstance, audience, candidates, context, fragmentActions, fragments, groupCapable, groupWidth, instances, labels, phone, providedContext, reviewGroup, scope, testID]);
    const statuses = [yoursStatus, ...(groupCapable ? [fragmentsStatus] : [])];
    const loading = statuses.includes('loading');
    const failed = statuses.includes('failed');
    const retry = React.useCallback(() => {
        if (yoursStatus === 'failed') retryYours();
        if (fragmentsStatus === 'failed') retryFragments();
    }, [fragmentsStatus, retryFragments, retryYours, yoursStatus]);
    const pendingSections = useYourWidgetPendingSections(failed ? 'failed' : loading ? 'loading' : 'ready', retry);
    return { sections, loading, pendingSections };
}
