import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { botTemplateEditorStyles as styles } from './botTemplateEditorStyles';
import { SetupAccountNeedV1Schema, SetupMcpNeedV1Schema, SetupSoftwareNeedV1Schema, type SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import { McpServerCatalogEntryV1Schema } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { projectBotTemplateMcpDefinitionV1, type BotTemplateMcpDefinitionV1 } from '@happier-dev/protocol/mcp/servers/portableMcpDefinitionV1';
import { buildQualifiedPluginContributionKey, type PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import { useAppShellPluginUiDeclarationSources, useProjectedConnectedServicesRegistry, useProjectedPluginLocalizedTextResolver } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { resolveConnectedServiceRegistryEntryDisplayName, resolveQualifiedConnectedServiceRegistryDisplayName } from '@/components/settings/connectedServices/model/resolveConnectedServiceDisplayName';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { InlineTextField } from '@/components/ui/text/InlineTextField';
import { Text } from '@/components/ui/text/Text';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveQualifiedConnectedAccountServiceKey } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { useDaemonMergedProjectionInputs } from '@/agents/backendCatalog/useDaemonMergedProjectionInputs';
import { t } from '@/text';
import { SETUP_NEED_KINDS } from './BotTemplatePreview';
import type { BotTemplateNeedAuthoring } from './botTemplateEditorBuffer';

type NeedKind = keyof SetupNeedsV1;
type Need = SetupNeedsV1[NeedKind][number];
type NeedChange = (change: (needs: SetupNeedsV1) => SetupNeedsV1) => void;
type AuthoringProps = Readonly<{
    scope: ServerAccountScope;
    /** The Machine whose software recipes can be added; without one, none are offered. */
    machine: Readonly<{ serverId: string; machineId: string | null }>;
    authoring: BotTemplateNeedAuthoring;
    onAuthoring: (change: Partial<BotTemplateNeedAuthoring>) => void;
    onAuthoringReset: () => void;
    /** Changes the draft as the person types. */
    onEdit: NeedChange;
    /** A finished gesture: save the draft. Keep it stable, it reaches every need. */
    onCommit: () => void;
}>;

/** Accounts the shared setup already uses, offered until they are listed. `reason` says so on each row. */
export type ProposedAccountNeeds = Readonly<{ services: readonly PluginContributionIdentityV1[]; reason: string }>;

/** Authors what a shared Bot or Crew works best with. The caller owns the draft and how it is saved. */
export function SetupNeedsEditor({ needs, title, description, proposedAccounts, additionalProposals, ...props }: AuthoringProps & Readonly<{
    needs: SetupNeedsV1; title: string; description?: string; proposedAccounts?: ProposedAccountNeeds;
    additionalProposals?: React.ReactNode;
}>) {
    const adding = props.authoring.open;
    const rows = SETUP_NEED_KINDS.flatMap(({ kind }) => needs[kind].map(need => ({ kind, need })));
    return <ItemGroup title={title} description={description}
        action={<SectionActionButton title={t('common.add')} icon="plus" testID="bot-template-need-add" expanded={adding}
            onPress={() => props.onAuthoring({ open: !adding })} />}>
        {rows.map(({ kind, need }) => <NeedEditor key={`${kind}:${need.key}`} kind={kind} need={need} onEdit={props.onEdit} onCommit={props.onCommit} />)}
        {/* Proposals say themselves that there is nothing more to name. */}
        {!adding && !rows.length && !additionalProposals ? <SectionContentRow><Text variant="meta" style={inkStyles.quiet}>{t('botTemplates.noNeeds')}</Text></SectionContentRow> : null}
        {proposedAccounts ? <ProposedAccounts {...proposedAccounts} listed={needs.connectedAccounts} onEdit={props.onEdit} onCommit={props.onCommit} /> : null}
        {additionalProposals}
        {adding ? <AddNeed {...props} /> : null}
    </ItemGroup>;
}

function ProposedAccounts({ services, reason, listed, onEdit, onCommit }: ProposedAccountNeeds & Readonly<{
    listed: SetupNeedsV1['connectedAccounts']; onEdit: NeedChange; onCommit: () => void;
}>) {
    const registry = useProjectedConnectedServicesRegistry();
    const localize = useProjectedPluginLocalizedTextResolver();
    const listedServices = new Set(listed.map(need => resolveQualifiedConnectedAccountServiceKey(need.serviceId) ?? need.serviceId));
    const proposed = new Map(services.map(service => [buildQualifiedPluginContributionKey(service), service]));
    return <>{[...proposed].filter(([serviceId]) => !listedServices.has(serviceId)).map(([serviceId, service]) => {
        const name = resolveQualifiedConnectedServiceRegistryDisplayName(registry, service, t, localize);
        const testID = `bot-template-need-proposal:${serviceId}`;
        return <Item key={serviceId} title={name} subtitle={reason} testID={testID} showChevron={false}
            rightElement={<RoundButton size="small" display="secondary" title={t('common.add')} accessibilityLabel={`${t('common.add')}: ${name}`}
                testID={`${testID}:add`} onPress={() => {
                    onEdit(needs => ({ ...needs, connectedAccounts: [...needs.connectedAccounts,
                        { key: randomUUID(), name, requirement: 'required', purpose: '', skipConsequence: '', serviceId }] }));
                    onCommit();
                }} />} />;
    })}</>;
}

function changeNeed(needs: SetupNeedsV1, kind: NeedKind, key: string, change: Partial<Pick<Need, 'name' | 'purpose' | 'skipConsequence' | 'requirement'>>): SetupNeedsV1 {
    return { ...needs, [kind]: needs[kind].map(item => item.key === key ? { ...item, ...change } : item) };
}

/** Only the need being typed in renders again. */
const NeedEditor = React.memo(function NeedEditor({ kind, need, onEdit, onCommit }: Readonly<{
    kind: NeedKind; need: Need; onEdit: NeedChange; onCommit: () => void;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    return <ExpandableItem expanded={expanded} onExpandedChange={setExpanded} header={({ headerProps }) =>
        <Item {...headerProps} title={need.name} subtitle={need.purpose}
            detail={t(need.requirement === 'required' ? 'botTemplateRecipient.required' : 'botTemplateRecipient.optional')}
            testID={`bot-template-need:${kind}:${need.key}`} />}>
        {expanded ? <>
            <SegmentedChoiceItem title={t('botTemplates.requirement')} value={need.requirement}
                testIDPrefix={`bot-template-need-requirement:${need.key}`} options={[
                    { id: 'required', label: t('botTemplateRecipient.required') }, { id: 'optional', label: t('botTemplateRecipient.optional') },
                ]} onChange={requirement => { onEdit(needs => changeNeed(needs, kind, need.key, { requirement })); onCommit(); }} />
            {(['name', 'purpose', 'skipConsequence'] as const).map(field => <NeedText key={field} needKey={need.key} field={field} value={need[field]}
                onChange={value => onEdit(needs => changeNeed(needs, kind, need.key, { [field]: value }))} onCommit={onCommit} />)}
            {'recipe' in need ? <Item title={t('botTemplates.software')} subtitle={`${need.recipe.pluginId} · ${need.recipe.recipeId} · ${need.recipe.revision}`} showChevron={false} /> : null}
            {'serviceId' in need ? <Item title={t('botTemplates.accounts')} subtitle={need.serviceId} showChevron={false} /> : null}
            {'definition' in need ? <>
                <McpLiteralFields definition={need.definition} needKey={need.key} onChange={change => onEdit(needs => ({ ...needs,
                    mcpServers: needs.mcpServers.map(item => item.key === need.key ? { ...item, definition: change(item.definition) } : item),
                }))} onCommit={onCommit} />
                <SectionContentRow><Text variant="meta" style={inkStyles.quiet}>{t('botTemplates.mcpReview')}</Text>
                    <CodeBlockView code={JSON.stringify(need.definition, null, 2)} language="json" wrap />
                </SectionContentRow>
            </> : null}
            <SectionActionButton title={t('common.remove')} icon="minus" testID={`bot-template-need-remove:${need.key}`} onPress={() => {
                onEdit(needs => ({ ...needs, [kind]: needs[kind].filter(item => item.key !== need.key) })); onCommit();
            }} />
        </> : null}
    </ExpandableItem>;
});

function NeedText(props: Readonly<{ needKey: string; field: 'name' | 'purpose' | 'skipConsequence'; value: string; onChange: (value: string) => void; onCommit?: () => void }>) {
    const title = props.field === 'name' ? t('common.name') : t(props.field === 'purpose' ? 'botTemplates.purpose' : 'botTemplates.skipConsequence');
    return <Item title={title} accessoryLayout={props.field === 'name' ? 'adaptive' : 'stacked'} rightElement={<InlineTextField style={styles.field}
        multiline={props.field !== 'name'} editor={{ value: props.value, placeholder: title, accessibilityLabel: title,
            testID: `bot-template-need-field:${props.needKey}:${props.field}`, onChangeText: props.onChange, onCommit: props.onCommit }} />} />;
}

function McpLiteralFields(props: Readonly<{ definition: BotTemplateMcpDefinitionV1; needKey: string;
    onChange: (change: (definition: BotTemplateMcpDefinitionV1) => BotTemplateMcpDefinitionV1) => void; onCommit: () => void }>) {
    const stdio = props.definition.stdio;
    const remote = props.definition.remote;
    return <>
        {stdio?.command.kind === 'literal' ? <McpField label={t('botTemplates.command')} value={stdio.command.value}
            testID={`bot-template-mcp-literal:${props.needKey}:command`} onCommit={props.onCommit}
            onChange={value => props.onChange(definition => ({ ...definition, stdio: { ...definition.stdio!, command: { kind: 'literal', value } } }))} /> : null}
        {stdio && stdio.args.every(arg => arg.kind === 'literal') ? <McpField label={t('botTemplates.arguments')}
            value={stdio.args.map(arg => arg.kind === 'literal' ? arg.value : '').join('\n')} multiline
            testID={`bot-template-mcp-literal:${props.needKey}:arguments`} onCommit={props.onCommit}
            onChange={value => props.onChange(definition => ({ ...definition, stdio: { ...definition.stdio!,
                args: value ? value.split(/\r?\n/).map(value => ({ kind: 'literal', value })) : [] } }))} /> : null}
        {remote?.url.baseUrl.kind === 'literal' ? <McpField label={t('botTemplates.url')} value={remote.url.baseUrl.value}
            testID={`bot-template-mcp-literal:${props.needKey}:url`} onCommit={props.onCommit}
            onChange={value => props.onChange(definition => ({ ...definition, remote: { ...definition.remote!,
                url: { ...definition.remote!.url, baseUrl: { kind: 'literal', value } } } }))} /> : null}
    </>;
}

function AddNeed({ scope, machine, authoring, onAuthoring, onAuthoringReset, onEdit, onCommit }: AuthoringProps) {
    const { kind, name, purpose, skipConsequence, selection, transport, endpoint, args, envNames, headerNames } = authoring;
    const [error, setError] = React.useState(false);
    const [open, setOpen] = React.useState(false);
    const [refreshKey, retryCatalog] = React.useReducer(value => value + 1, 0);
    const sources = useAppShellPluginUiDeclarationSources();
    const registry = useProjectedConnectedServicesRegistry();
    const localize = useProjectedPluginLocalizedTextResolver();
    const sameScope = areServerAccountScopesEqual(sources.accountLifetime?.scope, scope);
    const recipeProjection = useDaemonMergedProjectionInputs({ ...machine,
        enabled: kind === 'software', refreshKey, sections: ['familiesById.machineRecipes'] });
    const recipes = recipeProjection.phase === 'ready' ? Object.values(recipeProjection.inputs?.pluginUiProjection.machineRecipesById ?? {}) : [];
    const services = sameScope && sources.ready ? registry.entries : [];
    const items = kind === 'software' ? recipes.map(recipe => ({ id: recipe.id, title: localize(recipe.pluginId, recipe.definition.title) }))
        : services.map(service => ({ id: service.service ? buildQualifiedPluginContributionKey(service.service) : service.serviceId,
            title: resolveConnectedServiceRegistryEntryDisplayName(service, t, localize) }));
    const add = () => {
        const key = randomUUID();
        const common = { key, name: name.trim() || items.find(item => item.id === selection)?.title || '', requirement: 'required' as const, purpose, skipConsequence };
        let need: Need | undefined;
        if (kind === 'software') {
            const recipe = recipes.find(item => item.id === selection);
            const parsed = SetupSoftwareNeedV1Schema.safeParse({ ...common, recipe: recipe ? {
                pluginId: recipe.pluginId, recipeId: recipe.definition.id, revision: recipe.definition.revision,
            } : undefined });
            if (parsed.success) need = parsed.data;
        } else if (kind === 'connectedAccounts') {
            const service = items.find(item => item.id === selection);
            const parsed = SetupAccountNeedV1Schema.safeParse({ ...common, serviceId: service?.id });
            if (parsed.success) need = parsed.data;
        } else {
            const names = (text: string) => Object.fromEntries(text.split(/\r?\n/).map(value => value.trim()).filter(Boolean)
                .map(value => [value, { t: 'literal', v: '' }]));
            const source = McpServerCatalogEntryV1Schema.safeParse({ id: key, name: key, title: common.name, transport,
                ...(transport === 'stdio' ? { stdio: { command: endpoint, args: args ? args.split(/\r?\n/) : [] } }
                    : { remote: { url: endpoint, headers: names(headerNames) } }), env: names(envNames), createdAt: 0, updatedAt: 0 });
            if (source.success) {
                const parsed = SetupMcpNeedV1Schema.safeParse({ ...common, definition: projectBotTemplateMcpDefinitionV1(source.data) });
                if (parsed.success) need = parsed.data;
            }
        }
        if (!need) { setError(true); return; }
        const admitted = need;
        onEdit(needs => ({ ...needs, [kind]: [...needs[kind], admitted] }));
        onCommit();
        onAuthoringReset();
    };
    return <>
        <SegmentedChoiceItem title={t('botTemplates.addNeed')} value={kind} testIDPrefix="bot-template-need-kind"
            onChange={kind => { onAuthoring({ kind, selection: null }); setError(false); }}
            options={[{ id: 'software', label: t('botTemplates.software') }, { id: 'connectedAccounts', label: t('botTemplates.accounts') }, { id: 'mcpServers', label: t('botTemplates.mcp') }]} />
        {kind !== 'mcpServers' ? <DropdownMenu open={open} onOpenChange={setOpen} items={items} selectedId={selection}
            onSelect={selection => onAuthoring({ selection })} search itemTrigger={{ title: t(kind === 'software' ? 'botTemplates.software' : 'botTemplates.accounts') }} /> : null}
        {kind !== 'mcpServers' && !items.length ? <SectionContentRow>
            {kind === 'software' && recipeProjection.phase === 'loading' || kind === 'connectedAccounts' && sameScope && !sources.ready
                ? <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />
                : <SurfaceStateCard size="line" testID="bot-template-need-catalog-unavailable"
                    kind={kind === 'software' && recipeProjection.phase !== 'ready' || kind === 'connectedAccounts' && !sameScope ? 'unavailable' : 'empty'}
                    title={t(kind === 'software' && recipeProjection.phase !== 'ready' || kind === 'connectedAccounts' && !sameScope
                        ? 'botTemplates.needsCatalogUnavailable' : 'botTemplates.needsCatalogEmpty')}
                    action={kind === 'software' && machine.machineId && recipeProjection.phase === 'error'
                        ? { label: t('common.retry'), onPress: retryCatalog } : undefined} />}
        </SectionContentRow> : null}
        <NeedText needKey="new" field="name" value={name} onChange={name => onAuthoring({ name })} />
        <NeedText needKey="new" field="purpose" value={purpose} onChange={purpose => onAuthoring({ purpose })} />
        <NeedText needKey="new" field="skipConsequence" value={skipConsequence} onChange={skipConsequence => onAuthoring({ skipConsequence })} />
        {kind === 'mcpServers' ? <>
            <SegmentedChoiceItem title={t('botTemplates.transport')} value={transport} onChange={transport => onAuthoring({ transport })}
                options={Object.values(McpServerCatalogEntryV1Schema.shape.transport._zod.def.entries).map(value => ({ id: value, label: value }))} />
            <McpField label={t(transport === 'stdio' ? 'botTemplates.command' : 'botTemplates.url')} value={endpoint} onChange={endpoint => onAuthoring({ endpoint })} testID="bot-template-mcp-endpoint" />
            {transport === 'stdio' ? <McpField label={t('botTemplates.arguments')} value={args} onChange={args => onAuthoring({ args })} multiline testID="bot-template-mcp-arguments" />
                : <McpField label={t('botTemplates.headerNames')} value={headerNames} onChange={headerNames => onAuthoring({ headerNames })} multiline testID="bot-template-mcp-headers" />}
            <McpField label={t('botTemplates.envNames')} value={envNames} onChange={envNames => onAuthoring({ envNames })} multiline testID="bot-template-mcp-env" />
            <SectionContentRow><Text variant="meta" style={inkStyles.quiet}>{t('botTemplates.mcpReview')}</Text></SectionContentRow>
        </> : null}
        {error ? <SectionContentRow><Text style={inkStyles.error} accessibilityLiveRegion="polite">{t('botTemplates.invalidNeed')}</Text></SectionContentRow> : null}
        <SectionContentRow><RoundButton title={t('common.add')} disabled={kind !== 'mcpServers' && !items.some(item => item.id === selection)} onPress={add} testID="bot-template-need-confirm" /></SectionContentRow>
    </>;
}

const inkStyles = StyleSheet.create(theme => ({
    quiet: { color: theme.colors.text.secondary },
    error: { color: theme.colors.status.error },
}));

function McpField(props: Readonly<{ label: string; value: string; onChange: (value: string) => void; multiline?: boolean; testID?: string; onCommit?: () => void }>) {
    return <Item title={props.label} accessoryLayout={props.multiline ? 'stacked' : 'adaptive'} rightElement={<InlineTextField style={styles.field} multiline={props.multiline}
        editor={{ value: props.value, onChangeText: props.onChange, accessibilityLabel: props.label, placeholder: props.label,
            testID: props.testID, onCommit: props.onCommit }} />} />;
}
