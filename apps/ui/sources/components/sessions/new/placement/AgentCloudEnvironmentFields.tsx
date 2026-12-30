import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierChoiceField, HappierField } from '@happier-dev/plugin-ui/presentation';

import { readAgentCloudOriginRepository, type AgentUiCloudDeclarationV1 } from '@happier-dev/protocol/plugins/contributions/agentUiGrammar';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ScmRemoteInfo } from '@happier-dev/protocol/scm/workingSnapshot';
import {
    buildCloudEnvironmentSelection,
    matchesCloudFieldPattern,
    readCloudEnvironmentFields,
    type TranslateCloudLabel,
} from '@/agents/registry/agentCloudDeclarationPresentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';
import { useCloudSavedEnvironments, type CloudEnvironmentDiscovery, type CloudSavedEnvironments } from './useCloudSavedEnvironments';

/** What the composer's folder gives an Agent's default environment: its GitHub repository, or why it can't. */
export type CloudDefaultRepository =
    | Readonly<{ kind: 'checking' }>
    | Readonly<{ kind: 'github'; repository: string }>
    | Readonly<{ kind: 'noGitHubOrigin'; folder: string }>
    | Readonly<{ kind: 'noFolder' }>;

export function readCloudDefaultRepository(
    folder: string | null,
    home: string | null | undefined,
    repo: Readonly<{ remotes?: readonly ScmRemoteInfo[] }> | null,
    originPolicy: AgentUiCloudDeclarationV1['environment']['defaultRepositoryOrigin'],
): CloudDefaultRepository | undefined {
    if (!originPolicy) return undefined;
    if (!folder) return { kind: 'noFolder' };
    if (!repo) return { kind: 'checking' };
    const origin = repo.remotes?.find(remote => remote.name === 'origin');
    const path = readAgentCloudOriginRepository(origin?.fetchUrl ?? '', originPolicy);
    return path !== null ? { kind: 'github', repository: `${originPolicy.host}/${path}` }
        : { kind: 'noGitHubOrigin', folder: formatPathRelativeToHome(folder, home ?? undefined) };
}

type EnvironmentFieldsProps = Readonly<{
    environment: AgentUiCloudDeclarationV1['environment'];
    savedId: string;
    object?: Readonly<Record<string, string>>;
    defaults?: Readonly<Record<string, string>>;
    onSelection: (selection: Record<string, string | Record<string, string>> | undefined) => void;
    translate: TranslateCloudLabel;
    /** The Agent's name, for the default environment's words. */
    agentName?: string;
    savedEnvironments?: CloudSavedEnvironments;
    repository?: CloudDefaultRepository;
}>;

/**
 * The environment a cloud session starts in. An Agent whose cloud has a default environment chooses it in one
 * Environment field: the default first, then saved environments when its resolver lists them, then an ID typed in
 * (providers-gaps r4 cl-envnolist / cl-envid). The default's repository is the composer's folder, shown under the field.
 */
export function AgentCloudEnvironmentFields({ discovery, ...rest }: EnvironmentFieldsProps & Readonly<{
    /** Where the Agent's saved environments are listed; read only while this field is mounted. */
    discovery?: CloudEnvironmentDiscovery;
}>) {
    const discovered = useCloudSavedEnvironments(discovery, rest.environment.options);
    const props = { ...rest, savedEnvironments: rest.savedEnvironments ?? discovered };
    const { environment } = props;
    const field = environment.fields[0];
    // One saved-ID field: one Environment choice (the default when the Agent has one, its saved environments, an ID).
    if (environment.options && environment.selection.kind === 'savedId' && !environment.selection.choices && environment.fields.length === 1 && field
        && (environment.supportsDefault || props.savedEnvironments)) {
        return <SavedEnvironmentChoice {...props} field={field} hostedByHome={discovery !== undefined && discovery.machineId === undefined} />;
    }
    return <DeclaredEnvironmentFields {...props} />;
}

const DEFAULT_ENVIRONMENT = 'default';

function SavedEnvironmentChoice({ environment, savedId, onSelection, translate, agentName, savedEnvironments, repository, field, hostedByHome }: EnvironmentFieldsProps & Readonly<{
    hostedByHome: boolean;
    field: AgentUiCloudDeclarationV1['environment']['fields'][number];
}>) {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const agent = agentName ?? '';
    const hasDefault = environment.supportsDefault === true;
    const saved = savedEnvironments?.status !== 'loading' ? savedEnvironments?.items ?? [] : [];
    const more = savedEnvironments?.status === 'loaded' ? savedEnvironments.more : undefined;
    const listUnavailable = savedEnvironments?.status === 'unavailable';
    const [idDraft, setIdDraft] = React.useState<string | null>(null);
    const editingId = idDraft !== null || (savedId === '' && listUnavailable && saved.length === 0 && !hasDefault);
    const usingDefault = !editingId && savedId === '' && hasDefault;
    const selection = editingId ? undefined : usingDefault ? DEFAULT_ENVIRONMENT : savedId ? `saved:${savedId}` : undefined;
    const choose = (next: string) => {
        setIdDraft(null);
        onSelection(next === DEFAULT_ENVIRONMENT ? undefined : { savedEnvironmentId: next.slice('saved:'.length) });
    };
    const changeId = (next: string) => {
        setIdDraft(next);
        const value = next.trim();
        onSelection(value && (!field.pattern || matchesCloudFieldPattern(value, field.pattern)) ? { savedEnvironmentId: value } : undefined);
    };
    const environmentLabel = t('newSession.cloudWhere.environment');
    const idLabel = t('newSession.cloudWhere.environmentIdLabel');
    const typed = idDraft?.trim() ?? '';
    const invalidId = typed !== '' && field.pattern !== undefined && !matchesCloudFieldPattern(typed, field.pattern);
    const glyph = (name: 'cloud' | 'pencil-simple') => <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />;
    const options = [
        ...(hasDefault ? [{ value: DEFAULT_ENVIRONMENT, label: t('newSession.cloudWhere.defaultEnvironment', { agent }),
            ...(environment.defaultRepository === 'github' ? { description: t('newSession.cloudWhere.defaultEnvironmentDescription', { agent }) } : {}) }] : []),
        ...saved.map(item => {
            const facts = [item.repository, item.pinned ? t('newSession.cloudWhere.pinned') : null].filter(Boolean).join(' · ');
            return { value: `saved:${item.id}`, label: item.name, testID: `new-session-cloud-environment:saved:${item.id}`,
                ...(facts ? { description: facts } : {}) };
        }),
    ];
    const unavailableMessage = t('newSession.cloudWhere.savedEnvironmentsUnavailable', { agent });
    const listIssue = listUnavailable
        ? hostedByHome && savedEnvironments.failure?.errorCode === 'target_unavailable'
            ? unavailableMessage
            : resolveActionExecutionFailureMessage(savedEnvironments.failure, unavailableMessage, { safeToRetry: true })
        : undefined;
    return (
        <View style={styles.stack}>
            {options.length > 0 || !listUnavailable || savedId !== '' ? (
                <HappierField label={environmentLabel} theme={fieldTheme} required>
                    <HappierChoiceField<string> label={environmentLabel} theme={fieldTheme} testID="new-session-cloud-environment"
                        value={selection}
                        reading={editingId ? idLabel : savedId || undefined}
                        placeholder={t('newSession.cloudWhere.chooseEnvironment')}
                        busy={savedEnvironments?.status === 'loading' && options.length === 0}
                        leading={glyph(editingId ? 'pencil-simple' : 'cloud')}
                        options={options}
                        onChange={next => { if (typeof next === 'string') choose(next); }}
                        footerAction={{ label: t('newSession.cloudWhere.useEnvironmentId'), onPress: () => setIdDraft(savedId) }} />
                </HappierField>
            ) : null}
            {more ? (
                <View style={styles.link}>
                    <TextLinkButton testID="new-session-cloud-environment-load-more" size="meta"
                        label={t(more.pending ? 'common.loading' : 'common.loadMore')} disabled={more.pending} onPress={more.load} />
                </View>
            ) : null}
            {listIssue ? (
                <View style={styles.repoLine} accessibilityRole="alert" testID="new-session-cloud-environment-unavailable">
                    <Icon name="info" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                    <Text variant="meta" style={styles.issue}>{listIssue}</Text>
                    {savedEnvironments?.status === 'unavailable' && savedEnvironments.retry ? (
                        <TextLinkButton testID="new-session-cloud-environment-retry" size="meta" label={t('common.retry')}
                            onPress={savedEnvironments.retry} />
                    ) : null}
                </View>
            ) : null}
            {editingId ? (
                <HappierField label={idLabel} theme={fieldTheme} required
                    hint={t('newSession.cloudWhere.environmentIdHint', { agent })}
                    issue={invalidId ? t('newSession.cloudFieldInvalid', { field: idLabel }) : undefined}>
                    <FieldTextInput testID={field.testId} accessibilityLabel={idLabel} placeholder={field.placeholder}
                        value={idDraft ?? ''} autoCapitalize="none" monospace onChangeText={changeId} />
                </HappierField>
            ) : null}
            {editingId && environment.helpLink ? (
                <View style={styles.link}>
                    <TextLinkButton size="meta" label={translate(environment.helpLink.labelKey)}
                        onPress={() => { if (environment.helpLink) void requestOpenExternalUrl(environment.helpLink.url); }} />
                </View>
            ) : null}
            {usingDefault && repository && repository.kind !== 'checking' ? (
                repository.kind === 'github' ? (
                    <View style={styles.repoLine} testID="new-session-cloud-environment-repository">
                        <Icon name="git-branch" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />
                        <Text numberOfLines={1} style={styles.repository}>{repository.repository}</Text>
                    </View>
                ) : (
                    <View style={styles.repoLine} accessibilityRole="alert" testID="new-session-cloud-environment-refusal">
                        <Icon name="warning-circle" size={ICON_SIZE.xs} color={theme.colors.state.danger.foreground} />
                        <Text variant="meta" style={styles.refusal}>
                            {repository.kind === 'noGitHubOrigin'
                                ? t('newSession.cloudWhere.noGitHubOrigin', { folder: repository.folder, agent })
                                : t('newSession.cloudWhere.noFolder')}
                        </Text>
                    </View>
                )
            ) : usingDefault && repository?.kind === 'checking' ? <View style={styles.repoLine} /> : null}
        </View>
    );
}

function DeclaredEnvironmentFields({ environment, savedId, object, defaults, onSelection, translate }: EnvironmentFieldsProps) {
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const selection = environment.selection;
    const choices = selection.kind === 'savedId' ? selection.choices : undefined;
    const readModelDraft = () => ({
        savedId,
        object,
        choiceId: choices?.find(choice => savedId.startsWith(choice.id + ':'))?.id ?? choices?.[0]?.id,
        values: readCloudEnvironmentFields(environment, savedId, object),
    });
    const [draft, setDraft] = React.useState(readModelDraft);
    const { choiceId, values } = draft;
    const choice = choices?.find(option => option.id === choiceId);
    const buildSelection = (fields: typeof values) => buildCloudEnvironmentSelection(environment, fields, {
        choiceId: choice?.id,
        allowIncompleteDraft: environment.fields.some(field => field.defaultFromProviderIdentity !== undefined),
    });
    const sameFields = (left: typeof object, right: typeof object) =>
        left === right || (left !== undefined && right !== undefined && sameStrictJsonValue(left, right));
    if (draft.savedId !== savedId || !sameFields(draft.object, object)) {
        const authored = buildSelection(values);
        const authoredObject = selection.kind === 'object' ? authored?.[selection.key] : undefined;
        const echoed = selection.kind === 'savedId'
            ? (authored?.savedEnvironmentId ?? '') === savedId
            : sameFields(typeof authoredObject === 'object' ? authoredObject : undefined, object);
        // Keep the person's raw text and choice when the model reflects this editor's normalized selection.
        setDraft(echoed ? { ...draft, savedId, object } : readModelDraft());
    }
    const changeField = (key: string, value: string) => {
        const next = { ...values, [key]: value };
        setDraft({ ...draft, values: next });
        onSelection(buildSelection(next));
    };
    return (
        <View style={styles.section}>
            {choices && choiceId ? (
                <SegmentedTabBar
                    tabs={choices.map(option => ({ id: option.id, label: translate(option.labelKey) }))}
                    activeTabId={choiceId} role="radiogroup"
                    testIDPrefix={selection.kind === 'savedId' ? selection.choiceTestIdPrefix : undefined}
                    onSelectTab={id => {
                        if (id === choiceId) return;
                        setDraft({ ...draft, choiceId: id, values: {} });
                        onSelection(undefined);
                    }}
                />
            ) : null}
            {environment.fields.map(field => {
                const label = translate(choice?.fieldLabelKey ?? field.labelKey);
                const value = values[field.key]?.trim() ?? '';
                // A typed value the field cannot use says so in place; the selection stays cleared until it can.
                const invalid = value !== '' && field.pattern !== undefined && !matchesCloudFieldPattern(value, field.pattern);
                return <HappierField key={field.key} label={label} theme={fieldTheme} required
                    issue={invalid ? t('newSession.cloudFieldInvalid', { field: label }) : undefined}>
                    <FieldTextInput testID={field.testId} accessibilityLabel={label} placeholder={field.placeholder}
                        value={values[field.key] ?? defaults?.[field.key] ?? ''} autoCapitalize="none" monospace
                        onChangeText={next => changeField(field.key, next)} />
                </HappierField>;
            })}
            {environment.helpKey ? <Text variant="meta" style={styles.copy}>{translate(environment.helpKey)}</Text> : null}
            {environment.helpLink ? <RoundButton size="small" display="inverted" title={translate(environment.helpLink.labelKey)}
                onPress={() => { if (environment.helpLink) void requestOpenExternalUrl(environment.helpLink.url); }} /> : null}
        </View>
    );
}

const styles = StyleSheet.create(theme => ({
    copy: { color: theme.colors.text.secondary },
    stack: { gap: theme.space.s8 },
    repoLine: { flexDirection: 'row', alignItems: 'flex-start', columnGap: theme.space.s6, minHeight: 18 },
    repository: { ...Typography.variant('meta'), ...Typography.mono(), color: theme.colors.text.secondary },
    issue: { flex: 1, color: theme.colors.text.secondary },
    refusal: { flex: 1, color: theme.colors.state.danger.foreground },
    link: { flexDirection: 'row' },
    section: { gap: theme.space.s8 },
}));
