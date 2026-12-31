import { resolveInstalledPluginText } from '@/sync/domains/plugins/ui/installedPluginText';
import { findActionSpec, isWorkflowStepActionSpecV1, listActionSpecs, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import type { ActionDiscoveryDefinitionSummaryV1 } from '@happier-dev/protocol/actions/actionDefinitionV1';
import { ACTION_IDS, WORKFLOW_STEP_PROMOTED_ACTION_IDS_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { ActionJsonSchemaProjectionError, zodSchemaToJsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { resolveWorkflowActionInputV1, serializeActionSpec } from '@happier-dev/protocol/actions/actionCatalog';
import { deriveActionInputHints } from '@happier-dev/protocol/actions/schemaInputHints';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { parseQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { readPluginActionApprovalScopeSubjectKindV1 } from '@happier-dev/protocol/plugins/actions/approvalScope';
import type { PluginProjectionV2 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { resolvePluginProjectedActionPresentation, type ResolvedPluginProjectedActionPresentation } from '@/sync/domains/plugins/ui/actionPresentation';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { PluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { resolveActionDescription } from '@/text/actionTitles';
import { resolveHostActionIcon, resolveWorkflowActionTitle } from '@/sync/domains/workflows/workflowActionPresentation';
import { t } from '@/text';
import { localizeBuiltinInputHints } from '@/text/builtinInputPrompts';
import type { IconName } from '@/components/ui/icons/Icon';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import type { AutomationSubjectKind } from '@happier-dev/plugin-sdk/automations';
import type { PluginAutomationSubjectKindDeclarationV1 } from '@happier-dev/protocol/automations/automationPluginSubjectV1';

export type WorkflowActionSpec = Readonly<Pick<ActionSpec, 'title' | 'description' | 'inputHints'> & {
    id: string;
    initialInput?: Readonly<Record<string, JsonValue>>;
    /** Host textarea fields whose Workflow input schema describes a string. */
    stringTextareaFields?: ReadonlySet<string>;
    /** Fields whose schema is a checkout's address: chosen from the Account's checkouts, never typed. */
    checkoutFields?: ReadonlySet<string>;
    icon?: IconName;
    sourceLabel?: string;
    /** One malformed declaration stays visible without taking down the editor. */
    projectionError?: ActionJsonSchemaProjectionError['code'];
    /** Admitted plugin identity for the host-then-plugins picker grouping. */
    plugin?: Readonly<{ id: string; title: string; icon?: string }>;
    /** Before/after selection consumes the invocation declaration's own subject metadata. */
    subjectKind?: ReturnType<typeof readPluginActionApprovalScopeSubjectKindV1>;
    /** Public discovery facts; potential operands do not grant management permission. */
    automation?: ActionDiscoveryDefinitionSummaryV1['automation'];
    approvalScope?: ActionDiscoveryDefinitionSummaryV1['approvalScope'];
    /** The one resource kind a before/after trigger on this Action is about, as its declaration states it. */
    operand?: WorkflowActionOperand;
}>;

/**
 * An Action's declared operand: the native declaration's primary subject, or a plugin Action's own subject kind with
 * its localized name and the declaration its picker reads. Context kinds (Session, approval profile) are never it.
 */
export type WorkflowActionOperand = Readonly<{
    kind: AutomationSubjectKind;
    label?: string;
    declaration?: PluginAutomationSubjectKindDeclarationV1;
}>;

/** A subject belongs to an operand when it is that kind (and, for a plugin kind, that plugin's kind). */
export function isActionOperandSubject(
  operand: WorkflowActionOperand | undefined,
  subject: AutomationSubjectV1,
): boolean {
  if (operand === undefined || operand.kind.kind !== subject.kind) return false;
  return (
    operand.kind.kind !== 'plugin' ||
    subject.kind !== 'plugin' ||
    (operand.kind.pluginId === subject.pluginId &&
      operand.kind.subjectKindId === subject.subjectKindId)
  );
}

function readPrimaryOperand(automation: ActionDiscoveryDefinitionSummaryV1['automation'] | undefined): WorkflowActionOperand | undefined {
    const kind = automation?.primarySubject?.kind;
    return kind === undefined || kind === 'plugin' ? undefined : { kind: { kind } as AutomationSubjectKind };
}

const CHECKOUT_ADDRESS: WorkspaceAddressV1 = { serverId: 'home', workspaceId: 'checkout', machineId: 'computer', rootPath: '/folder' };

/** The input fields that take a checkout's address and nothing looser, as the Action's own schema decides. */
function readCheckoutFields({ inputSchema, inputHints }: Pick<ActionSpec, 'inputSchema' | 'inputHints'>): ReadonlySet<string> {
    const shape = 'shape' in inputSchema ? inputSchema.shape as Readonly<Record<string, Pick<ActionSpec['inputSchema'], 'safeParse'>>> : {};
    return new Set(inputHints?.fields.flatMap(({ path, widget }) => {
        const schema = widget === 'json' ? shape[path] : undefined;
        return schema?.safeParse(CHECKOUT_ADDRESS).success
            && Object.keys(CHECKOUT_ADDRESS).every(part => !schema.safeParse({ ...CHECKOUT_ADDRESS, [part]: undefined }).success) ? [path] : [];
    }));
}

const formHydrators = new WeakMap<WorkflowActionSpec, () => WorkflowActionSpec>();
let knownHostActionIds: ReadonlySet<string> | null = null;

function getKnownHostActionIds(): ReadonlySet<string> {
    return (knownHostActionIds ??= new Set<string>(ACTION_IDS));
}

function isKnownHostActionId(actionId: string): actionId is ActionId {
    return getKnownHostActionIds().has(actionId);
}

function attachFormHydrator(spec: WorkflowActionSpec, hydrate: () => WorkflowActionSpec): WorkflowActionSpec {
    let hydrated: WorkflowActionSpec | null = null;
    formHydrators.set(spec, () => (hydrated ??= hydrate()));
    return spec;
}

export type WorkflowActionCatalogProjectionOptions = Readonly<{
    /** Picker listings omit form hints until one Action is opened via `findWorkflowActionSpec`. */
    includeForms?: boolean;
}>;

/** A saved host Action can read its own form without constructing the picker catalogue. */
export function findWorkflowActionSpec(actionId: string, catalog?: readonly WorkflowActionSpec[],
    options?: Readonly<{ authored: true; purpose?: WorkflowActionCatalogPurpose }>): WorkflowActionSpec | null {
    const discovered = catalog?.find((spec) => spec.id === actionId);
    if (discovered) return formHydrators.get(discovered)?.() ?? discovered;
    if (catalog && !options?.authored) return null;
    const declaration = findActionSpec(actionId);
    return declaration ? projectWorkflowHostActionSpecs([declaration], undefined, options?.purpose)[0] ?? null : null;
}

/**
 * Presentation over the Protocol host catalog plus the selected daemon's admitted
 * Actions. Run summaries are reads; composition remains the Workflow leaf.
 */
function projectWorkflowAction(read: () => WorkflowActionSpec, unavailable: () => WorkflowActionSpec): WorkflowActionSpec {
    try { return read(); }
    catch (error) {
        if (!(error instanceof ActionJsonSchemaProjectionError)) throw error;
        return { ...unavailable(), projectionError: error.code };
    }
}

export function projectWorkflowHostActionSpecs(specs: readonly ActionSpec[], selected?: ReadonlySet<string>,
    purpose: WorkflowActionCatalogPurpose = 'workflowStep',
    discovery?: ReadonlyMap<string, ActionDiscoveryDefinitionSummaryV1>,
    options?: WorkflowActionCatalogProjectionOptions): WorkflowActionSpec[] {
    const includeForms = options?.includeForms !== false;
    // A malformed schema can throw from `inputHints`, so only the guarded read may consult it.
    const described = (description: string | null) => description === null ? {} : { description };
    const result: WorkflowActionSpec[] = [];
    for (const spec of specs) {
        let automation: ActionDiscoveryDefinitionSummaryV1['automation'] | undefined;
        if (selected) {
            if (!selected.has(spec.id)) continue;
            automation = discovery ? discovery.get(spec.id)?.automation
                : purpose === 'workflowStep' ? undefined
                    : serializeActionSpec(spec, { includeOutputSchema: false, includeInputHints: false }).automation;
        } else if (purpose === 'workflowStep') {
            if (!isWorkflowStepActionSpecV1(spec)) continue;
            automation = discovery?.get(spec.id)?.automation;
        } else {
            // Without discovery, the host catalog's own metadata projection decides before/after eligibility.
            const serialized = serializeActionSpec(spec, { includeOutputSchema: false, includeInputHints: false });
            if (!offersActionForPurpose(serialized, purpose)) continue;
            automation = discovery ? discovery.get(spec.id)?.automation : serialized.automation;
        }
        const operand = readPrimaryOperand(automation);
        const presentation = { id: spec.id, title: resolveWorkflowActionTitle(spec.id, spec),
            ...(automation === undefined ? {} : { automation }),
            ...(operand === undefined ? {} : { operand }),
            ...resolveHostActionPickerPresentation(spec.id) };
        const fallback = () => ({ ...presentation, ...described(resolveActionDescription({ id: spec.id })) });
        const hydrate = () => projectWorkflowAction(() => {
            const { inputSchema, inputHints: hints, initialInput } = purpose === 'workflowStep' ? resolveWorkflowActionInputV1(spec)
                : { inputSchema: spec.inputSchema, inputHints: spec.inputHints, initialInput: undefined };
            // Native hints can also use a textarea for JSON; project the schema without widget overrides.
            const stringTextareaFields = purpose === 'workflowStep' && hints?.fields.some(field => field.widget === 'textarea')
                ? new Set(deriveActionInputHints(zodSchemaToJsonSchemaObject(inputSchema, { target: 'draft-7', reused: 'ref', unrepresentable: 'any' }), undefined, false)
                    ?.fields.filter(field => field.widget === 'text' || field.widget === 'url' || field.widget === 'select').map(field => field.path))
                : undefined;
            const checkoutFields = readCheckoutFields({ inputSchema, inputHints: hints });
            return { ...presentation, ...described(resolveActionDescription(spec)),
                ...(checkoutFields.size === 0 ? {} : { checkoutFields }),
                ...(hints === undefined ? {} : { inputHints: localizeBuiltinInputHints(hints) }),
                ...(stringTextareaFields === undefined ? {} : { stringTextareaFields }),
                ...(initialInput === undefined ? {} : { initialInput }) };
        }, fallback);
        result.push(includeForms ? hydrate() : attachFormHydrator(fallback(), hydrate));
    }
    return result;
}

/** What an Action is offered for: a workflow step, or a trigger before or after it (the discovery owner's `automation` choices). */
export type WorkflowActionCatalogPurpose = 'workflowStep' | 'before' | 'after' | 'automation';

function offersActionForPurpose(spec: ActionDiscoveryDefinitionSummaryV1, purpose: WorkflowActionCatalogPurpose): boolean {
    return purpose === 'automation' ? spec.automation?.before === true || spec.automation?.after === true
        : spec.automation?.[purpose] === true;
}

export function listWorkflowStepActionSpecs(projection?: PluginProjectionV2 | null, presentation?: PluginUiProjectionModel | null,
    localize?: PluginLocalizedTextResolver, discovery?: readonly ActionDiscoveryDefinitionSummaryV1[],
    purpose: WorkflowActionCatalogPurpose = 'workflowStep',
    options?: WorkflowActionCatalogProjectionOptions): readonly WorkflowActionSpec[] {
    const includeForms = options?.includeForms !== false;
    const selected = discovery === undefined ? undefined : new Set(discovery
        .filter(spec => offersActionForPurpose(spec, purpose)).map(spec => spec.id));
    const discovered = discovery === undefined ? undefined : new Map(discovery.map(spec => [spec.id, spec]));
    let host: WorkflowActionSpec[];
    if (discovery !== undefined && !includeForms) {
        host = [];
        for (const summary of discovered!.values()) {
            const actionId = summary.id;
            if (!selected?.has(actionId) || !isKnownHostActionId(actionId)) continue;
            const automation = summary.automation;
            const operand = readPrimaryOperand(automation);
            const description = resolveActionDescription({ id: actionId });
            const base: WorkflowActionSpec = {
                id: actionId,
                title: resolveWorkflowActionTitle(actionId, summary),
                ...(automation === undefined ? {} : { automation }),
                ...(operand === undefined ? {} : { operand }),
                ...resolveHostActionPickerPresentation(actionId),
                ...(description === null ? {} : { description }),
            };
            host.push(attachFormHydrator(base, () => {
                const declaration = findActionSpec(actionId);
                return declaration
                    ? projectWorkflowHostActionSpecs([declaration], new Set([actionId]), purpose, new Map([[actionId, summary]]))[0] ?? base
                    : base;
            }));
        }
    } else {
        host = selected?.size === 0 ? [] : projectWorkflowHostActionSpecs(listActionSpecs(), selected, purpose, discovered, options);
    }
    const subjectKinds = purpose === 'workflowStep' ? [] : Object.values(presentation?.subjectKindsById ?? {});
    const contributed = Object.entries(projection?.actionsById ?? {}).flatMap(([key, action]): WorkflowActionSpec[] => {
        const identity = parseQualifiedPluginContributionKey(key);
        if (!identity || identity.pluginId !== action.pluginId) return [];
        const actionId = formatQualifiedPluginActionId(identity);
        // Offered choices consume discovery; omitted discovery is the existing
        // authored-ID lookup used outside a mounted picker.
        // Before/after eligibility of a contributed Action is known only from discovery.
        if (selected ? !selected.has(actionId) : purpose !== 'workflowStep' || action.available === false
            || action.execution.target !== 'daemon' || !action.surfaces.includes('agent')) return [];
        const declaration = discovered?.get(actionId);
        const automation = declaration?.automation;
        const subjectKind = purpose === 'workflowStep' ? undefined : readPluginActionApprovalScopeSubjectKindV1({
            declaration: action.approvalScope, pluginId: action.pluginId, subjectKinds });
        const pluginKind = subjectKind?.ok === true && subjectKind.subjectKind?.kind === 'plugin' ? subjectKind.subjectKind : null;
        const operand: WorkflowActionOperand | undefined = pluginKind === null ? readPrimaryOperand(automation) : {
            kind: { kind: 'plugin', pluginId: pluginKind.pluginId, subjectKindId: pluginKind.subjectKindId },
            ...(localize === undefined ? {} : { label: localize(pluginKind.pluginId, pluginKind.definition.label) }),
            declaration: { pluginId: pluginKind.pluginId, definition: pluginKind.definition } };
        const present = (resolved: ResolvedPluginProjectedActionPresentation): WorkflowActionSpec => ({ id: actionId, title: resolved.title,
            ...(automation === undefined ? {} : { automation }),
            ...(declaration?.approvalScope === undefined ? {} : { approvalScope: declaration.approvalScope }),
            ...(subjectKind === undefined ? {} : { subjectKind }),
            ...(operand === undefined ? {} : { operand }),
            plugin: { id: action.pluginId, title: resolveInstalledPluginText(action.pluginId, 'displayName', projection?.installedPackagesById?.[action.pluginId]?.displayName) ?? t('workflows.plugins.fromPlugins'),
                ...(action.icon === undefined ? {} : { icon: action.icon }) },
            ...(resolved.description === null ? {} : { description: resolved.description }),
            ...(resolved.inputHints === null ? {} : { inputHints: resolved.inputHints }) });
        const fallback = () => present(resolvePluginProjectedActionPresentation({ pluginId: action.pluginId,
            presentation: { title: action.title, description: action.description }, projection: presentation, localize }));
        const hydrate = () => projectWorkflowAction(
            () => present(resolvePluginProjectedActionPresentation({ pluginId: action.pluginId, presentation: action, projection: presentation, localize })),
            fallback,
        );
        return [includeForms ? hydrate() : attachFormHydrator(fallback(), hydrate)];
    });
    const compareTitle = (a: WorkflowActionSpec, b: WorkflowActionSpec) => a.title.localeCompare(b.title);
    host.sort((a, b) => {
        const priority = (id: string) => { const index = WORKFLOW_STEP_PROMOTED_ACTION_IDS_V1.indexOf(id);
            return index < 0 ? WORKFLOW_STEP_PROMOTED_ACTION_IDS_V1.length : index; };
        return priority(a.id) - priority(b.id) || compareTitle(a, b);
    });
    contributed.sort((a, b) => (a.plugin?.title ?? '').localeCompare(b.plugin?.title ?? '') || compareTitle(a, b));
    return [...host, ...contributed];
}

function resolveHostActionPickerPresentation(id: string): Pick<WorkflowActionSpec, 'icon' | 'sourceLabel'> {
    const icon = resolveHostActionIcon(id);
    if (id === 'notifications.notify_me') return { icon, sourceLabel: t('workflows.page.blocks.actionSourcePhone') };
    if (id.startsWith('review.')) return { icon, sourceLabel: t('workflows.page.blocks.actionSourceReview') };
    return { icon };
}
