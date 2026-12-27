import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import {
  HAPPIER_CHOICE_ROW_METRICS,
  HappierInlineStateRow,
  HappierRadioChoiceList,
  type HappierRadioChoiceOption,
} from '@happier-dev/plugin-ui/presentation';
import type { ProjectSourceRepositorySelectorV1, ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import {
  readScmHostingRepositoryIdentity,
  sameScmHostingRepositoryIdentity,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { projectPluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useProjectSourceAddress } from '@/components/projects/sources/useProjectSourceAddress';
import { ProjectSourceAddressRefusalRow } from '@/components/projects/sources/ProjectSourceAddressRefusalRow';
import { useProjectSources } from '@/components/projects/sources/useProjectSources';
import { isRepositoryAddressCandidate } from '@/components/projects/sources/projectSourceAddress';
import { presentProjectSourceAddressReading } from '@/components/projects/sources/resolveProjectSourceAddress';
import { describeCodeSource } from './codeSourcePresentation';
import { NewAppCodeWindow, type NewAppCodeWindowSection } from './NewAppCodeWindow';
import type { NewAppProjectCheckoutContext } from './newAppPresentation';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { useDeviceType } from '@/utils/platform/responsive';
import { SelectionListFilterChips } from '@/components/ui/selectionList/SelectionListFilterChips';
import type { SelectionListFilter } from '@/components/ui/selectionList/_types';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerScopedMachine, useServerScopedMachineLabel } from '@/sync/store/hooks';
import { formatPathRelativeToHome, readSessionPathName } from '@/utils/sessions/formatPathRelativeToHome';
import { t } from '@/text';

/** The repository Projects drawn on the step itself (f-b1); more of them stand in one bounded window (f-b2, f-b3). */
const SHOWN = 2;
const PASTED = 'pasted';
const PROJECT_CHECKOUT = 'checkout';
const NO_ROWS: readonly ProjectSourceV1[] = Object.freeze([]);
const NO_FILTERS: readonly SelectionListFilter[] = Object.freeze([]);

const selectMachineHomeDir = (
  machine: Readonly<{ metadata?: { homeDir?: unknown } | null }> | null,
): string | null => {
  const homeDir = machine?.metadata?.homeDir;
  return typeof homeDir === 'string' && homeDir.length > 0 ? homeDir : null;
};

const identityOf = (selector: ProjectSourceRepositorySelectorV1) =>
  readScmHostingRepositoryIdentity({ ...selector.provider, nameWithOwner: selector.repository.nameWithOwner });

/**
 * Deploy an app → Your code (owner ruling 11-14 20:50Z, deploy-flow-final-1203 f-b1–f-b5): the Account's Projects
 * that have a repository, a search that narrows them, filter chips over one bounded window when >2 exist, and a
 * pasted GitHub or GitLab link read by a Machine's hosting owner (`useProjectSourceAddress`). A link to a Project
 * already here picks that Project. A new repository is attached to the opening Project when it has no repository. When
 * the wizard opened without a Project or its repository differs, the Sources writer creates one.
 */
export function NewAppCodeSources(
  props: Readonly<{
    scope: ServerAccountScope;
    projectSourceId?: string | null;
    /** A Source-less Project's checkout carried in from the Project header's Publish entry. */
    projectCheckout?: NewAppProjectCheckoutContext | null;
    checkoutSelected?: boolean;
    onSelectCheckout?: () => void;
    value: string | null;
    onChange: (project: Pick<ProjectSourceV1, 'id' | 'name'> | null) => void;
    /** A pasted repository that is not a Project here yet; null when a Project or nothing is chosen. */
    chosenRepository: ProjectSourceRepositorySelectorV1 | null;
    /** The page already says no Machine is online (with Add a Machine): an address that waits for one says nothing more (R10 D12). */
    machineMissingSaid?: boolean;
    /** Carries an unseen pasted repository as a draft operand; final reviewed creation persists the Source (P30-R21). */
    onChooseRepository: (selector: ProjectSourceRepositorySelectorV1) => void;
    /** The step's one search (owned by the host): narrows these repositories, the starters and the catalog alike. */
    query: string;
    onQueryChange: (query: string) => void;
    /** Two per line in the dialog (owner 11-14); one on a phone (rows rule). */
    columns: 1 | 2;
    /** When true with `onConnectGithub`, shows the inline list-placement Connect GitHub state row (f-b4). */
    showConnectGithub?: boolean;
    onConnectGithub?: () => void;
  }>,
): React.ReactNode {
  const { theme } = useUnistyles();
  const pluginTheme = React.useMemo(() => projectPluginUiTheme(theme), [theme]);
  const { state, repositoryFacts } = useProjectSources(props.scope, { repositoryFacts: true });
  const [sourceFilter, setSourceFilter] = React.useState<'all' | 'projects' | 'repositories'>('all');
  const rows = state.rows ?? NO_ROWS;
  const withCode = React.useMemo(
    () => rows.filter((row) => row.repository !== undefined),
    [rows],
  );
  const { query, onQueryChange: setQuery } = props;
  const address = useProjectSourceAddress(props.scope, (selector) => {
    const identity = identityOf(selector);
    const project = withCode.find((row) => sameScmHostingRepositoryIdentity(identityOf(row.repository!), identity));
    if (project) {
      setQuery('');
      props.onChange(project);
    } else {
      props.onChooseRepository(selector);
    }
  });
  const askedMachineId = address.resolution.kind === 'resolving' || address.resolution.kind === 'unavailable'
    ? address.resolution.machineId ?? null : null;
  const askedMachine = useServerScopedMachineLabel(props.scope.serverId, askedMachineId);
  const checkoutMachine = useServerScopedMachineLabel(props.scope.serverId, props.projectCheckout?.machineId ?? null);
  const checkoutMachineHomeDir = useServerScopedMachine(
    props.scope.serverId,
    props.projectCheckout?.machineId ?? null,
    selectMachineHomeDir,
  );
  const devicePhone = useDeviceType() === 'phone';
  // A submitted search that is not an address is only a search: it never reads as a refused link.
  const refusal = address.refusal && address.refusal !== 'projects.sources.loading'
    && address.refusal !== 'projects.sources.addressInvalid'
    && !(props.machineMissingSaid && address.refusal === 'projects.sources.addressNoMachine')
    ? address.refusal
    : null;
  const reading = presentProjectSourceAddressReading(address.resolution, () => askedMachine ?? '');
  // A link is read, not searched for: the repositories stay listed while it is checked.
  const needle = isRepositoryAddressCandidate(query) ? '' : query.trim().toLowerCase();
  const matching = React.useMemo(() => needle
    ? withCode.filter((row) => row.name.toLowerCase().includes(needle)
      || row.repository!.repository.nameWithOwner.toLowerCase().includes(needle))
    : withCode, [needle, withCode]);
  const filteredMatching = sourceFilter === 'repositories' ? NO_ROWS : matching;
  // The chosen Project keeps its row whatever the search, so the choice is always visible and selected.
  const shown = React.useMemo(() => {
    const chosen = props.value ? (withCode.find((row) => row.id === props.value) ?? null) : null;
    return chosen && sourceFilter !== 'repositories' && !filteredMatching.includes(chosen)
      ? [...filteredMatching, chosen]
      : filteredMatching;
  }, [filteredMatching, props.value, sourceFilter, withCode]);
  const pasted = props.chosenRepository;
  const checkout = props.projectCheckout ?? null;
  const checkoutTitle = checkout ? (checkout.projectName?.trim() || readSessionPathName(checkout.path) || checkout.path) : null;
  const formattedCheckoutPath = checkout ? formatPathRelativeToHome(checkout.path, checkoutMachineHomeDir) : null;
  const checkoutDescription = checkout ? [checkoutMachine, formattedCheckoutPath].filter(Boolean).join(' · ') : null;
  const checkoutMatchesNeedle = Boolean(
    checkout && (
      !needle
      || (checkoutTitle?.toLowerCase().includes(needle) ?? false)
      || (formattedCheckoutPath?.toLowerCase().includes(needle) ?? false)
      || checkout.path.toLowerCase().includes(needle)
      || (checkoutMachine?.toLowerCase().includes(needle) ?? false)
    ),
  );
  const showCheckoutOption = Boolean(checkout && sourceFilter !== 'repositories' && (checkoutMatchesNeedle || props.checkoutSelected));
  const windowed = withCode.length > SHOWN;
  const filterChips = React.useMemo((): readonly SelectionListFilter[] => {
    if (!windowed) return NO_FILTERS;
    const totalCount = withCode.length + (pasted ? 1 : 0);
    const chips: SelectionListFilter[] = [
      {
        id: 'all',
        testID: 'newApp.code.filter:all',
        label: t('common.all'),
        count: String(totalCount),
        selected: sourceFilter === 'all',
        onToggle: () => setSourceFilter('all'),
      },
      {
        id: 'projects',
        testID: 'newApp.code.filter:projects',
        label: t('projects.title'),
        count: String(withCode.length),
        selected: sourceFilter === 'projects',
        onToggle: () => setSourceFilter('projects'),
      },
    ];
    if (pasted) {
      chips.push({
        id: 'repositories',
        testID: 'newApp.code.filter:repositories',
        label: t('projects.open.repository'),
        count: '1',
        selected: sourceFilter === 'repositories',
        onToggle: () => setSourceFilter('repositories'),
      });
    }
    return chips;
  }, [pasted, windowed, sourceFilter, withCode.length]);
  const projectOptions = React.useMemo(
    (): Array<HappierRadioChoiceOption<string>> => [
      ...(showCheckoutOption && checkoutTitle
        ? [{
            id: PROJECT_CHECKOUT,
            testID: 'newApp.code.checkout',
            title: checkoutTitle,
            ...(checkoutDescription ? { description: checkoutDescription } : {}),
            leading: <Icon name="folder-open" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
          }]
        : []),
      ...shown.map((row) => ({
        id: row.id,
        title: row.name,
        description: describeCodeSource(
          { nameWithOwner: row.repository!.repository.nameWithOwner, provider: row.repository!.provider.displayName },
          repositoryFacts.get(row.id),
        ),
        leading: <Icon name="folder-open" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
      })),
    ],
    [checkoutDescription, checkoutTitle, repositoryFacts, showCheckoutOption, shown, theme.colors.text.secondary],
  );
  const repositoryOptions = React.useMemo(
    (): Array<HappierRadioChoiceOption<string>> => pasted && sourceFilter !== 'projects'
      ? [{
          id: PASTED,
          title: pasted.repository.nameWithOwner,
          description: pasted.provider.displayName,
          leading: <Icon name="git-branch" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />,
        }]
      : [],
    [pasted, sourceFilter, theme.colors.text.secondary],
  );
  const options = React.useMemo(() => [...repositoryOptions, ...projectOptions], [projectOptions, repositoryOptions]);
  const windowSections = React.useMemo((): readonly NewAppCodeWindowSection[] => [
    ...(repositoryOptions.length > 0
      ? [{ id: 'repositories', title: t('newApp.yourRepositories'), options: repositoryOptions }]
      : []),
    ...(projectOptions.length > 0
      ? [{ id: 'projects', title: t('newApp.yourProjects'), count: projectOptions.length, options: projectOptions }]
      : []),
  ], [projectOptions, repositoryOptions]);
  const value = pasted ? PASTED : props.checkoutSelected ? PROJECT_CHECKOUT : props.value;
  const choose = useEventCallback((id: string) => {
    if (id === PROJECT_CHECKOUT) props.onSelectCheckout?.();
    else if (id !== PASTED) props.onChange(withCode.find((project) => project.id === id) ?? null);
  });
  const showConnectGithubRow = props.showConnectGithub === true && props.onConnectGithub !== undefined && !pasted && !needle;
  const showCodeGroup = options.length > 0 || showConnectGithubRow || (needle && withCode.length > 0);
  return (
    <>
      {/* The search leads the step (lab f1src), on the same edge as the sections' rows beneath it. */}
      <ItemGroup testID="newApp.search" header="none" surface="none">
      <View style={styles.field}>
        {/* The app's one search field; a pasted or typed repository link is read as it lands (Enter reads it at once). */}
        <CompactSearchField
          testID="newApp.code.address"
          value={query}
          onChangeText={(text) => {
            setQuery(text);
            address.withdrawRefusal();
            address.resolveAsTyped(text);
          }}
          onSubmitEditing={() => {
            if (query.trim()) void address.resolve(query.trim());
          }}
          // The lab's sentence on wide; a phone's field holds the short one whole (QA #34, 320).
          placeholder={t(props.columns === 1 ? 'newApp.codeSearchPlaceholderShort' : 'newApp.codeSearchPlaceholder')}
          // Deploy an app opens on its search, where the person starts (PAGE-ACCEPT-176 R11-D10); a phone keeps
          // its keyboard down until the field is touched, as the describe step does.
          autoFocus={!devicePhone}
        />
        {reading ? <EmptyState testID="newApp.code.address.reading" layout="line" lineLoading title={reading} /> : null}
        {refusal ? (
          <ProjectSourceAddressRefusalRow
            testID="newApp.code.address.refusal"
            resolution={address.resolution}
            reason={refusal}
            machineName={() => askedMachine ?? ''}
            onRetry={query.trim() ? () => { void address.resolve(query.trim()); } : undefined}
          />
        ) : null}
      </View>
      </ItemGroup>
      {showCodeGroup ? (
    <ItemGroup surface="none" {...(windowed ? { header: 'none' as const } : { testID: 'newApp.code', title: t('newApp.yourCode') })}>
      <View style={styles.column}>
        {filterChips.length > 0 ? (
          <View testID="newApp.code.filters">
            <SelectionListFilterChips placement="inline" filters={filterChips} />
          </View>
        ) : null}
        {windowed && options.length > 0 ? (
          <NewAppCodeWindow
            sections={windowSections}
            value={value}
            onChange={choose}
            phone={props.columns === 1}
            accessibilityLabel={t('newApp.yourCode')}
          />
        ) : options.length > 0 ? (
          <HappierRadioChoiceList<string>
            presentation="rows"
            theme={pluginTheme}
            testIDPrefix="newApp.code"
            accessibilityLabel={t('newApp.yourCode')}
            value={value}
            onChange={choose}
            options={options}
          />
        ) : needle && withCode.length > 0 ? (
          <EmptyState testID="newApp.code.noMatch" layout="line" title={t('newApp.codeNoMatch')} />
        ) : null}
        {showConnectGithubRow ? (
          <View style={styles.stateRowContainer}>
            <HappierInlineStateRow
              testID="newApp.code.connectGithub"
              theme={pluginTheme}
              placement="list"
              leading={<Icon name="github-logo" size={ICON_SIZE.md} color={theme.colors.text.primary} />}
              title={t('newApp.connectGithubTitle')}
              subtitle={t('newApp.connectGithubHint')}
              action={{ label: t('newApp.connectGithub'), onPress: props.onConnectGithub!, variant: 'primary' }}
            />
          </View>
        ) : null}
      </View>
    </ItemGroup>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  column: { gap: theme.space.s8 },
  field: { paddingTop: theme.space.s8, gap: theme.space.s8 },
  stateRowContainer: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: theme.colors.border.divider,
    borderRadius: HAPPIER_CHOICE_ROW_METRICS.radiusPx,
    paddingVertical: HAPPIER_CHOICE_ROW_METRICS.paddingVerticalPx,
    paddingHorizontal: HAPPIER_CHOICE_ROW_METRICS.paddingHorizontalPx,
  },
}));
