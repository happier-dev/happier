import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PaneHeaderSlotProvider, PaneHeaderSlotScope } from '@/components/appShell/panes/paneHeaderSlot';
import { RIGHT_SIDEBAR_BUILTIN_TABS } from '@/components/appShell/rightSidebar/rightSidebarBuiltinTabs';
import { RightSidebarPaneHeader } from '@/components/appShell/rightSidebar/RightSidebarPaneHeader';
import { MachineCardsSpecimen } from '@/components/dev/machines/MachineCardsSpecimen';
import { MachineProcessesSpecimen } from '@/components/dev/machines/MachineProcessesSpecimen';
import { showProcessConfirmDialog } from '@/components/machines/processes/ProcessConfirmDialog';
import { SessionAboutResourcesItem } from '@/components/sessions/info/SessionAboutResources';
import { SessionResourcesBody, SessionResourcesUnreadPage } from '@/components/sessions/panes/resources/SessionResourcesView';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SidePaneBodyProvider } from '@/components/ui/lists/listPresentation';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import { t } from '@/text';

import {
  SESSION_ABOUT_SPECIMEN_STATES,
  SESSION_RESOURCES_SPECIMEN_SCENES,
  SPECIMEN_SESSION_ID,
  withSpecimenProcess,
} from './sessionResourcesSpecimenFixtures';

const RESOURCES_TAB = RIGHT_SIDEBAR_BUILTIN_TABS.filter(tab => tab.id === 'resources');
const noop = () => {};

/**
 * Dev-only: the Session Resources body over wire-shaped fixtures (labs r3, r3b). Desktop draws the details pane at
 * `paneWidth` with its real header band and the pane's body context, as the Session's right panel does; a phone draws
 * the pushed page. `machine-processes` draws the computer page's process rows, `machine-cards` Home's Processor, memory and vitals cards. `info-states` draws every value About's Resources row can say. Specimen frames, not acceptance frames.
 */
export function SessionResourcesSpecimen(props: Readonly<{ scene: string; paneWidth: number; phone: boolean }>) {
  const scene = SESSION_RESOURCES_SPECIMEN_SCENES[props.scene] ?? SESSION_RESOURCES_SPECIMEN_SCENES['tab-live']!;
  const [processRef, setProcessRef] = React.useState<string | null>(scene.processRef ?? null);
  // The daemon answers a drilled-in ref with that process's row (`withSpecimenProcess`), as the live store does.
  const detail = React.useMemo(() => withSpecimenProcess(scene.detail, processRef), [processRef, scene.detail]);
  // Kill tree's confirmation opens once a Machine's Action asks for it; a specimen has no Machine, so this scene asks.
  React.useEffect(() => {
    if (props.scene !== 'tab-killtree') return;
    void showProcessConfirmDialog({
      testID: 'machine-processes-kill-tree',
      title: t('machineProcesses.kill.treeTitle', { name: 'Card payment retries', count: 8 }),
      paragraphs: [t('machineProcesses.kill.treeBody')],
      facts: [
        { label: t('machineProcesses.kill.facts.using'), value: t('machineProcesses.kill.usingValue', { memory: '3.17 GiB', cpu: '14' }) },
        { label: t('machineProcesses.kill.facts.running'), value: t('machineProcesses.kill.runningSince', { time: '10:31', duration: '11m' }) },
        { label: t('machineProcesses.kill.facts.gentler'), value: t('machineProcesses.kill.treeGentler') },
      ],
      alternative: t('machineProcesses.kill.stopInstead'),
      confirmLabel: t('machineProcesses.kill.confirmTree', { count: 8 }),
    });
  }, [props.scene]);
  const body = props.scene === 'info-states' ? <AboutStates /> : scene.hostless ? (
    <SessionResourcesUnreadPage hostless onBack={noop} />
  ) : (
    <SessionResourcesBody serverId="specimen" machineId="specimen-machine" sessionId={SPECIMEN_SESSION_ID}
      presentation={props.phone ? 'page' : 'pane'} onBack={noop} messageStartsSession machineName={scene.machineName} homeDir="/home/mira" agentId="claude"
      memoryTotal={64 * 1024 ** 3} cores={32} detail={detail} failure={scene.failure} connection={scene.connection}
      active binding={null} onRetry={noop} processRef={processRef} onProcessRefChange={setProcessRef} />
  );
  if (props.scene === 'machine-processes') return <MachineProcessesSpecimen />;
  if (props.scene === 'machine-cards') return <MachineCardsSpecimen />;
  if (props.phone) return <View testID="session-resources-specimen" style={styles.phone}>{body}</View>;
  return (
    <View style={styles.canvas}>
      <View testID="session-resources-specimen" style={[styles.pane, { width: props.paneWidth }]}>
        <PaneHeaderSlotProvider>
          <RightSidebarPaneHeader tabs={RESOURCES_TAB} activeTabId="resources" onClose={noop} testID="session-rightpanel-header" />
          <SurfaceStateSizeProvider size="pane"><SidePaneBodyProvider>
            <PaneHeaderSlotScope slotKey="resources">
              <View style={styles.body}>{body}</View>
            </PaneHeaderSlotScope>
          </SidePaneBodyProvider></SurfaceStateSizeProvider>
        </PaneHeaderSlotProvider>
      </View>
    </View>
  );
}

/** About's Resources row in each state (lab r3b `info-states`), as Session Info lays its sections. */
function AboutStates() {
  return (
    <ItemList testID="session-resources-about-states">
      <SidePaneInspectorSections>
        <ItemGroup title={t('session.rightPanel.tabs.resources')}>
          {SESSION_ABOUT_SPECIMEN_STATES.map(state => (
            <View key={state.key} testID={`session-about-state-${state.key}`}>
              {state.resources ? (
                <SessionAboutResourcesItem resources={state.resources} machineName={state.machineName} onPress={noop} />
              ) : (
                <Item testID="session-info-resources" title={t('session.rightPanel.tabs.resources')}
                  detail={t('session.rightPanel.resources.notApplicable')} showChevron={false} />
              )}
            </View>
          ))}
        </ItemGroup>
      </SidePaneInspectorSections>
    </ItemList>
  );
}

const styles = StyleSheet.create(theme => ({
  canvas: { flex: 1, minHeight: 852, flexDirection: 'row', justifyContent: 'flex-end', backgroundColor: theme.colors.surface.base },
  pane: { height: 852, backgroundColor: theme.colors.surface.base },
  body: { flex: 1, minHeight: 0 },
  phone: { flex: 1, minHeight: 844 },
}));
