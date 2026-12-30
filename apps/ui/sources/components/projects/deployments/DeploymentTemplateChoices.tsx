import * as React from 'react';
import { selectDeploymentTemplateVariableBindingsV1, type DeploymentTemplateInstantiateInputV1 } from '@happier-dev/protocol/deployments/deploymentTemplateInstantiationV1';
import type { DeploymentTemplateV1 } from '@happier-dev/protocol/registries';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { presentSavedSecretReferencePicker } from '@/components/ui/forms/valueRefs/presentSavedSecretReferencePicker';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { DeploymentBindingReplacementChoices } from './DeploymentBindingReplacementChoices';
import { DeploymentTemplateDomainRows, type projectDeploymentTemplateDomainChoices } from './DeploymentTemplateDomainRows';

type Input = DeploymentTemplateInstantiateInputV1;
export type DeploymentTemplateChoicesValue = Partial<Pick<Input, 'bindings' | 'volumeBindings' | 'domainBindings' | 'connectTo' | 'replace' | 'companions'>>;
const text = (value: DeploymentTemplateV1['title']) => typeof value === 'string' ? value : value.fallback;

export function missingDeploymentTemplateVariable(template: DeploymentTemplateV1,
    choices: DeploymentTemplateChoicesValue, domains?: Input['domainBindings']): string | null {
    return selectDeploymentTemplateVariableBindingsV1(template, choices.bindings ?? [], domains)
        .find(selection => selection.missing)?.variable.key ?? null;
}

/** Ephemeral reviewed template inputs. The template planner owns validation and conflict decisions. */
export function DeploymentTemplateChoices(props: Readonly<{
    template: DeploymentTemplateV1;
    lifetime: ServerAccountScopeLifetime;
    value: DeploymentTemplateChoicesValue;
    onChange: (value: DeploymentTemplateChoicesValue) => void;
    testID: string;
    /** Create accepts variable bindings; Instantiate also offers other template choices. */
    mode?: 'create';
    refusedVariableKey?: string;
    services?: readonly string[];
    /** The Environment's own variable names: only these can be replaced. */
    existingVariableNames?: readonly string[];
    composeConflict?: Readonly<{ service: string; keys: readonly string[] }>;
    domainChoices?: ReturnType<typeof projectDeploymentTemplateDomainChoices>;
}>) {
    const { template, value, onChange, testID } = props;
    const refusedInput = React.useRef<React.ElementRef<typeof FieldTextInput>>(null);
    const refusedSecret = React.useRef<{ focus(): void } | null>(null);
    React.useEffect(() => {
        if (props.refusedVariableKey) (refusedInput.current ?? refusedSecret.current)?.focus();
    }, [props.refusedVariableKey]);
    const [connectionsOpen, setConnectionsOpen] = React.useState(false);
    const picker = React.useRef<AbortController | null>(null);
    React.useEffect(() => () => picker.current?.abort(), []);
    const bindings = new Map(value.bindings?.map(binding => [binding.name, binding]));
    const volumeSources = new Map(value.volumeBindings?.map(binding => [binding.templateVolumeId, binding.source]));
    const domainHostnames = new Map(value.domainBindings?.map(binding => [binding.templateDomainId, binding.hostname]));
    const generated = new Set(template.generatedSecrets.map(secret => secret.key));
    const setBinding = (binding: Input['bindings'][number]) => onChange({ ...value,
        bindings: [...(value.bindings ?? []).filter(entry => entry.name !== binding.name || entry.phase !== binding.phase), binding] });
    const pickSecret = async (key: string) => {
        picker.current?.abort();
        const controller = new AbortController();
        picker.current = controller;
        const source = bindings.get(key)?.source;
        const selection = await presentSavedSecretReferencePicker({ accountLifetime: props.lifetime,
            signal: controller.signal, isCurrent: () => props.lifetime.isCurrent(), selected: source?.kind === 'secret' ? { ref: source.ref, resourceRevision: source.resourceRevision } : undefined });
        if (selection) setBinding({ purpose: 'variable', name: key, phase: 'runtime', source: { kind: 'secret', ...selection } });
    };
    const variables = template.variables.filter(variable => !variable.valueFrom);
    const exportKeys = [...new Set(Object.values(template.exports ?? {}).flatMap(output => Object.keys(output.env ?? {})))];
    const existing = new Set(props.existingVariableNames ?? []);
    const savedKeys = [...template.variables.map(variable => variable.key), ...exportKeys].filter(key => existing.has(key));
    const composeKeys = props.composeConflict?.service === value.connectTo?.service ? props.composeConflict?.keys : undefined;
    const replaceKeys = [...new Set([...savedKeys, ...(composeKeys ?? []), ...(value.replace ?? [])])];
    return <>
        {variables.length ? <ItemGroup title={t('projects.deployments.tabVariables')}>
            {variables.map(variable => {
                const binding = bindings.get(variable.key);
                const refused = props.refusedVariableKey === variable.key;
                const error = refused ? t('session.actionsDraft.validation.requiredField', { field: variable.key }) : undefined;
                const authoredLabel = text(variable.label);
                const label = authoredLabel && authoredLabel !== variable.key ? authoredLabel
                    : t(variable.secret ? 'profiles.requirements.secretRequired' : 'projects.deployments.sourceValue');
                const saved = binding?.source.kind === 'secret';
                const chooseSaved = t(saved ? 'capabilities.store.appPage.choices.savedSelected' : 'approvals.confidential.useSaved');
                // Without an authored label the row is named by its purpose; the key stays as its quiet second line, so
                // several unlabelled secrets stay told apart (PAGE-ACCEPT-176 R5-D2, rendered half; labels are the
                // catalog's).
                const subtitle = [variable.help ? text(variable.help) : null, authoredLabel && authoredLabel !== variable.key ? null : variable.key]
                    .filter(Boolean).join(' · ') || undefined;
                return <Item key={variable.key} title={label} subtitle={subtitle}
                    accessoryLayout="stacked" showChevron={false} rightElement={variable.secret
                        ? generated.has(variable.key) ? <SegmentedTabBar testIDPrefix={`${testID}.secret.${variable.key}`}
                            tabs={[{ id: 'generated', label: t('capabilities.store.appPage.choices.generate') },
                                { id: 'saved', label: chooseSaved }]}
                            activeTabId={saved ? 'saved' : 'generated'} labelSize="field"
                            onSelectTab={mode => { if (mode === 'saved') void pickSecret(variable.key);
                                else setBinding({ purpose: 'variable', name: variable.key, phase: 'runtime', source: { kind: 'generated', key: variable.key } }); }} />
                            : <RoundButton testID={`${testID}.secret.${variable.key}`} size="small" display="secondary"
                                accessibilityHint={error} controlRef={refused ? control => { refusedSecret.current = control; } : undefined}
                                title={chooseSaved} onPress={() => { void pickSecret(variable.key); }} />
                        : <FieldTextInput testID={`${testID}.variable.${variable.key}`} accessibilityLabel={label}
                            ref={refused ? refusedInput : undefined} error={error}
                            value={binding?.source.kind === 'value' ? binding.source.value : variable.default ?? ''}
                            onChangeText={value => setBinding({ purpose: 'variable', name: variable.key, phase: 'runtime', source: { kind: 'value', value } })}
                            autoCapitalize="none" />} />;
            })}
        </ItemGroup> : null}
        {props.mode !== 'create' && template.companions?.length ? <ItemGroup header="none">
            {template.companions.map(companion => <Item key={companion.id} title={text(companion.title)}
                subtitle={companion.description ? text(companion.description) : undefined} showChevron={false}
                rightElement={<Switch testID={`${testID}.companion.${companion.id}`} value={value.companions?.includes(companion.id) ?? false}
                    onValueChange={selected => onChange({ ...value, companions: selected ? [...(value.companions ?? []), companion.id]
                        : (value.companions ?? []).filter(entry => entry !== companion.id) })} />} />)}
        </ItemGroup> : null}
        {props.mode !== 'create' && template.volumes.length ? <ItemGroup title={t('capabilities.store.appPage.choices.volumes')}>
            {template.volumes.map(volume => <Item key={`${volume.service}:${volume.id}`} title={volume.target}
                subtitle={volume.description ? text(volume.description) : volume.service} accessoryLayout="stacked" showChevron={false}
                rightElement={<FieldTextInput testID={`${testID}.volume.${volume.id}`} accessibilityLabel={t('capabilities.store.appPage.choices.volumeName')}
                    value={volumeSources.get(volume.id) ?? ''} placeholder={volume.id}
                    onChangeText={source => onChange({ ...value, volumeBindings: [...(value.volumeBindings ?? []).filter(binding => binding.templateVolumeId !== volume.id),
                        ...(source.trim() ? [{ templateVolumeId: volume.id, source: source.trim() }] : [])] })} autoCapitalize="none" />} />)}
        </ItemGroup> : null}
        {props.domainChoices && template.domains.length ? <ItemGroup title={t('capabilities.store.appPage.addressTitle')}>
            <DeploymentTemplateDomainRows domains={template.domains} hostname={key => domainHostnames.get(key) ?? ''}
                invalidKeys={props.domainChoices.invalidKeys} testIDPrefix={`${testID}.domain`}
                onChangeHostname={(key, hostname) => onChange({ ...value, domainBindings: [...(value.domainBindings ?? []).filter(binding => binding.templateDomainId !== key),
                    ...(hostname.trim() ? [{ templateDomainId: key, hostname: hostname.trim() }] : [])] })} />
        </ItemGroup> : null}
        {props.services?.length && exportKeys.length ? <ItemGroup title={t('capabilities.store.appPage.choices.connect')}
            description={t('capabilities.store.appPage.choices.connectBody', { names: exportKeys.join(', ') })}>
            <DropdownMenu testID={`${testID}.connectTo`} open={connectionsOpen} onOpenChange={setConnectionsOpen}
                items={[{ id: '', title: t('capabilities.store.appPage.choices.connectNone') }, ...props.services.map(service => ({ id: service, title: service }))]}
                selectedId={value.connectTo?.service ?? ''} search
                onSelect={service => {
                    setConnectionsOpen(false);
                    if (service === (value.connectTo?.service ?? '')) return;
                    onChange({ ...value, connectTo: service ? { service } : undefined,
                        replace: value.replace?.filter(key => !exportKeys.includes(key)) });
                }}
                itemTrigger={{ title: t('capabilities.store.appPage.choices.connectApp'), placeholder: t('capabilities.store.appPage.choices.connectNone') }} />
        </ItemGroup> : null}
        {props.services ? <DeploymentBindingReplacementChoices names={replaceKeys} selected={value.replace ?? []}
            testID={testID} onChange={replace => onChange({ ...value, replace: [...replace] })} /> : null}
    </>;
}
