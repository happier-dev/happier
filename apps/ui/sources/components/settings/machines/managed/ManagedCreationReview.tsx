import * as React from 'react';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';

import { useMachineSetupRecipeOptions } from '@/components/store/catalog/storeSoftware';
import { BareSectionContent } from '@/components/ui/lists/BareSectionContent';
import { FactStrip, type FactStripFact } from '@/components/ui/lists/FactStrip';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import { t } from '@/text';

import { machineSetupItemPresentation } from './machineSetupItems';
import { describeMachineSetup, machineSetupItemReadRow } from './MachineSetupSection';
import { MachineSetupChangeGroupRow } from './MachineSetupChangeGroupRow';
import { machineSetupScriptCommandLines, machineSetupToolchainFileLines } from './machineSetupReviewChanges';
import { MachineSetupReviewFooter } from './MachineSetupPlanReview';
import { readMachineSetupRecipeInputState } from './machineSetupRecipeInputsModel';

export type ManagedCreationReviewProps = Readonly<{
    name: string;
    server: Readonly<{ title: string; spec: string; mark: React.ReactNode }>;
    preset: Readonly<{ name: string; revision: number }>;
    setup: MachineSetupV1;
    scope: ServerAccountScope | null;
    projection: PluginUiProjectionModel | null;
    onEditSetup: () => void;
    administrator?: string;
    /** What Create does to the person's account, in the same words as the acquire Ask. */
    accountSignIn?: string;
    confirmLabel: string;
    /** The one acquire. The review closes first: progress, approval and failure read on the configurator. */
    onConfirm: () => void;
}>;

/** One confirm for the whole plan (lab `q/review`, phone `qp/review`): the server, what the Preset sets up, and the answers. */
export function showManagedCreationReview(props: ManagedCreationReviewProps) {
    return Modal.show({ component: ManagedCreationReview, props });
}

function ManagedCreationReview(props: ManagedCreationReviewProps & CustomModalInjectedProps) {
    const { onClose, onConfirm } = props;
    const inputsValid = readMachineSetupRecipeInputState(props.setup, props.projection).valid;
    const items = props.setup.items ?? [];
    const recipes = items.filter(item => item.kind !== 'app');
    const apps = items.filter(item => item.kind === 'app');
    const target = React.useMemo(() => props.scope ? { scope: props.scope, machine: null } : null, [props.scope]);
    const recipeOptions = useMachineSetupRecipeOptions(target, { presented: recipes.length > 0 });
    const offers = recipeOptions.state.status === 'ready' ? recipeOptions.state.options : null;
    const footer = React.useMemo(() => (
        <MachineSetupReviewFooter onCancel={onClose} cancelTestID="managed-config.review.cancel"
            primary={{ label: props.confirmLabel, testID: 'managed-config.review.confirm', disabled: !inputsValid,
                disabledReason: !inputsValid ? t('managedMachines.creationReview.inputsHelp') : undefined,
                onPress: () => { if (inputsValid) { onClose(); onConfirm(); } } }} />
    ), [inputsValid, onClose, onConfirm, props.confirmLabel]);
    const chrome = React.useMemo(() => ({
        kind: 'card' as const,
        title: t('managedMachines.creationReview.title', { name: props.name }),
        subtitle: t('managedMachines.creationReview.description', { name: props.name }),
        footer,
        phonePresentation: 'fullscreen' as const,
        dimensions: { size: 'md' as const, maxHeightRatio: 0.84 },
    }), [footer, props.name]);
    useModalCardChrome(props.setChrome, chrome);
    const row = (item: (typeof items)[number]) => {
        const read = machineSetupItemReadRow(item, machineSetupItemPresentation(item, offers));
        return <Item key={`${item.kind}:${read.title}`} {...read} subtitleLines={0} mode="info" showChevron={false} />;
    };
    const setupFacts = describeMachineSetup(props.setup).filter(fact =>
        fact.id !== 'setup-items' && fact.id !== 'setup-script' && fact.id !== 'setup-toolchain');
    const commandLines = machineSetupScriptCommandLines(props.setup.scripts);
    const toolchainLines = machineSetupToolchainFileLines(props.setup.toolchain);
    const setupExtras = setupFacts.length + (commandLines.length ? 1 : 0) + toolchainLines.length;
    const recipesOf = (kind: 'setupRecipe' | 'softwareRecipe') => recipes.filter(item => item.kind === kind).length;
    // The headline counts read as quiet facts above the sections (lab `q/review` Summary), not as a row of their own.
    // Each count names what it counts ("Setup · 2 items"), never a bare number (F11).
    const summary: FactStripFact[] = ([
        ['machinePresets.setup.tab.recipesSetup', recipesOf('setupRecipe') + setupExtras],
        ['machinePresets.setup.tab.recipesSoftware', recipesOf('softwareRecipe')],
        ['machinePresets.setup.tab.recipesApps', apps.length],
    ] as const).flatMap(([label, count]) => count > 0
        ? [{ key: label, label: t(label), value: t('machinePresets.setup.itemCount', { count }) }] : []);
    return (
        <ItemList presentation="page" keyboardShouldPersistTaps="handled" testID="managed-config.review">
            {summary.length ? <ItemGroup title={t('managedMachines.creationReview.summary')} surface="none">
                <BareSectionContent><FactStrip testID="managed-config.review.summary" facts={summary} /></BareSectionContent>
            </ItemGroup> : null}
            {!inputsValid ? <ItemGroup description={t('managedMachines.creationReview.inputsHelp')}>
                <Item testID="managed-config.review.edit-inputs" title={t('machinePresets.editSetup')}
                    onPress={() => { onClose(); props.onEditSetup(); }} />
            </ItemGroup> : null}
            <ItemGroup title={t('managedMachines.creationReview.server')}>
                <Item testID="managed-config.review.server" icon={props.server.mark} title={props.server.title} subtitle={props.server.spec}
                    subtitleLines={0} mode="info" showChevron={false} />
            </ItemGroup>
            {recipes.length || setupExtras ? <ItemGroup title={t('managedMachines.creationReview.setupAndSoftware')}
                description={t('managedMachines.creationReview.fromPresetInOrder', { preset: props.preset.name, revision: props.preset.revision })}>
                {recipes.map(row)}
                {toolchainLines.length ? <MachineSetupChangeGroupRow testID="managed-config.review.files" targetCount={0} nameOf={String}
                    group={{ kind: 'files', lines: toolchainLines, added: toolchainLines.length, removed: 0 }} /> : null}
                {setupFacts.map(fact => <Item key={fact.id} title={fact.label} subtitle={fact.value} subtitleLines={0} mode="info" showChevron={false} />)}
                {commandLines.length ? <MachineSetupChangeGroupRow testID="managed-config.review.script" targetCount={0} nameOf={String}
                    group={{ kind: 'commands', lines: commandLines, added: commandLines.length, removed: 0 }} /> : null}
            </ItemGroup> : null}
            {apps.length ? <ItemGroup title={t('machinePresets.setup.review.apps')}
                description={t('managedMachines.creationReview.fromPreset', { preset: props.preset.name })}>
                {apps.map(row)}
            </ItemGroup> : null}
            <ItemGroup>
                {props.administrator ? <Item testID="managed-config.review.administrator" title={t('machinePresets.setup.review.administrator')}
                    subtitle={props.administrator} mode="info" showChevron={false} /> : null}
                <Item testID="managed-config.review.downtime" title={t('machinePresets.setup.review.downtime')}
                    subtitle={t('managedMachines.creationReview.downtimeNone', { name: props.name })} mode="info" showChevron={false} />
                {props.accountSignIn ? <Item testID="managed-config.review.account-sign-in" title={t('machineSignIn.consequenceTitle')}
                    subtitle={props.accountSignIn} subtitleLines={0} mode="info" showChevron={false} /> : null}
            </ItemGroup>
        </ItemList>
    );
}
