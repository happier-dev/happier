import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { useSessionPresetDisplayName } from '@/components/profiles/useSessionPresetDisplayName';
import { StartAsFacts } from '@/components/sessions/new/startAs/StartAsDetails';
import { WorkSectionBlock } from '@/components/sessions/work/WorkSection';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

import { useSessionStartedWithFacts } from './useSessionStartedWithFacts';

type StartedWithProps = Omit<Parameters<typeof useSessionStartedWithFacts>[0], 'birth' | 'presetName'>;

/** What the Session started with, in the lines its composer showed before Send. A Session that recorded no start has no section. */
export function SessionInfoStartedWithSection(props: StartedWithProps) {
  const birth = React.useMemo(() => readSessionCreationCorrespondence(props.metadata)?.recipe ?? null, [props.metadata]);
  return birth ? <StartedWith {...props} birth={birth} /> : null;
}

function StartedWith(props: StartedWithProps & Pick<Parameters<typeof useSessionStartedWithFacts>[0], 'birth'>) {
  const presetName = useSessionPresetDisplayName(props.serverId, props.metadata?.profileId);
  const facts = useSessionStartedWithFacts({ ...props, presetName });
  return (
    <ItemGroup testID="session-info-started-with.section" title={t('newSession.startAs.startedWith')}
      description={t('newSession.startAs.startedWithHint')}>
      <WorkSectionBlock style={styles.facts}>
        <StartAsFacts facts={facts} testID="session-info-started-with" />
      </WorkSectionBlock>
    </ItemGroup>
  );
}

// The pane's flat section has no sheet around the facts: they keep a row's distance from its header line.
const styles = StyleSheet.create((theme) => ({
  facts: { paddingVertical: theme.space.s8 },
}));
