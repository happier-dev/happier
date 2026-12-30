import type { ManagedMachinePresetContentV1, ManagedMachinePresetLaunchNameOverrideV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { z } from 'zod/mini';
import type { MachineProvisionerOptionsResultV1, MachineProvisionersListResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ValidatedLaunchSnapshotV1Schema, createManagedCredentialSelectionV1, readManagedCredentialSelectionValueV1, type ManagedControllerV1, type ValidatedLaunchSnapshotV1, type ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { buildManagedConfigurationFactsV1, managedOptionProjectionCoversLaunchV1, type ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import type { ManagedAcquireInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { ManagedAcquireInputV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createPluginJsonSchemaZodValueAdapter } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import type { PluginJsonSchemaV2 } from '@happier-dev/protocol/plugins/contributions/public-types';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { isRecord } from '@happier-dev/protocol/common/records';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, qualifiedPurposeKey } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { isConnectedAccountSignedOut, parseDisplayableCredentialHealthStatus } from '@/sync/domains/connectedServices/parseDisplayableCredentialHealthStatus';
import type { MachineRetentionDefaultsV1, MachineRetentionOverrideV1 } from '@happier-dev/protocol/account/settings/machineRetentionDefaultsV1';
import type { MachineProvisionerCheckResultV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { isMachineProvisionerCredentialPurposeRequiredV1, readMachineProvisionerPrerequisitesV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { InputHints } from '@happier-dev/protocol/inputs/inputFields';
import { resolveEffectiveInputFields, seedInputByFieldHints, writeInputPath } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import { MACHINE_PROVISIONER_DIMENSIONS_V1, type MachineProvisionerDimensionV1, projectMachineProvisionerSelectionV1, readMachineProvisionerSelectionForLaunchV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { resolveDeclaredInputLeaves } from '@happier-dev/protocol/plugins/actions/inputSchemaTraversal';
import { readInputPath } from '@happier-dev/protocol/inputs/inputPredicates';
import { removeActionInputPath } from '@/components/plugins/actions/actionInputForm';
import { managedSizeMemoryRecommendation } from './managedSizeMemoryRecommendation';
import { describeManagedProvisionerReadiness } from './managedProvisionerReadiness';

type CatalogProvisioner = MachineProvisionersListResultV1['provisioners'][number];
/** Saved descriptors author choices without claiming an installed executable occurrence. */
export type ManagedConfiguratorProvisioner = Pick<CatalogProvisioner, 'contribution' | 'descriptor'>
    & Partial<Omit<CatalogProvisioner, 'contribution' | 'descriptor'>>;

export type ManagedConfiguratorDraft = Readonly<{
    provisioner: ManagedConfiguratorProvisioner;
    controller?: ManagedControllerV1; name: string;
    /** A pool stays unbound until acquire; the editor never selects one of its Machines. */
    controllerPoolId?: string;
    enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
    /** Derived defaults follow guest selection; an explicit caller identity remains intentional. */
    enrollmentIdentityDefaulted?: true;
    credentials?: ValidatedLaunchSnapshotV1['credentials'];
    /** Future setup belongs to the preset revision, never native provisioner choices. */
    setup?: MachineSetupV1;
    /** Authored opt-in only; operational preparation receipts never enter the editor draft. */
    preparation?: NonNullable<ManagedMachinePresetContentV1['preparation']>;
    /** Explicit editable values may be temporarily invalid; only the declared options schema admits a probe. */
    optionsSelectors?: Readonly<Record<string, unknown>>;
    /** A deliberate form edit may advance its native review; ordinary refreshes cannot substitute a launch. */
    optionsSelectorsEdited?: true;
    options: MachineProvisionerOptionsResultV1 | null;
    selected: ManagedConfiguratorSelection | null;
    /** Unsaved, explicit dimension selections; executable projection belongs to Protocol. */
    dimensionSelection?: Partial<Record<ManagedConfiguratorDimension, string>>;
    choicesSchema: ReturnType<typeof createPluginJsonSchemaZodValueAdapter>;
    optionStatus: 'current' | 'loading' | 'unavailable';
    check?: MachineProvisionerCheckResultV1;
    categoryPreferences?: MachineRetentionDefaultsV1;
    override?: MachineRetentionOverrideV1;
    preset?: Readonly<{ id: string; revision: number; name?: string }> & MachineRetentionOverrideV1;
}>;
export type ManagedConfiguratorDimension = MachineProvisionerDimensionV1;
/** A choice assignment owns its nested input fields (for example `image` owns `image.id`). */
export function managedConfiguratorChoiceOwnsField(assignmentPath: string, fieldPath: string): boolean {
    return fieldPath === assignmentPath || fieldPath.startsWith(`${assignmentPath}.`);
}
/** Revalidation withdraws ready mutation facts, while an existing refusal remains the last answer. */
export function beginManagedConfiguratorRead(draft: ManagedConfiguratorDraft,
    status: 'loading' | 'unavailable' = 'loading'): ManagedConfiguratorDraft {
    return draft.optionStatus === 'current' || status === 'unavailable' && draft.optionStatus !== status
        ? { ...draft, optionStatus: status } : draft;
}
/** Native reads publish changed answers, preserving a repeated refusal's model identity. */
export function settleManagedConfiguratorRead(draft: ManagedConfiguratorDraft,
    result: Readonly<{ check?: MachineProvisionerCheckResultV1; options: MachineProvisionerOptionsResultV1 | null }>,
    selectors?: unknown, missingOptionsStatus: 'loading' | 'unavailable' = 'unavailable'): ManagedConfiguratorDraft {
    const check = pluginJsonValuesEqual(draft.check, result.check) ? draft.check : result.check;
    if (result.options) return refreshManagedConfiguratorOptions({ ...draft, check }, result.options, selectors);
    return draft.check === check && draft.optionStatus === missingOptionsStatus
        ? draft : { ...draft, check, optionStatus: missingOptionsStatus };
}
/** Adopt the current catalog before its check/options read, retaining the person's draft. */
export function refreshManagedConfiguratorProvisioner(draft: ManagedConfiguratorDraft,
    provisioner: ManagedConfiguratorDraft['provisioner'], controller?: ManagedControllerV1): ManagedConfiguratorDraft {
    if (!pluginJsonValuesEqual(draft.controller ?? null, controller ?? null)) return draft;
    if (draft.provisioner === provisioner) return draft;
    return { ...draft, provisioner, choicesSchema: createManagedConfiguratorDraft({ provisioner,
        controller: draft.controller, name: draft.name }).choicesSchema, optionStatus: 'loading', check: undefined };
}
const dimensions = MACHINE_PROVISIONER_DIMENSIONS_V1;
type Projection = ReturnType<typeof projectMachineProvisionerSelectionV1>;
type ManagedConfiguratorSelection = Readonly<{
    id: string; title: MachineProvisionerOptionsResultV1['dimensions']['size'][number]['title'];
    launch: Extract<Projection, { kind: 'ready' }>['launch'];
    guestPlatform?: Projection['guestPlatform'];
    enrollmentRole?: Projection['enrollmentRole'];
    prices?: Projection['prices']; nativeFacts?: Projection['nativeFacts'];
    billing?: Projection['billing']; retention?: Projection['retention']; effectReview?: Projection['effectReview'];
}>;
/** One selected-variant capability input for configuration, policy and admission facts. */
export function managedConfiguratorCapabilities(draft: Pick<ManagedConfiguratorDraft, 'provisioner' | 'selected'>
    & Partial<Pick<ManagedConfiguratorDraft, 'options' | 'dimensionSelection'>>, projection?: Projection | null) {
    const current = projection === undefined ? draft.options ? projectMachineProvisionerSelectionV1({ options: draft.options,
        selection: draft.dimensionSelection ?? {}, launchSchema: draft.provisioner.descriptor.launchSchema }) : null : projection;
    return { billing: current?.billing ?? draft.selected?.billing ?? draft.provisioner.descriptor.billing,
        retention: current?.retention ?? draft.selected?.retention ?? draft.provisioner.descriptor.retention };
}
export function managedConfiguratorDimensionSelection(draft: ManagedConfiguratorDraft): Partial<Record<ManagedConfiguratorDimension, string>> {
    const selection = draft.dimensionSelection ?? Object.fromEntries(dimensions.flatMap(dimension => {
        const fact = draft.selected?.nativeFacts?.[dimension];
        return fact && draft.options?.dimensions[dimension].length ? [[dimension, fact.id]] : [];
    }));
    // Networking comes with the machine rather than being a prerequisite pick: until the person chooses another,
    // the provider's first declared variant stands, visibly selected, so size, image and place complete the choice.
    const network = selection.network ?? draft.options?.dimensions.network[0]?.id;
    return network ? { ...selection, network } : selection;
}
export function managedConfiguratorProjection(draft: ManagedConfiguratorDraft, selection = managedConfiguratorDimensionSelection(draft)) {
    return draft.options ? projectMachineProvisionerSelectionV1({ options: draft.options, selection,
        launchSchema: draft.provisioner.descriptor.launchSchema }) : null;
}
export function managedConfiguratorMissingDimension(draft: ManagedConfiguratorDraft,
    projection = managedConfiguratorProjection(draft)): ManagedConfiguratorDimension | undefined {
    if (draft.optionStatus !== 'current' || projection?.kind !== 'incomplete') return undefined;
    const selection = managedConfiguratorDimensionSelection(draft);
    return dimensions.find(dimension => draft.options!.dimensions[dimension].length > 0 && selection[dimension] === undefined);
}
/** The dimension whose choices fill this launch field; none when the person types it. */
export function managedConfiguratorFieldDimension(draft: ManagedConfiguratorDraft, fieldPath: string): ManagedConfiguratorDimension | undefined {
    return dimensions.find(dimension => draft.options?.dimensions[dimension].some(option =>
        option.assignments.some(assignment => managedConfiguratorChoiceOwnsField(assignment.path, fieldPath))));
}
export function managedConfiguratorDimensionChoices(draft: ManagedConfiguratorDraft, dimension: ManagedConfiguratorDimension) {
    const selection = managedConfiguratorDimensionSelection(draft);
    const rows = (draft.options?.dimensions[dimension] ?? []).map(option => {
        // This row supplies its candidate already. Other siblings cannot affect
        // that candidate's projection; retain all cross-dimension constraints.
        const projection = managedConfiguratorProjection({ ...draft, options: draft.options ? { ...draft.options,
            dimensions: { ...draft.options.dimensions, [dimension]: [option] } } : null }, { ...selection, [dimension]: option.id });
        return { choice: { id: option.id, title: option.title, nativeFacts: projection?.nativeFacts,
            prices: projection?.prices.length ? projection.prices : undefined }, available: projection?.kind !== 'unavailable' && projection?.kind !== 'invalid',
            ...(projection?.kind === 'invalid' && projection.code === 'invalid_launch' ? { invalidLaunch: true as const } : {}),
            unavailableReason: projection?.unavailableReason,
            selectable: option.available !== false,
            recommendedMemoryBytes: dimension === 'size' ? managedSizeMemoryRecommendation(projection?.nativeFacts?.size?.memoryBytes,
                managedConfiguratorCapabilities(draft, projection).billing.location) : undefined };
    });
    const retained = draft.selected?.nativeFacts?.[dimension];
    const retainedId = draft.dimensionSelection?.[dimension];
    if (retained && retainedId !== undefined && !rows.some(row => row.choice.id === retainedId)) rows.push({ choice: { id: retainedId,
        title: dimensions.filter(key => draft.dimensionSelection?.[key]).length === 1 ? draft.selected!.title : retained.title,
        nativeFacts: draft.selected?.nativeFacts, prices: draft.selected?.prices }, available: false, selectable: false, unavailableReason: undefined,
        recommendedMemoryBytes: dimension === 'size' ? managedSizeMemoryRecommendation(draft.selected?.nativeFacts?.size?.memoryBytes,
            managedConfiguratorCapabilities(draft).billing.location) : undefined });
    return rows;
}
function selectedProjection(draft: ManagedConfiguratorDraft, projection: Extract<Projection, { kind: 'ready' }>,
    selection = managedConfiguratorDimensionSelection(draft)): ManagedConfiguratorSelection {
    const options = dimensions.flatMap(dimension => draft.options?.dimensions[dimension].filter(option => option.id === selection[dimension]) ?? []);
    return { id: 'selection', title: options.length === 1 ? options[0]!.title : draft.name,
        launch: projection.launch, prices: projection.prices.length ? projection.prices : undefined,
        nativeFacts: projection.nativeFacts, billing: projection.billing, retention: projection.retention, effectReview: projection.effectReview,
        guestPlatform: projection.guestPlatform, enrollmentRole: projection.enrollmentRole };
}
/** Declared enrollment purpose and selected guest facts are the only default authority. */
export function managedConfiguratorEnrollmentDefault(draft: Pick<ManagedConfiguratorDraft, 'provisioner' | 'selected'> & Partial<Pick<ManagedConfiguratorDraft, 'options'>>): Readonly<{
    identity: ManagedMachineEnrollmentIdentityV1;
    unavailableReason?: 'dedicated_identity_requires_linux';
    /** A declared server whose guest isn't known yet: its dedicated identity waits on the selection. */
    awaitingGuestPlatform?: true;
    /** The waiting server has an image list to choose from; without one (no account, still reading) there is nothing to prompt for. */
    guestImageOffered?: true;
}> {
    const role = draft.selected?.enrollmentRole ?? draft.provisioner.descriptor.enrollmentRole;
    if (role === 'sandbox') return { identity: { kind: 'guestProcess', role: 'sandbox' } };
    const guestPlatform = draft.selected?.guestPlatform;
    if (role === 'server' && guestPlatform === 'linux') return { identity: MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 };
    return { identity: { kind: 'existingUser', role: 'personal' },
        ...(role !== 'server' ? {} : guestPlatform !== undefined ? { unavailableReason: 'dedicated_identity_requires_linux' as const }
            : { awaitingGuestPlatform: true as const, ...(draft.options?.dimensions.image.length ? { guestImageOffered: true as const } : {}) }) };
}
function refreshEnrollmentDefault(draft: ManagedConfiguratorDraft): ManagedConfiguratorDraft {
    if (!draft.enrollmentIdentityDefaulted) return draft;
    const identity = managedConfiguratorEnrollmentDefault(draft).identity;
    // Keep the person's administrator choice while the declared identity is unchanged.
    if (draft.enrollmentIdentity?.kind === identity.kind && draft.enrollmentIdentity.role === identity.role) return draft;
    return { ...draft, enrollmentIdentity: identity };
}
/** All executable selector assignments and constraints are applied by the shared Protocol owner. */
export function selectManagedConfiguratorDimension(draft: ManagedConfiguratorDraft, dimension: ManagedConfiguratorDimension, id: string, optionsInputSchema?: PluginJsonSchemaV2): ManagedConfiguratorDraft {
    const option = draft.options?.dimensions[dimension].find(option => option.id === id && option.available !== false);
    if (!option) return draft;
    const selection = { ...managedConfiguratorDimensionSelection(draft), [dimension]: id };
    const projection = managedConfiguratorProjection(draft, selection);
    // A tile can finish a settled partial review, but a pending options read still owns the form edit.
    let next = refreshEnrollmentDefault({ ...draft, dimensionSelection: selection,
        selected: projection?.kind === 'ready' ? selectedProjection(draft, projection, selection) : null,
        optionsSelectorsEdited: projection?.kind === 'ready' && draft.optionStatus === 'current' ? undefined : draft.optionsSelectorsEdited });
    // Tiles author the same options operands as fields. Forward only operands declared by
    // that Action; fixed launch facts remain solely in Protocol's launch projection.
    let selectors = draft.optionsSelectors ?? {};
    for (const assignment of option.assignments) {
        if (optionsInputSchema && resolveDeclaredInputLeaves(optionsInputSchema, assignment.path, 'conditional-field')) {
            selectors = writeInputPath(selectors, assignment.path, assignment.value);
        }
    }
    if (!pluginJsonValuesEqual(selectors, draft.optionsSelectors ?? {})) next = setManagedConfiguratorOptionsSelectors(next, selectors);
    return next;
}
export function createManagedConfiguratorDraft(input: Pick<ManagedConfiguratorDraft, 'provisioner' | 'controller' | 'controllerPoolId' | 'name' | 'enrollmentIdentity' | 'credentials' | 'setup' | 'preparation' | 'optionsSelectors' | 'categoryPreferences' | 'override' | 'preset'>): ManagedConfiguratorDraft {
    return { ...input,
        enrollmentIdentity: input.enrollmentIdentity ?? managedConfiguratorEnrollmentDefault({ provisioner: input.provisioner, selected: null }).identity,
        enrollmentIdentityDefaulted: input.enrollmentIdentity === undefined ? true : undefined,
        options: null, selected: null, optionStatus: 'loading',
        choicesSchema: createPluginJsonSchemaZodValueAdapter(input.provisioner.descriptor.launchSchema) };
}
type LaunchField = Readonly<{ path: string; required: boolean; title: string }>;

/** Authoring validates the current recipe independently of the provider's last options answer. */
export function managedConfiguratorPresetLaunch(draft: ManagedConfiguratorDraft, input: Readonly<Record<string, unknown>>,
    fields: readonly LaunchField[], requiredLaunchPaths: ReadonlySet<string>): Readonly<{ launch: ValidatedLaunchSnapshotV1 | null; missingField?: LaunchField }> {
    const choices = draft.choicesSchema.safeParse(draft.optionsSelectors === undefined ? input : withoutBlankFields(input, fields));
    const missingField = fields.find(field => field.required && isBlankInput(readInputPath(input, field.path))
        && (requiredLaunchPaths.has(field.path) || !choices.success));
    if (missingField) return { launch: null, missingField };
    if (!choices.success || !draft.name.trim()) return { launch: null };
    const launch = ValidatedLaunchSnapshotV1Schema.safeParse({ provider: draft.provisioner.contribution,
        schemaVersion: draft.provisioner.descriptor.schemaVersion, name: draft.name, choices: choices.data,
        ...(draft.credentials?.length ? { credentials: draft.credentials } : {}) });
    return { launch: launch.success ? launch.data : null };
}
/** A cleared choice is absent in the recipe. A declared launch may require it or admit a different branch. */
function withoutBlankFields(input: Readonly<Record<string, unknown>>,
    fields: readonly Pick<LaunchField, 'path'>[]): Readonly<Record<string, unknown>> {
    let next = input;
    for (const field of fields) {
        if (isBlankInput(readInputPath(next, field.path))) next = removeActionInputPath(next, field.path);
    }
    return next;
}
/** Saved launches use the existing persistence projection; current edits remain strictly admitted. */
export function managedConfiguratorOptionsSelectors(draft: ManagedConfiguratorDraft, inputSchema: PluginJsonSchemaV2, hints?: InputHints,
    authorsLaunch = false) {
    const declared = createPluginJsonSchemaZodValueAdapter(inputSchema);
    // A preset's form holds the whole launch; the provider is asked only with the operands its options query declares.
    const schema = authorsLaunch ? createStoredReadSchema(declared) : declared;
    // A fresh launch starts from the provider's declared field defaults; a saved one reads only what it stored.
    const seeded = (value: Readonly<Record<string, unknown>>) => hints ? seedInputByFieldHints({ inputHints: hints }, value) : value;
    const authored = draft.optionsSelectors === undefined ? undefined : seeded(draft.optionsSelectors);
    const parsed = authored !== undefined ? schema.safeParse(withoutBlankFields(authored,
        resolveEffectiveInputFields({ inputHints: hints }, authored, { includeHidden: true }).filter(field => !field.required)))
        : draft.preset && draft.selected ? createStoredReadSchema(schema).safeParse(draft.selected.launch)
            : schema.safeParse(seeded({}));
    return parsed.success ? PluginJsonValueV2Schema.parse(parsed.data) : null;
}
/**
 * What a saved preset's form is filled from and saved back with: every choice it stored that the provider's launch
 * declares. The options query names only some of them, so it never decides what a preset keeps. A review result stored
 * beside the choices is not declared and is left out.
 */
export function managedConfiguratorStoredChoices(draft: ManagedConfiguratorDraft): Readonly<Record<string, unknown>> | undefined {
    const stored = draft.preset ? draft.selected?.launch : undefined;
    if (!stored) return undefined;
    const declared = createStoredReadSchema(draft.choicesSchema).safeParse(stored);
    const choices = declared.success ? declared.data : stored;
    return isRecord(choices) ? { ...choices } : undefined;
}
/**
 * The first form field whose own value the declared options schema refuses (a size the provider doesn't offer), when
 * the person's form as a whole does not parse. Each value is checked alone: the options schema leaves every field
 * optional, so a lone operand fails only on its own account.
 */
export function managedConfiguratorRefusedSelectorPath(inputSchema: PluginJsonSchemaV2,
    input: Readonly<Record<string, unknown>>, paths: readonly string[]): string | undefined {
    const schema = createPluginJsonSchemaZodValueAdapter(inputSchema);
    return paths.find(path => {
        const value = readInputPath(input, path);
        return !isBlankInput(value) && !schema.safeParse(writeInputPath({}, path, value)).success;
    });
}
/** A field is blank when its value is absent or empty text: nothing was entered, so there is nothing to refuse or to send. */
export function isBlankInput(value: unknown): boolean {
    return value === undefined || value === null || value === '';
}
export function setManagedConfiguratorOptionsSelectors(draft: ManagedConfiguratorDraft,
    selectors: Readonly<Record<string, unknown>>): ManagedConfiguratorDraft {
    return { ...draft, optionsSelectors: selectors, optionsSelectorsEdited: true, optionStatus: 'loading' };
}
/** Retain only the exact personal or Team choice offered by this occurrence. */
export function managedConfiguratorCredentialSelections(draft: Pick<ManagedConfiguratorDraft, 'credentials'> & Partial<Pick<ManagedConfiguratorDraft, 'selected' | 'optionsSelectors'>>,
    provisioner: ManagedConfiguratorDraft['provisioner']): NonNullable<ManagedConfiguratorDraft['credentials']> {
    return (provisioner.credentialPurposes ?? []).flatMap(({ purpose, options }) => {
        const selected = draft.credentials?.find(credential => qualifiedPurposeKey(credential.purpose) === qualifiedPurposeKey(purpose)
            && options.some(option => pluginJsonValuesEqual(option.value, readManagedCredentialSelectionValueV1(credential))));
        return selected ? [selected] : [];
    });
}
type ManagedCredentialPurposeEntry = NonNullable<ManagedConfiguratorDraft['provisioner']['credentialPurposes']>[number];

/**
 * The one account a purpose can use without asking: its only option, a valid selection, and not signed out.
 * Step one's availability check and step two's preselection both read this; with several accounts, or a signed-out one,
 * the person chooses. `accounts` carries each account's status (the Account's connected-account profile read).
 */
export function managedConfiguratorSoleUsableCredential(entry: ManagedCredentialPurposeEntry,
    accounts: ReadonlyArray<Readonly<{ ref: QualifiedConnectedAccountRef; status?: unknown }>>) {
    if (entry.options.length !== 1) return undefined;
    const value = entry.options[0]!.value;
    const ref = 'accountId' in value ? value as QualifiedConnectedAccountRef : null;
    const account = ref ? accounts.find(candidate => sameQualifiedConnectedAccountRef(candidate.ref, ref)) : undefined;
    const status = parseDisplayableCredentialHealthStatus(account?.status);
    const parsed = ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.safeParse(value);
    if (!parsed.success || status !== null && isConnectedAccountSignedOut(status)) return undefined;
    return createManagedCredentialSelectionV1(entry.purpose, parsed.data);
}

/** Every required purpose's sole usable account, or undefined while any required purpose needs the person's choice. */
export function managedConfiguratorSoleUsableCredentials(provisioner: Pick<CatalogProvisioner, 'descriptor' | 'credentialPurposes'>,
    accounts: Parameters<typeof managedConfiguratorSoleUsableCredential>[1]) {
    const required = (provisioner.credentialPurposes ?? []).filter(({ purpose }) =>
        isMachineProvisionerCredentialPurposeRequiredV1(provisioner.descriptor, purpose.purpose, undefined));
    const picks = required.map(entry => managedConfiguratorSoleUsableCredential(entry, accounts));
    return required.length > 0 && picks.every(pick => pick !== undefined) ? picks.filter(pick => pick !== undefined) : undefined;
}

/** Credential edits preserve the launch while retiring the previous native review. */
export function setManagedConfiguratorCredentials(draft: ManagedConfiguratorDraft,
    credentials: ManagedConfiguratorDraft['credentials']): ManagedConfiguratorDraft {
    if (pluginJsonValuesEqual(draft.credentials ?? [], credentials ?? [])) return draft;
    return { ...draft, credentials: credentials?.length ? credentials : undefined, optionStatus: 'loading', check: undefined };
}
/**
 * `selectors` are the form values the read was asked with. A free-form host (Cua) answers with one size that
 * assigns exactly what the form sent: the form already made that choice, so the row is selected, never re-asked.
 */
export function refreshManagedConfiguratorOptions(draft: ManagedConfiguratorDraft, options: MachineProvisionerOptionsResultV1,
    selectors?: unknown): ManagedConfiguratorDraft {
    let selection = {
        ...(!draft.selected && options.base ? readMachineProvisionerSelectionForLaunchV1(options, options.base.launch) : {}),
        ...managedConfiguratorDimensionSelection(draft),
    };
    // A fully qualified form already supplied this sole native fact. Keep its
    // visible row selected rather than asking the person to repeat that input.
    // Forms retain inactive variant fields. Only the operands an assignment supplies decide whether it echoes
    // the form; Protocol still applies the whole assignment when projecting the executable launch.
    const supplies = (input: unknown, value: unknown): boolean => {
        if (value === null || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length === 0) {
            return pluginJsonValuesEqual(input, value);
        }
        if (input === null || typeof input !== 'object' || Array.isArray(input)) return false;
        return Object.entries(value).every(([key, operand]) => supplies((input as Readonly<Record<string, unknown>>)[key], operand));
    };
    const supplied = (assignment: Readonly<{ path: string; value: unknown }>) =>
        supplies(readInputPath(options.base?.launch, assignment.path), assignment.value)
        || selectors !== undefined && supplies(readInputPath(selectors, assignment.path), assignment.value);
    for (const dimension of dimensions) {
        const entries = options.dimensions[dimension];
        const only = entries.length === 1 ? entries[0] : undefined;
        const editedMissing = draft.optionsSelectorsEdited === true && !entries.some(entry => entry.id === selection[dimension]);
        // An echoed operand is already chosen even while another required input prevents a launch base.
        // Empty assignments alone prove no authored choice until that base exists.
        if ((selection[dimension] === undefined || editedMissing) && only && (options.base || only.assignments.length > 0)
            && only.assignments.every(supplied)) {
            selection[dimension] = only.id;
        }
    }
    if (draft.selected) selection = { ...readMachineProvisionerSelectionForLaunchV1(options, draft.selected.launch), ...selection };
    const next = { ...draft, options, dimensionSelection: selection, optionStatus: 'current' as const };
    selection = managedConfiguratorDimensionSelection(next);
    const projection = managedConfiguratorProjection(next, selection);
    const savedLaunch = projection && draft.selected && managedOptionProjectionCoversLaunchV1(projection, draft.selected.launch)
        ? { launch: draft.selected.launch as typeof draft.selected.launch } : null;
    const selected = projection?.kind === 'ready' && (!draft.selected || savedLaunch || draft.optionsSelectorsEdited === true)
        ? { ...selectedProjection(next, projection), ...savedLaunch } : draft.selected;
    return refreshEnrollmentDefault({ ...next, dimensionSelection: selection, selected,
        optionsSelectorsEdited: projection?.kind === 'ready' ? undefined : draft.optionsSelectorsEdited });
}
/** The selected launch's native answer; a descriptor alone never establishes readiness. */
export function managedConfiguratorReadiness(draft: ManagedConfiguratorDraft | null, failure?: string | null,
    facts = draft ? managedConfiguratorFacts(draft) : null) {
    return describeManagedProvisionerReadiness({ check: draft?.check, failure,
        prerequisites: facts?.prerequisites ?? readMachineProvisionerPrerequisitesV1(draft?.check, draft?.options),
        optionStatus: facts?.optionStatus ?? (draft?.optionStatus === 'unavailable' ? 'unavailable' : 'loading') });
}
export function managedConfiguratorFacts(draft: ManagedConfiguratorDraft, projection?: ReturnType<typeof managedConfiguratorProjection>): ManagedConfigurationFactsV1 | null {
    const selected = draft.selected;
    if (!selected || selected.launch === undefined || !draft.name.trim()) return null;
    const current = projection === undefined ? managedConfiguratorProjection(draft) : projection;
    const capabilities = managedConfiguratorCapabilities(draft, current);
    const credentials = draft.credentials?.filter(credential => isMachineProvisionerCredentialPurposeRequiredV1(
        draft.provisioner.descriptor, credential.purpose.purpose, selected.launch));
    try { return buildManagedConfigurationFactsV1({ choicesSchema: draft.choicesSchema,
        launch: { provider: draft.provisioner.contribution, schemaVersion: draft.provisioner.descriptor.schemaVersion,
            name: draft.name, choices: selected.launch, ...(credentials?.length ? { credentials } : {}) }, controller: draft.controller,
        optionStatus: draft.optionStatus,
        provisioner: draft.provisioner.descriptor,
        ...(current ? { optionProjection: current } : {}),
        billing: capabilities.billing, retentionCapabilities: capabilities.retention,
        prerequisites: readMachineProvisionerPrerequisitesV1(draft.check, draft.options), localResources: draft.check?.localResources,
        prices: selected.prices,
        nativeFacts: selected.nativeFacts, machineOverride: draft.override, preset: draft.preset, setup: draft.setup,
        categoryPreferences: draft.categoryPreferences }); }
    catch (error) {
        if (error instanceof z.core.$ZodError) return null;
        throw error;
    }
}
/** Own-preset launch edits use direct acquire; name and identity stay in the sealed preset delta. */
export function resolveManagedConfiguratorAcquireDraft(draft: ManagedConfiguratorDraft, savedLaunch: ValidatedLaunchSnapshotV1,
    currentLaunch: ValidatedLaunchSnapshotV1): ManagedConfiguratorDraft {
    const unchanged = pluginJsonValuesEqual(currentLaunch.provider, savedLaunch.provider)
        && currentLaunch.schemaVersion === savedLaunch.schemaVersion
        && pluginJsonValuesEqual(currentLaunch.choices, savedLaunch.choices)
        && pluginJsonValuesEqual(currentLaunch.credentials ?? [], savedLaunch.credentials ?? []);
    if (!draft.preset || unchanged) return draft;
    return { ...draft, preset: undefined, override: {
        ...(draft.preset.retention ? { retention: draft.preset.retention } : {}),
        ...(draft.preset.wakeOnAcceptedMessage !== undefined ? { wakeOnAcceptedMessage: draft.preset.wakeOnAcceptedMessage } : {}),
        ...draft.override,
    } };
}
/** Project the launch choice for review without requiring a submitted enrollment identity. */
export function managedConfiguratorOneOffSelection(facts: ManagedConfigurationFactsV1, homeId: string) {
    return { kind: 'one-off' as const, homeId, launch: facts.launch, controller: facts.controller,
        retention: facts.retention, wakeOnAcceptedMessage: facts.wakeOnAcceptedMessage };
}
export function managedConfiguratorAcquireInput(draft: ManagedConfiguratorDraft, homeId: string,
    presetContentOverride?: ManagedMachinePresetLaunchNameOverrideV1): ManagedAcquireInputV1 | null {
    const facts = managedConfiguratorFacts(draft);
    if (!facts || (facts.optionStatus !== 'current' || draft.check?.available === false) || !draft.enrollmentIdentity) return null;
    if (draft.preset) return presetContentOverride ? ManagedAcquireInputV1Schema.parse({
        selection: { kind: 'preset', homeId, id: draft.preset.id, revision: draft.preset.revision },
        controller: facts.controller, retention: facts.retention, wakeOnAcceptedMessage: facts.wakeOnAcceptedMessage, presetContentOverride }) : null;
    const { setup: _environment, ...oneOffFacts } = facts;
    return ManagedAcquireInputV1Schema.parse({ enrollmentIdentity: draft.enrollmentIdentity,
        selection: managedConfiguratorOneOffSelection(facts, homeId), reviewedFacts: oneOffFacts });
}
