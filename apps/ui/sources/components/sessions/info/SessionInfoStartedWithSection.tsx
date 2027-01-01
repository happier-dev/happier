import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { SessionStartSettingsV1 } from '@happier-dev/protocol/sessions/creation/sessionStartProvenanceV1';

import { useSessionPresetDisplayName } from '@/components/profiles/useSessionPresetDisplayName';
import { StartAsFacts } from '@/components/sessions/new/startAs/StartAsDetails';
import { WorkSectionBlock } from '@/components/sessions/work/WorkSection';
import { StartedWithLeveledSettings } from '@/components/settings/levels/StartedWithLeveledSettings';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useProjectNameOnPage } from '@/hooks/projects/projectNameOnPage';
import { useSessionManagedDefaults } from '@/hooks/session/useSessionManagedDefaults';
import { useDeclaredStartedWithSettings } from '@/hooks/settings/useLeveledSettingsPicker';
import { readSessionOwnerMetadataStartProvenance, readSessionOwnerMetadataStartSettings } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { t } from '@/text';

import { useSessionStartedWithFacts } from './useSessionStartedWithFacts';

type Facts = Omit<Parameters<typeof useSessionStartedWithFacts>[0], 'presetName' | 'ownsSession'>;
type StartedWithProps = Omit<Facts, 'birth'> & Readonly<{ session: Session }>;

/** What the Session started with, in the lines its composer showed before Send. A Session that recorded no start has no section. */
export function SessionInfoStartedWithSection(props: StartedWithProps) {
  const { metadata } = props;
  const birth = React.useMemo(() => readSessionCreationCorrespondence(metadata)?.recipe ?? null, [metadata]);
  const settings = React.useMemo(() => readSessionOwnerMetadataStartSettings(metadata), [metadata]);
  const provenance = React.useMemo(() => readSessionOwnerMetadataStartProvenance(metadata), [metadata]);
  const presetName = useSessionPresetDisplayName(props.serverId, birth?.profileId ?? (settings ? metadata?.profileId : null), provenance);
  if (!birth && !settings) return null;
  return (
    <ItemGroup testID="session-info-started-with.section" title={t('newSession.startAs.startedWith')}
      description={t('newSession.startAs.startedWithHint')}>
      {birth ? <StartedFacts {...props} birth={birth} presetName={presetName}
        ownsSession={isSessionAccessOwner(props.session.access, props.session.accessLevel)} /> : null}
      {settings ? <StartedSettings session={props.session} serverId={props.serverId} settings={settings} presetName={presetName} /> : null}
    </ItemGroup>
  );
}

function StartedFacts(props: Facts & Readonly<{ presetName: string | null; ownsSession: boolean }>) {
  const facts = useSessionStartedWithFacts(props);
  return (
    <WorkSectionBlock style={styles.facts}>
      <StartAsFacts facts={facts} testID="session-info-started-with" />
    </WorkSectionBlock>
  );
}

/** The settings of that start. The Session keeps the kind of place each came from; the names are today's. */
function StartedSettings(props: Readonly<{ session: Session; serverId: string; settings: SessionStartSettingsV1; presetName: string | null }>) {
  const { session, serverId, settings, presetName } = props;
  const { ownerMetadata, read, projectRead, projectSelection } = useSessionManagedDefaults({ session, serverId });
  const projectName = useProjectNameOnPage({ project: projectSelection.project, path: ownerMetadata?.path, sourceName: projectRead.data?.source?.name });
  const declared = useDeclaredStartedWithSettings(serverId, settings);
  return <StartedWithLeveledSettings testID="session-info-started-with-setting" settings={settings} declared={declared} names={{
    projectName, teamName: projectRead.data?.teamName ?? read.context.teamName,
    organization: read.context.policyDefaults?.organization, presetName: presetName ?? undefined,
  }} />;
}

// The pane's flat section has no sheet around the facts: they keep a row's distance from its header line.
const styles = StyleSheet.create((theme) => ({
  facts: { paddingVertical: theme.space.s8 },
}));
