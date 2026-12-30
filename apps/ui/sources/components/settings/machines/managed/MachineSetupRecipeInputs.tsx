import * as React from 'react';
import { isMachineSetupRecipeItemV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { MACHINE_REACHABILITY_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';
import { MachineReachabilityInspectResultV1Schema } from '@happier-dev/protocol/machines/reachability/actionsV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { omitBlankSoftwareInputs, SoftwareInputFields } from '@/components/store/StoreSoftwareInputs';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { Modal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { usePluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { t } from '@/text';
import { buildNetworkInspectInput } from '@/components/machines/security/network/networkSurface';
import type { createDefaultActionExecutor } from '@/sync/ops/actions/defaultActionExecutor';
import { MachineSetupReviewFooter } from './MachineSetupPlanReview';
import { readHappierActionInputPath } from '@happier-dev/plugin-ui/presentation';
import { readMachineSetupRecipeInputState, seedMachineSetupRecipeInputDefaults } from './machineSetupRecipeInputsModel';

/** The existing Software Action field renderer edits each selected recipe's own inputs. */
export function MachineSetupRecipeInputs(props: Readonly<{
    setup: MachineSetupV1;
    projection: PluginUiProjectionModel | null;
    onChange: (setup: MachineSetupV1) => void;
    testID: string;
    scope?: ServerAccountScope | null;
    suppliedInputKeys?: readonly string[];
    requiredInputKeys?: readonly string[];
    action?: React.ReactNode;
    /**
     * The review before a Plan asks only what is still unanswered once each recipe starts from its defaults: required
     * fields left blank and values the recipe refuses, under the recipe's own description. A question once asked stays
     * while it applies, so it can be typed and corrected. Editing a Machine's setup shows every field.
     */
    unansweredOnly?: boolean;
}>) {
    const localize = usePluginLocalizedTextResolver({ projection: props.projection });
    const state = readMachineSetupRecipeInputState(props.setup, props.projection, {
        suppliedInputKeys: props.suppliedInputKeys, requiredInputKeys: props.requiredInputKeys,
    });
    const pickerContext = React.useMemo(() => props.scope ? { serverId: props.scope.serverId } : undefined, [props.scope?.serverId]);
    const asked = React.useRef(new Set<string>()).current;
    const rows = state.rows.map(row => {
        if (!props.unansweredOnly) return row;
        const key = (path: string) => `${row.index}:${path}`;
        if (!row.valid) {
            const needed = row.fields.filter(field => row.refused.includes(field)
                || field.required && omitBlankSoftwareInputs(readHappierActionInputPath(row.input, field.path)) === undefined);
            // A refusal no single field explains keeps the whole recipe on screen so it can be corrected.
            for (const field of needed.length > 0 ? needed : row.fields) asked.add(key(field.path));
        }
        return { ...row, fields: row.fields.filter(field => asked.has(key(field.path))) };
    });
    return <>{rows.filter(row => row.fields.length > 0).map(row => <ItemGroup key={row.index}
        title={localize(row.recipe.pluginId, row.recipe.definition.title)} action={props.action}
        description={props.unansweredOnly && row.recipe.definition.description
            ? localize(row.recipe.pluginId, row.recipe.definition.description) : undefined}>
        <SectionContentRow><SoftwareInputFields fields={row.fields} draft={row.input} testID={`${props.testID}.${row.index}`}
            pickerContext={pickerContext}
            onPatch={patch => props.onChange({ ...props.setup, items: props.setup.items?.map((item, index) =>
                index !== row.index || !isMachineSetupRecipeItemV1(item) ? item : { ...item, selection: { ...item.selection,
                    inputs: omitBlankSoftwareInputs({ ...row.input, ...patch }) ?? {},
                } }) })} /></SectionContentRow>
    </ItemGroup>)}</>;
}

type ReviewParams = Readonly<{
    setup: MachineSetupV1; context: ActionExecutorContext; isCurrent: () => boolean;
    target?: Readonly<{ machineId: string; executeAction: ReturnType<typeof createDefaultActionExecutor>['execute'] }>;
}>;

/** The standalone recipe can seed SSH from the existing protected Check on a fresh firewall. */
async function seedStandaloneFirewallPorts(params: ReviewParams): Promise<MachineSetupV1> {
    const { setup, context, target } = params;
    const item = setup.items?.[0];
    if (!target || typeof context.serverId !== 'string' || setup.items?.length !== 1 || !item
        || !isMachineSetupRecipeItemV1(item) || item.selection.ref.pluginId !== 'happier.machine.recipes'
        || item.selection.ref.recipeId !== 'firewall' || !sameStrictJsonValue(item.selection.inputs, {})) return setup;

    // When Inspect cannot answer, the recipe's required TCP field remains unanswered.
    const result = await target.executeAction(MACHINE_REACHABILITY_ACTION_IDS_V1[0],
        buildNetworkInspectInput({ serverId: context.serverId, machineId: target.machineId }), context).catch(() => null);
    if (!result?.ok) return setup;
    const inspected = MachineReachabilityInspectResultV1Schema.safeParse(result.result);
    if (!inspected.success || inspected.data.machineId !== target.machineId) return setup;
    const firewall = inspected.data.observation.nativeFirewall;
    // The port-only recipe cannot represent the interface and source scopes of an installed firewall.
    if (firewall?.status !== 'available' || firewall.ownedTable !== 'absent') return setup;
    const tcp = [...new Set(firewall.retainedSshEndpoints.map(endpoint => String(endpoint.port)))];
    return tcp.length === 0 ? setup : { ...setup, items: [{ ...item, selection: { ...item.selection, inputs: { open: { tcp } } } }] };
}

/** Required inputs settle before effects Plan. No new preset parameters, defaults or declaration reader. */
export async function reviewMachineSetupRecipeInputs(params: ReviewParams): Promise<MachineSetupV1 | null> {
    if (!params.isCurrent() || params.context.signal?.aborted) return null;
    const { serverId, expectedAccountId } = params.context;
    const scope = typeof serverId === 'string' && typeof expectedAccountId === 'string'
        ? { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: expectedAccountId } : null;
    const projection = readCurrentAppShellPluginUiProjection(scope ? { scope, declarationsOnly: true } : undefined);
    // Each recipe starts from its declared defaults; only what is still unanswered opens the review.
    const setup = await seedStandaloneFirewallPorts(params);
    if (!params.isCurrent() || params.context.signal?.aborted) return null;
    const seeded = seedMachineSetupRecipeInputDefaults(setup, projection);
    if (readMachineSetupRecipeInputState(seeded, projection).valid) return seeded;
    return new Promise(resolve => {
        const finish = (setup: MachineSetupV1 | null) => {
            params.context.signal?.removeEventListener('abort', abort);
            resolve(params.isCurrent() && !params.context.signal?.aborted ? setup : null);
        };
        const abort = () => { Modal.hide(id); finish(null); };
        const id = Modal.show({ component: MachineSetupRecipeInputReview,
            props: { setup: seeded, projection, scope, onReviewed: finish },
            onRequestClose: () => finish(null), onHostUnmount: () => finish(null),
        });
        params.context.signal?.addEventListener('abort', abort, { once: true });
    });
}

function MachineSetupRecipeInputReview(props: CustomModalInjectedProps & Readonly<{
    setup: MachineSetupV1; projection: PluginUiProjectionModel | null; scope: ServerAccountScope | null;
    onReviewed: (setup: MachineSetupV1 | null) => void;
}>) {
    const [setup, setSetup] = React.useState(props.setup);
    const state = readMachineSetupRecipeInputState(setup, props.projection);
    const missing = state.rows.find(row => !row.valid)?.missing;
    const footer = React.useMemo(() => <MachineSetupReviewFooter cancelTestID="machine-setup-inputs.cancel"
        onCancel={() => { props.onReviewed(null); props.onClose(); }} primary={{
            testID: 'machine-setup-inputs.confirm', label: t('capabilities.store.appPage.review'), disabled: !state.valid,
            disabledReason: missing ? t('session.actionsDraft.validation.requiredField', { field: missing })
                : t('machinePresets.setup.recipeInputsInvalid'),
            onPress: () => { if (state.valid) { props.onReviewed(setup); props.onClose(); } },
        }} />, [missing, props.onClose, props.onReviewed, setup, state.valid]);
    const chrome = React.useMemo(() => ({ kind: 'card' as const, title: t('machinePresets.setup.title'), footer,
        phonePresentation: 'fullscreen' as const, dimensions: { size: 'md' as const, maxHeightRatio: 0.84 } }), [footer]);
    useModalCardChrome(props.setChrome, chrome);
    return <ItemList presentation="grouped" keyboardShouldPersistTaps="handled">
        <MachineSetupRecipeInputs setup={setup} projection={props.projection} scope={props.scope} onChange={setSetup} testID="machine-setup-inputs"
            unansweredOnly />
    </ItemList>;
}
