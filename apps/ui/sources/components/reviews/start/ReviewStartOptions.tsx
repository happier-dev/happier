import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { Switch } from '@/components/ui/forms/Switch';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import type { ReviewWalkthroughPlan } from '@/sync/domains/reviews/reviewWalkthroughPlan';
import { t } from '@/text';

import { ReviewLabel } from '../ReviewLabel';

import { ReviewCostConsentRows, type ReviewStartCostConsent } from './ReviewCostConsentRows';
export type { ReviewStartCostConsent } from './ReviewCostConsentRows';

export type ReviewStartOptionsProps = Readonly<{
  then: 'report' | 'fix';
  /** Null when no Session can take the fixes: the report is then the only outcome, so nothing is asked. */
  onThenChange: ((then: 'report' | 'fix') => void) | null;
  walkthrough: boolean;
  onWalkthroughChange: (walkthrough: boolean) => void;
  /**
   * Who writes the walkthrough, from the host's walkthrough plan: asked in Advanced whenever Walk me through it is
   * on, whatever the roster (U8 R3 E2).
   */
  narrator?: Readonly<{ plan: ReviewWalkthroughPlan; onSelect: (engineId: string) => void }> | null;
  /** The host's keys and accounts control (Secret / Team credential selection). */
  credentials?: React.ReactNode;
  costs: readonly ReviewStartCostConsent[];
  disabled?: boolean;
  onSaveAsWorkflow?: () => void;
  /** The host's own setting (report back to the Session) and the name the folded Advanced gives it. */
  more?: Readonly<{ label: string; content: React.ReactNode }> | null;
  /** Shared with: the Team audience the new Review gets (lab `teams-start`), after Then. */
  audience?: React.ReactNode;
}>;

/**
 * Everything the start sheet asks once for the whole review, after its steps (Reviews lab rounds 6–12):
 * Then, Walk me through it and Advanced stay in the scroll body; Advanced names its contents while folded and
 * holds the narrator, keys and accounts and any engine estimate. A paid engine's consent follows as its own row.
 */
export function ReviewStartOptions(props: ReviewStartOptionsProps) {
  const [advanced, setAdvanced] = React.useState(false);
  const thenOptions = React.useMemo(
    () => [
      { id: 'report' as const, label: t('reviewWalkthrough.start.reportOnly') },
      { id: 'fix' as const, label: t('reviewWalkthrough.start.fixInSession') },
    ],
    [],
  );
  const costs = props.costs;
  const narratorAsked = props.walkthrough ? props.narrator?.plan.narrator ?? null : null;
  // The folded row names what stands inside it, and there is no row while nothing does.
  const contents = [
    narratorAsked ? t('reviewWalkthrough.dialog.narrator') : null,
    props.credentials ? t('reviewWalkthrough.start.keysAndAccounts') : null,
    props.more?.label ?? null,
    props.onSaveAsWorkflow ? t('workflows.run.saveAsWorkflow') : null,
    costs.length > 0 ? t('reviewWalkthrough.start.costEstimate') : null,
  ].filter(value => value !== null);
  const onThenChange = props.onThenChange;
  const commands = useCurrentUiContextLocalCommands(props.disabled ? [] : [...(onThenChange ? [{
    key: 'review.start.then',
    title: t('reviewWalkthrough.start.then'),
    description: 'review.start.then — Choose what follows the Review with {value: "report" | "fix"}.',
    invoke: (input: PluginUiJsonValueV1 | undefined) => {
      if (!isJsonObject(input)) return false;
      const option = thenOptions.find(option => option.id === input.value);
      if (!option) return false;
      onThenChange(option.id);
    },
  }] : []), {
    key: 'review.start.walkthrough',
    title: t('reviewWalkthrough.start.walkMeThrough'),
    description: 'review.start.walkthrough — Request a walkthrough with {value: boolean}.',
    invoke: input => {
      if (!isJsonObject(input) || typeof input.value !== 'boolean') return false;
      props.onWalkthroughChange(input.value);
    },
  }, ...(props.walkthrough && props.narrator?.plan.narrator ? [{
    key: 'review.start.narrator',
    title: t('reviewWalkthrough.dialog.narrator'),
    description: 'review.start.narrator — Choose a walkthrough narrator with {engineId: string} from review.engines.list.',
    invoke: (input: PluginUiJsonValueV1 | undefined) => {
      if (!isJsonObject(input) || typeof input.engineId !== 'string') return false;
      const narrator = props.narrator;
      const engine = narrator?.plan.narrator?.candidates.find(engine => engine.engineId === input.engineId);
      if (!engine || !narrator) return false;
      narrator.onSelect(engine.engineId);
    },
  }] : [])], { unbound: 'local' });
  return (
    <HappierBodyEdgeContext.Provider value>
    <View testID="review-start-options">
      {onThenChange ? <SegmentedChoiceItem
        testID="review-start-then"
        testIDPrefix="review-start-then"
        title={
          <ReviewLabel>
            {t('reviewWalkthrough.start.then')}
          </ReviewLabel>
        }
        accessibilityLabel={t('reviewWalkthrough.start.then')}
        options={thenOptions}
        value={props.then}
        onChange={value => { void commands.invoke('review.start.then', { value }); }}
        disabled={props.disabled}
        compact
      /> : null}
      {props.audience}
      <Item
        testID="review-start-walkthrough"
        title={
          <ReviewLabel>
            {t('reviewWalkthrough.start.walkMeThrough')}
          </ReviewLabel>
        }
        accessibilityLabel={t('reviewWalkthrough.start.walkMeThrough')}
        subtitle={t('reviewWalkthrough.start.walkMeThroughLine')}
        accessibilityRole="switch"
        accessibilityChecked={props.walkthrough}
        onPress={() => { void commands.invoke('review.start.walkthrough', { value: !props.walkthrough }); }}
        disabled={props.disabled}
        showChevron={false}
        rightElement={
          <Switch
            value={props.walkthrough}
            onValueChange={value => { void commands.invoke('review.start.walkthrough', { value }); }}
            disabled={props.disabled}
          />
        }
      />
      {contents.length > 0 ? <ExpandableItem
        testID="review-start-advanced"
        expanded={advanced}
        onExpandedChange={setAdvanced}
        showDivider={false}
        bodyStyle={styles.advanced}
        header={({ headerProps, expanded }) => (
          <Item
            {...headerProps}
            testID="review-start-advanced:header"
            title={
              <ReviewLabel>
                {t('reviewWalkthrough.start.advanced')}
              </ReviewLabel>
            }
            accessibilityLabel={t('reviewWalkthrough.start.advanced')}
            detail={expanded ? undefined : contents.join(' · ')}
          />
        )}
      >
        {narratorAsked && props.narrator ? (
          <ReviewStartNarratorRow narrator={narratorAsked} selected={props.narrator.plan.selected}
            onSelect={engineId => { void commands.invoke('review.start.narrator', { engineId }); }} disabled={props.disabled} />
        ) : null}
        {props.credentials ? (
          <Item
            title={t('reviewWalkthrough.start.keysAndAccounts')}
            mode="info"
            showChevron={false}
            accessoryLayout="adaptive"
            rightElement={props.credentials}
          />
        ) : null}
        {props.more?.content}
        {props.onSaveAsWorkflow ? <Item
          testID="review-start-save-as-workflow"
          title={t('workflows.run.saveAsWorkflow')}
          onPress={props.onSaveAsWorkflow}
          disabled={props.disabled}
        /> : null}
        {costs.map(cost => (
          <Item
            key={cost.id}
            title={cost.estimate ? t('reviewWalkthrough.start.costEstimate') : cost.title}
            mode="info"
            showChevron={false}
            detail={[cost.engine, cost.estimate ?? cost.description].filter(Boolean).join(' · ')}
          />
        ))}
      </ExpandableItem> : null}
      <ReviewCostConsentRows costs={costs} disabled={props.disabled} />
    </View>
    </HappierBodyEdgeContext.Provider>
  );
}

/** Advanced › Narrator (lab `start-sheet`): a field select over the engines that can write a walkthrough. */
function ReviewStartNarratorRow(props: Readonly<{ narrator: NonNullable<ReviewWalkthroughPlan['narrator']>;
  selected: ReviewWalkthroughPlan['selected']; onSelect: (engineId: string) => void; disabled?: boolean }>) {
  const { narrator } = props;
  const items = React.useMemo(() => narrator.candidates.map(engine => ({ id: engine.engineId, title: engine.label,
    ...(engine.description ? { subtitle: engine.description } : {}) })), [narrator.candidates]);
  // Why a narrator is needed; a reviewer that writes its own needs no line.
  const why = narrator.candidates.length === 0 ? t('reviewWalkthrough.dialog.noNarrator')
    : narrator.reason === 'several' ? t('reviewWalkthrough.dialog.narratorSeveral', { count: props.selected.length })
    : narrator.reason === 'findings_only'
      ? t('reviewWalkthrough.dialog.narratorFindingsOnly', { engine: props.selected[0]?.label ?? '' }) : undefined;
  return (
    <Item
      testID="review-start-narrator-row"
      title={t('reviewWalkthrough.dialog.narrator')}
      subtitle={why}
      mode="info"
      showChevron={false}
      accessoryLayout="adaptive"
      rightElement={items.length > 0 ? (
        <ValueFieldSelect
          testID="review-start-narrator"
          label={t('reviewWalkthrough.dialog.narrator')}
          items={items}
          selectedId={narrator.engineId}
          placeholder={t('reviewWalkthrough.dialog.chooseNarrator')}
          onSelect={props.onSelect}
          disabled={props.disabled}
          compact
        />
      ) : undefined}
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  advanced: { paddingBottom: theme.space.s8 },
}));
