import * as React from 'react';
import { useWindowDimensions, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierAutomationsSection } from '@happier-dev/plugin-ui/presentation';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';
import type { ReviewHabitTesterV1 } from '@happier-dev/protocol/reviews/reviewStart';

import { readReviewHabitTestingStep, type ReviewHabitCadence, type ReviewHabitTesting } from '@/components/reviews/habit/reviewHabit';
import { ReviewHabitControl } from '@/components/reviews/habit/ReviewHabitSetup';
import { ReviewHabitTesterSetup, ReviewHabitTestingRow } from '@/components/reviews/habit/ReviewHabitTesting';
import { SessionAutomationsPaneContent } from '@/components/sessions/panes/SessionAutomationsPane';
import { ItemList } from '@/components/ui/lists/ItemList';
import { SidePaneBodyProvider } from '@/components/ui/lists/listPresentation';
import { SUBJECT_TRIGGERS_SECTION_BINDINGS } from '@/components/workflows/triggers/SubjectTriggersSection';
import type { AccountTriggerRow } from '@/components/workflows/triggers/accountTriggerRows';
import { createAnsweredMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { getStorage } from '@/sync/domains/state/storageStore';
import { useActiveServerAccountScopeLifetime, useMachineListForServer } from '@/sync/store/hooks';
import { t } from '@/text';

const STATES = ['on', 'off', 'no-app', 'choosing', 'no-habit'] as const;
type State = (typeof STATES)[number];
export const isReviewHabitSpecimenState = (value: unknown): value is State => STATES.some(state => state === value);

const noop = () => undefined;
const PLACE = { machineId: 'dev-review-habit-machine', directory: '/work/ledger' };
const agent = (presetId: string, presetName: string) => ({ kind: 'agent', choice: { kind: 'preset', presetId, presetName },
  placement: { executionTarget: { serverId: 'dev-review-habit', machineId: PLACE.machineId },
    directory: { kind: 'path', path: PLACE.directory } } }) satisfies AuthoredExecutableParticipantSelectionV1 & ReviewHabitTesterV1;
const REVIEWERS = [agent('dev-reviewer', 'Claude')];
const TESTING: ReviewHabitTesting = { testers: [agent('dev-tester', 'QA')], tryIt: { app: { url: 'http://localhost:5173/' },
  targets: [{ targetId: 'laptop', kind: 'browser', viewport: { width: 1280, height: 800 } }] } };
const NO_APP: ReviewHabitTesting = { ...TESTING, tryIt: { targets: TESTING.tryIt.targets } };

function habitRow(cadence: ReviewHabitCadence): AccountTriggerRow {
  return { automationId: 'dev-review-habit', triggerId: null, title: '', glyph: 'check-square', subtitle: '', off: false,
    attachment: { summary: { kind: 'sessionLifecycle', events: [cadence === 'eachCommit' ? 'turnCommitted' : 'parentTurnCompleted'] } },
  } as unknown as AccountTriggerRow; // Only the summary is read here; the control never opens this row.
}

/** The habit's own components over local state, inside the section Session Info draws them in (lab qa-1216 `session:habit`). */
export function ReviewHabitSpecimen({ state }: Readonly<{ state: State }>) {
  const lifetime = useActiveServerAccountScopeLifetime();
  const [cadence, setCadence] = React.useState<'off' | ReviewHabitCadence>(state === 'no-habit' ? 'off' : 'eachTurn');
  const [testing, setTesting] = React.useState<ReviewHabitTesting | null>(state === 'on' || state === 'choosing' ? TESTING : state === 'no-app' ? NO_APP : null);
  const [choosing, setChoosing] = React.useState(state === 'choosing');
  const [step, setStep] = React.useState(() => readReviewHabitTestingStep(TESTING));
  const serverId = lifetime?.scope.serverId;
  const placed = useMachineListForServer(serverId ?? '', serverId !== undefined)?.some(entry => entry.id === PLACE.machineId) ?? false;
  // Choosing a tester needs a Machine; this one exists on this page only. A Machine list read replaces the whole list, so it is put back then.
  React.useEffect(() => {
    if (!serverId || placed) return;
    getStorage().setState(current => ({ machineListByServerId: { ...current.machineListByServerId, [serverId]: [
      ...(current.machineListByServerId[serverId] ?? []), createAnsweredMachineFixture({ id: PLACE.machineId, active: true, activeAt: Date.now() })] } }));
  }, [serverId, placed]);
  React.useEffect(() => () => {
    if (serverId) getStorage().setState(current => ({ machineListByServerId: { ...current.machineListByServerId, [serverId]:
      (current.machineListByServerId[serverId] ?? []).filter(entry => entry.id !== PLACE.machineId) } }));
  }, [serverId]);
  const on = cadence !== 'off' && testing !== null;
  const { width } = useWindowDimensions();
  const docked = width >= 768;
  const section = (
      <HappierAutomationsSection bindings={SUBJECT_TRIGGERS_SECTION_BINDINGS} page testID="review-habit-specimen"
        title={t('workflows.triggers.section.title')} description={t('workflows.triggers.section.info')}
        controls={{ automateLabel: t('workflows.triggers.section.automate'), linkLabel: t('workflows.triggers.section.link'),
          link: { kind: 'offered', expanded: false, onPress: noop }, addAnchor: noop, linkAnchor: noop, onAutomate: noop }}
        rows={null}
        leading={<View><ReviewHabitControl status="ready" row={cadence === 'off' ? null : habitRow(cadence)} reviewers={REVIEWERS} serverId={null}
          pending={false} setup={null} onChange={(_row, next) => setCadence(next)} onSetUp={setCadence} onOpenReviewers={noop}
          testing={<ReviewHabitTestingRow on={on} disabled={false} testing={testing} serverId={null}
            onToggle={next => { setTesting(next ? TESTING : null); if (next && cadence === 'off') setCadence('eachTurn'); }}
            onOpenTesters={() => setChoosing(true)}
            setup={choosing && lifetime ? <ReviewHabitTesterSetup accountLifetime={lifetime} consumerSessionId="dev-review-habit" place={PLACE}
              step={step} onStepChange={setStep} saving={false} onCancel={() => setChoosing(false)}
              onSave={next => { setTesting(next); setChoosing(false); }} /> : null} />} /></View>} />
  );
  // The Session's docked Automations pane, or a phone's own page.
  return <View style={styles.page}><View style={docked ? styles.pane : styles.phone}>
    {docked ? <SidePaneBodyProvider><SessionAutomationsPaneContent summary={null}>{section}</SessionAutomationsPaneContent></SidePaneBodyProvider>
      : <ItemList>{section}</ItemList>}
  </View></View>;
}

const styles = StyleSheet.create((theme) => ({
  page: { flex: 1, alignItems: 'flex-end', backgroundColor: theme.colors.surface.base },
  pane: { flex: 1, width: 480, paddingTop: theme.space.s16, borderStartWidth: 1, borderColor: theme.colors.border.subtle },
  phone: { flex: 1, width: '100%' },
}));
