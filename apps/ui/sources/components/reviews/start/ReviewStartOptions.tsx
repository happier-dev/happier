import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext, HappierRadioMark } from '@happier-dev/plugin-ui/presentation';
import type { ExecutionRunProfileEstimate } from '@happier-dev/protocol/plugins/contributions/executionRunProfiles';
import { isJsonObject } from '@happier-dev/protocol/json/strictJsonValue';
import type { PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText, FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Switch } from '@/components/ui/forms/Switch';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Text } from '@/components/ui/text/Text';
import type { ReviewWalkthroughPlan } from '@/sync/domains/reviews/reviewWalkthroughPlan';
import { t } from '@/text';

import { ReviewLabel } from '../ReviewLabel';

export type ReviewStartCount = Readonly<{
  id: string;
  engine: string;
  requestKey: string;
  run: (signal: AbortSignal) => Promise<ExecutionRunProfileEstimate>;
}>;

export type ReviewStartThen = 'report' | 'fix' | 'improve';

export type ReviewStartOptionsProps = Readonly<{
  then: ReviewStartThen;
  /** Null when no Session can take the fixes: the report is then the only outcome, so nothing is asked. */
  onThenChange: ((then: ReviewStartThen) => void) | null;
  /** Fixing and reviewing again needs a reviewer that works by itself: people are asked once. */
  improvable?: boolean;
  walkthrough: boolean;
  /** How many times Improve goes round: what stands here is what Start uses. Without `onChange` a start is under way and it only reads. */
  automaticFixRounds?: Readonly<{ text: string; noLimit: boolean; invalid: boolean; onChange?: (text: string) => void }>;
  /** Null when what this start returns has no place for a walkthrough, so nothing is asked. */
  onWalkthroughChange: ((walkthrough: boolean) => void) | null;
  /**
   * Who writes the walkthrough, from the host's walkthrough plan: asked in Advanced whenever Walk me through it is
   * on, whatever the roster (U8 R3 E2). While no engine can write it, the choice says it is left out instead.
   */
  narrator?: Readonly<{ plan: ReviewWalkthroughPlan; onSelect: (engineId: string) => void }> | null;
  /** The host's keys and accounts control (Secret / Team credential selection). */
  credentials?: React.ReactNode;
  counts?: readonly ReviewStartCount[];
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
 * holds the narrator, keys and accounts and an engine's own count of what it would read.
 */
export function ReviewStartOptions(props: ReviewStartOptionsProps) {
  const { theme } = useUnistyles();
  const radioTheme = usePluginUiTheme(theme);
  const [advanced, setAdvanced] = React.useState(false);
  const thenOptions = React.useMemo(
    () => [
      { id: 'report' as const, label: t('reviewImprove.report'), line: t('reviewImprove.reportLine') },
      { id: 'fix' as const, label: t('reviewImprove.fix'), line: t('reviewImprove.fixLine') },
      ...(props.improvable ? [{ id: 'improve' as const, label: t('reviewImprove.improve'), line: t('reviewImprove.improveLine') }] : []),
    ],
    [props.improvable],
  );
  const onWalkthroughChange = props.onWalkthroughChange;
  const narratorPlan = props.walkthrough && onWalkthroughChange ? props.narrator?.plan ?? null : null;
  const walkthroughLeftOut = narratorPlan?.narrator != null && !narratorPlan.walkthrough;
  const narratorAsked = narratorPlan?.narrator?.candidates.length ? narratorPlan.narrator : null;
  // The folded row names what stands inside it, and there is no row while nothing does.
  const contents = [
    narratorAsked ? t('reviewWalkthrough.dialog.narrator') : null,
    props.credentials ? t('reviewWalkthrough.start.keysAndAccounts') : null,
    props.more?.label ?? null,
    props.onSaveAsWorkflow ? t('workflows.run.saveAsWorkflow') : null,
    props.counts?.length ? t('reviewWalkthrough.start.countFiles') : null,
  ].filter(value => value !== null);
  const onThenChange = props.onThenChange;
  const fixRounds = props.then === 'improve' && onThenChange ? props.automaticFixRounds : undefined;
  const commands = useCurrentUiContextLocalCommands(props.disabled ? [] : [...(onThenChange ? [{
    key: 'review.start.then',
    title: t('reviewWalkthrough.start.then'),
    description: `review.start.then — Choose what follows the Review with {value: ${thenOptions.map(option => `"${option.id}"`).join(' | ')}}.`,
    invoke: (input: PluginUiJsonValueV1 | undefined) => {
      if (!isJsonObject(input)) return false;
      const option = thenOptions.find(option => option.id === input.value);
      if (!option) return false;
      onThenChange(option.id);
    },
  }] : []), ...(onWalkthroughChange ? [{
    key: 'review.start.walkthrough',
    title: t('reviewWalkthrough.start.walkMeThrough'),
    description: 'review.start.walkthrough — Request a walkthrough with {value: boolean}.',
    invoke: (input: PluginUiJsonValueV1 | undefined) => {
      if (!isJsonObject(input) || typeof input.value !== 'boolean') return false;
      onWalkthroughChange(input.value);
    },
  }] : []), ...(narratorAsked ? [{
    key: 'review.start.narrator',
    title: t('reviewWalkthrough.dialog.narrator'),
    description: 'review.start.narrator — Choose a walkthrough narrator with {engineId: string} from review.engines.list.',
    invoke: (input: PluginUiJsonValueV1 | undefined) => {
      if (!isJsonObject(input) || typeof input.engineId !== 'string') return false;
      const narrator = props.narrator;
      const engine = narratorAsked.candidates.find(engine => engine.engineId === input.engineId);
      if (!engine || !narrator) return false;
      narrator.onSelect(engine.engineId);
    },
  }] : [])], { unbound: 'local' });
  return (
    <HappierBodyEdgeContext.Provider value>
    <View testID="review-start-options">
      {onThenChange ? <>
        <Item mode="info" title={<ReviewLabel>{t('reviewWalkthrough.start.then')}</ReviewLabel>}
          accessibilityLabel={t('reviewWalkthrough.start.then')} showChevron={false} showDivider={false} />
        {/* The choices stand on the sheet's edge, with its other rows; the mark alone says which one is chosen. */}
        <ListPresentationProvider value="grouped" pageInsets="contained">
          <ItemGroup testID="review-start-then" header="none" surface="none" accessibilityRole="radiogroup"
            accessibilityLabel={t('reviewWalkthrough.start.then')}>
            {thenOptions.map((option, index) => <Item key={option.id} testID={`review-start-then:${option.id}`}
              title={option.label} subtitle={option.line} subtitleLines={0} showChevron={false} showDivider={false}
              icon={<HappierRadioMark selected={props.then === option.id} disabled={props.disabled} theme={radioTheme} />}
              accessibilityRole="radio" accessibilityChecked={props.then === option.id} itemGroupRadioIndex={index} selected={props.then === option.id} selectedFill={false}
              bottomElement={option.id === 'improve' && fixRounds ? <ReviewStartFixRounds rounds={fixRounds} disabled={props.disabled} /> : undefined}
              bottomElementInset="text" bottomElementOutsidePressable
              disabled={props.disabled} onPress={() => { void commands.invoke('review.start.then', { value: option.id }); }} />)}
          </ItemGroup>
        </ListPresentationProvider>
      </> : null}
      {props.audience}
      {onWalkthroughChange ? <Item
        testID="review-start-walkthrough"
        title={
          <ReviewLabel>
            {t('reviewWalkthrough.start.walkMeThrough')}
          </ReviewLabel>
        }
        accessibilityLabel={t('reviewWalkthrough.start.walkMeThrough')}
        subtitle={walkthroughLeftOut ? t('reviewWalkthrough.dialog.noNarrator') : t('reviewWalkthrough.start.walkMeThroughLine')}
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
      /> : null}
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
        {props.counts?.map(count => <ReviewStartCountRow key={count.id} count={count} disabled={props.disabled} />)}
      </ExpandableItem> : null}
    </View>
    </HappierBodyEdgeContext.Provider>
  );
}

/** How many times it fixes and reviews again, under the choice it belongs to and on that choice's own text edge. */
function ReviewStartFixRounds({ rounds, disabled }: Readonly<{ rounds: NonNullable<ReviewStartOptionsProps['automaticFixRounds']>; disabled?: boolean }>) {
  const label = t('reviewImprove.improveTimes');
  const refusal = rounds.invalid ? t('workflows.editor.wholeNumberRequired') : undefined;
  return <View style={styles.fixRounds}>
    <View style={styles.fixRoundsLine}>
      <Text variant="body" style={styles.fixRoundsLabel}>{label}</Text>
      <FieldTextInput testID="review-start-automatic-fix-rounds" accessibilityLabel={`${label}, ${t('reviewImprove.improve')}`}
        value={rounds.text} onChangeText={text => rounds.onChange?.(text)} editable={!disabled && rounds.onChange !== undefined} inputMode="numeric" style={styles.fixRoundsField}
        placeholder={rounds.noLimit ? t('planSurface.noLimit') : undefined}
        placeholderIsValue invalid={rounds.invalid} accessibilityHint={refusal} />
    </View>
    {refusal === undefined ? null : <FieldErrorText testID="review-start-automatic-fix-rounds.error">{refusal}</FieldErrorText>}
  </View>;
}

function ReviewStartCountRow({ count, disabled }: Readonly<{ count: ReviewStartCount; disabled?: boolean }>) {
  const request = React.useRef<AbortController | null>(null);
  const [detail, setDetail] = React.useState<ExecutionRunProfileEstimate | 'running' | 'stopped' | { error: string } | null>(null);
  const run = React.useRef(count.run);
  run.current = count.run;
  React.useEffect(() => {
    setDetail(null);
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [count.requestKey]);

  const press = async () => {
    if (request.current) {
      request.current.abort();
      request.current = null;
      setDetail('stopped');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setDetail('running');
    try {
      const result = await run.current(controller.signal);
      if (!controller.signal.aborted) setDetail(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        setDetail({ error: error instanceof Error && error.message.trim() ? error.message : t('reviewWalkthrough.start.countFailed') });
      }
    } finally {
      if (request.current === controller) request.current = null;
    }
  };

  const subtitle = detail === 'stopped' ? t('reviewWalkthrough.start.countStopped')
    : detail && detail !== 'running' ? 'error' in detail ? detail.error : t(detail.unit === 'files' ? 'reviewWalkthrough.start.countedFiles' : 'reviewWalkthrough.start.countedSlices',
        { count: detail.count }) : undefined;
  return <Item title={count.engine} subtitle={subtitle} subtitleLines={0} mode="info" showChevron={false} accessoryLayout="adaptive"
    rightElement={<RoundButton testID={`review-start-count:${count.id}`} size="small" display="secondary"
      title={t(detail === 'running' ? 'reviewWalkthrough.start.stopCount' : 'reviewWalkthrough.start.countFiles')}
      onPress={press} disabled={disabled && detail !== 'running'} />} />;
}

/** Advanced › Narrator (lab `start-sheet`): a field select over the engines that can write a walkthrough. */
function ReviewStartNarratorRow(props: Readonly<{ narrator: NonNullable<ReviewWalkthroughPlan['narrator']>;
  selected: ReviewWalkthroughPlan['selected']; onSelect: (engineId: string) => void; disabled?: boolean }>) {
  const { narrator } = props;
  const items = React.useMemo(() => narrator.candidates.map(engine => ({ id: engine.engineId, title: engine.label,
    ...(engine.description ? { subtitle: engine.description } : {}) })), [narrator.candidates]);
  // Why a narrator is needed; a reviewer that writes its own needs no line.
  const why = narrator.reason === 'several' ? t('reviewWalkthrough.dialog.narratorSeveral', { count: props.selected.length })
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
      rightElement={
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
      }
    />
  );
}

const styles = StyleSheet.create((theme) => ({
  advanced: { paddingBottom: theme.space.s8 },
  fixRounds: { gap: theme.space.s4 },
  fixRoundsLine: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s12, rowGap: theme.space.s4 },
  fixRoundsLabel: { color: theme.colors.text.primary },
  // Room for "No limit" in every language; the number itself is short.
  fixRoundsField: { width: 148 },
}));
