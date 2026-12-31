import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { AuthoredExecutableParticipantSelectionV1 } from '@happier-dev/protocol/discussions/executableParticipants';

import { executableParticipantOptionId } from '@/components/discussions/useExecutableParticipantSections';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import {
  ContextualStartComposerBody,
  useContextualStartComposer,
  useContextualStartParticipantSource,
  type ContextualStartAdmissibleSet,
} from './ContextualStartComposer';

export type ExecutableParticipantChoice = AuthoredExecutableParticipantSelectionV1 | readonly AuthoredExecutableParticipantSelectionV1[];
export type ExecutableParticipantPickerInput = Readonly<{
  accountLifetime: ServerAccountScopeLifetime;
  multiple: boolean;
  /** The invoking Run's machine, rather than its plugin projection relay. */
  machineId?: string | null;
  /** The invoking Run’s folder on that machine. */
  directory?: string;
  selected?: ExecutableParticipantChoice;
  /** The step works in a folder of its own: existing Sessions and Bots aren't offered, and a new agent may change files. */
  needsNewAgent?: boolean;
  /** Only saved Roles and Presets: the host resolves each at its start. */
  savedAgentsOnly?: boolean;
  /** What the chosen people do here, when they don't simply answer. */
  whoLabel?: string;
}>;

const WORKFLOW_PARTICIPANTS = {
  who: ['role', 'preset', 'newAgent', 'session', 'bot'], machine: 'fixed', folder: 'fixed',
} as const satisfies ContextualStartAdmissibleSet;
const NEW_WORKFLOW_PARTICIPANTS = { ...WORKFLOW_PARTICIPANTS, who: ['role', 'preset', 'newAgent'] } as const satisfies ContextualStartAdmissibleSet;
const SAVED_WORKFLOW_PARTICIPANTS = { ...WORKFLOW_PARTICIPANTS, who: ['role', 'preset'] } as const satisfies ContextualStartAdmissibleSet;
const WORKFLOW_START_AS = { kinds: ['role', 'preset'], includePresetEngineFallback: true } as const;
const noChange = () => undefined;

function sameParticipant(left: AuthoredExecutableParticipantSelectionV1, right: AuthoredExecutableParticipantSelectionV1): boolean {
  const id = executableParticipantOptionId(left);
  return id === null ? left === right : id === executableParticipantOptionId(right);
}

/** Mounted by Browse, or `inPlace` as the field itself while nothing is chosen. Choosing authors a value; only the host's later Start admits work. */
export function ExecutableParticipantPickerBody(props: ExecutableParticipantPickerInput & Readonly<{
  onResolve: (choice: ExecutableParticipantChoice | null) => void;
  /** The host's inline level takes focus on its Back when the picker opens. */
  backRef?: React.ComponentProps<typeof TextLinkButton>['controlRef'];
  inPlace?: boolean;
}>) {
  const { multiple, onResolve, accountLifetime } = props;
  const [chosen, setChosen] = React.useState<readonly AuthoredExecutableParticipantSelectionV1[]>(() =>
    props.selected === undefined ? [] : Array.isArray(props.selected)
      ? props.selected : [props.selected as AuthoredExecutableParticipantSelectionV1]);
  const onChoose = React.useCallback((selection: AuthoredExecutableParticipantSelectionV1) => {
    if (!multiple) { onResolve(selection); return; }
    setChosen(current => current.some(entry => sameParticipant(entry, selection))
      ? current.filter(entry => !sameParticipant(entry, selection)) : [...current, selection]);
  }, [multiple, onResolve]);
  const onReplace = React.useCallback((previous: AuthoredExecutableParticipantSelectionV1, next: AuthoredExecutableParticipantSelectionV1) => {
    if (!multiple) { onResolve(next); return; }
    setChosen(current => current.map(entry => sameParticipant(entry, previous) ? next : entry));
  }, [multiple, onResolve]);
  const source = useContextualStartParticipantSource({ accountLifetime, enabled: true,
    preferredMachineId: props.machineId, preferredDirectory: props.directory, sessionsContext: t('workflows.start.participantSession'),
    selected: chosen, onChoose, onReplace, startAs: WORKFLOW_START_AS, question: '', onQuestionChange: noChange,
    showWhere: false, onProject: noChange, newAgentChangesFiles: props.needsNewAgent });
  const model = useContextualStartComposer({ ...source, question: undefined },
    props.savedAgentsOnly ? SAVED_WORKFLOW_PARTICIPANTS : props.needsNewAgent ? NEW_WORKFLOW_PARTICIPANTS : WORKFLOW_PARTICIPANTS);
  return <View testID="executable-participant-picker" style={styles.picker}>
    {props.inPlace ? null : <TextLinkButton testID="executable-participant-picker-back" label={t('common.back')} onPress={() => onResolve(null)} controlRef={props.backRef} />}
    <ContextualStartComposerBody model={model} whoLabel={props.whoLabel} />
    {multiple ? <RoundButton testID="executable-participant-picker-done" size="small"
      title={t('workflows.start.participantDone')} disabled={chosen.length === 0}
      onPress={() => onResolve(chosen)} /> : null}
  </View>;
}

const styles = StyleSheet.create((theme) => ({
  picker: { gap: theme.space.s12 },
}));
