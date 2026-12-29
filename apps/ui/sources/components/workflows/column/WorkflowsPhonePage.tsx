import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { MainScreenHeader } from '@/components/navigation/shell/MainScreenHeader';
import type { WorkflowRunsPhoneChrome } from '../library/WorkflowRunsHome';
import type { PageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { CollectionSkeletonRows } from '@/components/ui/lists/collection/CollectionList';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { RetainedPanelSurface } from '@/components/ui/panels/RetainedPanelSurface';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { useWorkflowLibraryView } from '@/components/workflows/library/useWorkflowLibraryView';
import { useWorkflowLibrarySpaceHeader } from '@/components/workflows/library/useWorkflowLibrarySpaceHeader';
import { t } from '@/text';

import { WorkflowsColumnActions } from './WorkflowsColumnActions';
import { CollectionColumnsMenuTrigger } from '@/components/ui/lists/collection/CollectionColumnsMenu';
import { useCollectionDisplayOptions } from '@/components/ui/lists/collection/useCollectionDisplayOptions';
import { useWorkflowGroupTabs, WorkflowsViewRunSettings, WorkflowsViewSheetBody } from '../library/WorkflowsViewMenu';
import { useWorkflowLibraryRowExtensions } from '../library/useWorkflowListExtensions';
import { workflowRowDetailChoices } from '../library/workflowLibraryCells';
import {
  WorkflowsColumnLibraryContext,
  type WorkflowsColumnLentLibrary,
} from './workflowsColumnCreation';

const LazyWorkflowRunsHome = retryableLazy(() =>
  import('../library/WorkflowRunsHome').then((m) => ({ default: m.WorkflowRunsHome })),
);
const LazyWorkflowsEventsBody = retryableLazy(() =>
  import('../events/WorkflowsColumnEvents').then((m) => ({ default: m.WorkflowsColumnEventsPage })),
);

export type WorkflowsColumnView = 'definitions' | 'runs' | 'events';

type WorkflowsPhonePageProps = Readonly<{
  view: WorkflowsColumnView;
  onSelectView: (view: WorkflowsColumnView) => void;
  ownsCreation: boolean;
  phone: boolean;
  definitionsContent: React.ReactNode;
  pageHeader: React.ReactNode;
  /** Whether the Runs page owns its title: beside the shell column, where no Workflows head sits above it. */
  runsTitled: boolean;
}>;

/**
 * Workflows as a phone's main screen (owner 11-11): the shell's Home line, then the main-screen head — the library's
 * space as the title ("All workflows ⌄", its spaces and filters), the magnifier that opens the library search, the
 * "⋯" and the "+" whose menu the bar's "+" opens too — with the Definitions | Runs switch and the spaces right under
 * it. The home below reads the same library controller, so it adds no second scope line or search.
 * One component and one subtree for every viewport class: a crossing changes only the head and the Runs and Events
 * bodies, so the Definitions body keeps its mounted library and its collection draft.
 */
export const WorkflowsPhonePage = React.memo(function WorkflowsPhonePage(props: WorkflowsPhonePageProps) {
  const { phone } = props;
  const presented = useLayoutPresentationActive();
  const definitions = props.view === 'definitions';
  const display = useCollectionDisplayOptions('workflow', phone);
  // The phone head lends its one controller to the home; beside the wider chrome the home owns its own, and this
  // instance is disabled, so no second controller reads.
  const libraryView = useWorkflowLibraryView(presented && definitions && phone, phone, {
    enabled: phone,
    projectGrouping: display.groupBy === 'project',
  });
  const lent = React.useMemo<WorkflowsColumnLentLibrary | null>(
    () => (phone ? { libraryView } : null),
    [phone, libraryView],
  );
  const eventsShown = props.view === 'events';
  const hasShownEventsRef = React.useRef(eventsShown);
  if (eventsShown) hasShownEventsRef.current = true;
  const [eventsHead, setEventsHead] = React.useState<React.ReactNode>(null);
  // Runs read the one `workflowRun` collection (scene 8 D2): its space is the title, its search and filters the head's.
  const runsShown = props.view === 'runs';
  const hasShownRunsRef = React.useRef(runsShown);
  if (runsShown) hasShownRunsRef.current = true;
  const [runsChrome, setRunsChrome] = React.useState<WorkflowRunsPhoneChrome | null>(null);
  return (
    <View testID="workflows-column" style={styles.column}>
      {phone
        ? <WorkflowsPhoneHead view={props.view} onSelectView={props.onSelectView} ownsCreation={props.ownsCreation}
            libraryView={libraryView} display={display} runsChrome={runsChrome} eventsHead={eventsHead} />
        : props.pageHeader}
      {/* Both views stay built once shown and the switch only presents one: a switch never rebuilds a list. */}
      <RetainedPanelSurface isActive={definitions} hiddenMode="activity" testID="workflows-column:definitions">
        <WorkflowsColumnLibraryContext.Provider value={lent}>
          {props.definitionsContent}
        </WorkflowsColumnLibraryContext.Provider>
      </RetainedPanelSurface>
      {/* Runs are a page: the page list's rows and group labels, as the index (UI refinements 21:44Z, item 4). */}
      <RetainedPanelSurface isActive={runsShown} hiddenMode="activity" testID="workflows-column:runs">
        {hasShownRunsRef.current ? (
          <React.Suspense fallback={<CollectionSkeletonRows count={3} />}>
            <LazyWorkflowRunsHome active={runsShown} titled={props.runsTitled} onChrome={phone ? setRunsChrome : undefined} />
          </React.Suspense>
        ) : null}
      </RetainedPanelSurface>
      <RetainedPanelSurface isActive={eventsShown} hiddenMode="activity" testID="workflows-column:events">
        {hasShownEventsRef.current ? (
          <React.Suspense fallback={<CollectionSkeletonRows count={3} />}>
            <LazyWorkflowsEventsBody active={eventsShown} onHead={phone ? setEventsHead : undefined} />
          </React.Suspense>
        ) : null}
      </RetainedPanelSurface>
    </View>
  );
});

/** The phone's main-screen head. Its hooks run only while the phone chrome is the page's head. */
const WorkflowsPhoneHead = React.memo(function WorkflowsPhoneHead(props: Readonly<{
  view: WorkflowsColumnView;
  onSelectView: (view: WorkflowsColumnView) => void;
  ownsCreation: boolean;
  libraryView: WorkflowsColumnLentLibrary['libraryView'];
  display: ReturnType<typeof useCollectionDisplayOptions>;
  runsChrome: WorkflowRunsPhoneChrome | null;
  eventsHead: React.ReactNode;
}>) {
  const { libraryView, display, runsChrome } = props;
  const definitions = props.view === 'definitions';
  const runsShown = props.view === 'runs';
  const eventsShown = props.view === 'events';
  const spaceHeader = useWorkflowLibrarySpaceHeader(
    libraryView,
    'workflows-column-space',
  );
  const workflowGroupTabs = useWorkflowGroupTabs();
  const createSection = libraryView.workflowSections.create;
  // The same Row details the page and the sidebar offer: the built-ins, then the plugin details the list admits.
  const extensions = useWorkflowLibraryRowExtensions();
  const sheetRows = React.useMemo(() => ({
    lines: display.lines, onLines: display.setLines, details: workflowRowDetailChoices(display.details, extensions.details),
    onDetail: display.setDetail, onNewSection: createSection,
  }), [createSection, display.details, display.lines, display.setDetail, display.setLines, extensions.details]);
  const safeAreaTop = useChromeSafeAreaInsets().top;
  const openAddRef = React.useRef<(() => void) | null>(null);
  const addLabel = t('workflows.destination.addAccessibility');
  const create = React.useMemo<PageCreateAction | null>(
    () =>
      props.ownsCreation
        ? {
            label: addLabel,
            testID: 'workflows-add',
            onPress: () => openAddRef.current?.(),
          }
        : null,
    [addLabel, props.ownsCreation],
  );
  const { setSearchQuery } = libraryView;
  const runsSearch = runsChrome?.search ?? null;
  const search = React.useMemo(
    () =>
      definitions
        ? {
            value: libraryView.searchQuery,
            onChangeText: setSearchQuery,
            placeholder: t('workflows.destination.searchPlaceholder'),
            testID: 'workflows-search',
            // The space's conditions end the field, as on My work; the title's menu also opens them.
            trailing: spaceHeader.filterButton,
          }
        : runsShown
          ? runsSearch
          : null,
    [definitions, libraryView.searchQuery, setSearchQuery, spaceHeader.filterButton, runsShown, runsSearch],
  );
  return (
    <View
      testID="workflows-column:header"
      style={{ paddingTop: safeAreaTop }}
    >
      <MainScreenHeader
        testID="workflows-header"
        title={t('workflows.title')}
        titleControl={definitions ? spaceHeader.titleControl : runsShown ? runsChrome?.titleControl : undefined}
        search={search}
        actions={
          <>
            {/* The phone's View sheet (scene 8): Filters first, then the same options as the wide View menu. */}
            {definitions ? (
              <CollectionColumnsMenuTrigger testID="workflows-phone:view" iconName="sliders-horizontal" phoneSheet
                label={t('workflows.destination.columns.view')}>
                {closeMenu => <WorkflowsViewSheetBody onFilters={spaceHeader.openFilters} groupTabs={workflowGroupTabs} groupBy={display.groupBy}
                  onGroupBy={display.setGroupBy} rows={sheetRows} testIDPrefix="workflows-phone:view">
                  <WorkflowsViewRunSettings testID="workflows-phone:view:settings" phone closeMenu={closeMenu} />
                </WorkflowsViewSheetBody>}
              </CollectionColumnsMenuTrigger>
            ) : runsShown ? (runsChrome?.viewMenu ?? null) : null}
            <WorkflowsColumnActions
              canCreate={props.ownsCreation}
              addOpenerRef={openAddRef}
              barOwnsAdd
            />
          </>
        }
        create={create}
        createTrigger={null}
        band={
          <>
            <SegmentedTabBar<WorkflowsColumnView>
              testIDPrefix="workflows-column:view"
              accessibilityLabel={t('workflows.tabsAccessibility.savedRuns')}
              tabs={[
                { id: 'definitions', label: t('workflows.title') },
                { id: 'runs', label: t('workflows.tabs.runs') },
                { id: 'events', label: t('workflows.tabs.events') },
              ]}
              activeTabId={props.view}
              onSelectTab={props.onSelectView}
              segmentSizing="equal"
            />
            {definitions ? spaceHeader.strip : null}
            {runsShown ? (runsChrome?.strip ?? null) : null}
            {eventsShown ? props.eventsHead : null}
          </>
        }
        conditions={definitions ? spaceHeader.conditionRow : runsShown ? (runsChrome?.conditionRow ?? null) : null}
      />
      {spaceHeader.overlays}
      {runsShown ? (runsChrome?.overlays ?? null) : null}
    </View>
  );
});

const styles = StyleSheet.create(() => ({
  column: { flex: 1, minHeight: 0 },
}));
