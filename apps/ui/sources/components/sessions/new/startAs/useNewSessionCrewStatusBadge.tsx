import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import type { AgentInputStatusBadge } from '@/components/sessions/agentInput/agentInputContracts';
import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { crewRoute, crewSettingsHref } from '@/components/settings/crews/crewCollectionRoutes';
import { useCrewMarkIds } from '@/components/settings/crews/crewMarks';
import { crewRosterNames, crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useHomeAiLaunchProfileCatalog } from '@/sync/store/useAiLaunchProfiles';
import { t } from '@/text';

import { CrewStartRoster } from './useStartAsCrewSource';

type Roles = ReturnType<typeof useRoleCatalog>;

/** What the Crew this start leads will do, on the composer's status line; it opens who is in it and the Crew itself. */
export function useNewSessionCrewStatusBadge(input: Readonly<{
  /** The Crew the composer reads for this start: chosen itself, or the one its Preset starts as. */
  crew: CrewArtifactV1 | null;
  crewId: string | null;
  serverId: string | null | undefined;
  accountLifetime: ServerAccountScopeLifetime | undefined;
  keepRunningAsBot: boolean;
}>): AgentInputStatusBadge | null {
  const { crew, crewId, serverId, keepRunningAsBot } = input;
  const roles = useRoleCatalog(serverId, input.accountLifetime, crew !== null);
  return React.useMemo(() => {
    if (!crew || crewId === null) return null;
    const titleOf = (row: CrewArtifactV1['members'][number]) =>
      crewRowTitle(row, roles.entries.find((entry) => entry.roleId === row.roleId), roles.status);
    const lead = crew.lead ? titleOf(crew.lead) : undefined;
    // Those the lead starts itself; an agent under another one is started by that one.
    const sessions = crew.members.filter((row) => row.as === 'session' && row.parentRowId === undefined).map(titleOf);
    const subagents = crew.members.filter((row) => row.as === 'subagent').length;
    const label = [
      crew.name,
      lead && sessions.length > 0 ? t('newSession.crewStart.leadStarts', { lead, names: crewRosterNames(sessions, false) }) : lead,
      subagents > 0 ? t('crews.subagentCount', { count: subagents }) : undefined,
      keepRunningAsBot ? t('newSession.crewStart.keepRunningAsBot') : undefined,
    ].filter(Boolean).join(' \u00b7 ');
    return {
      key: 'crew-start',
      testID: 'new-session-crew-status',
      placement: 'withStatus',
      emphasis: 'quiet',
      label,
      renderPopover: ({ open, anchorRef, onRequestClose }) => (
        <AgentInputContentPopover
          open={open}
          anchorRef={anchorRef}
          onRequestClose={onRequestClose}
          maxWidthCap={380}
          testID="new-session-crew-popover"
          content={() => <CrewStatusContent crew={crew} crewId={crewId} serverId={serverId} roles={roles} onClose={onRequestClose} />}
        />
      ),
    };
  }, [crew, crewId, keepRunningAsBot, roles, serverId]);
}

function CrewStatusContent({ crew, crewId, serverId, roles, onClose }: Readonly<{
  crew: CrewArtifactV1;
  crewId: string;
  serverId: string | null | undefined;
  roles: Roles;
  onClose: () => void;
}>) {
  const styles = stylesheet;
  const router = useRouter();
  const account = useServerCredentialAccountScopeResolution(serverId);
  const presets = useHomeAiLaunchProfileCatalog(account.kind === 'bound' ? account.scope : null);
  const markId = useCrewMarkIds(roles.entries, presets.profiles);
  const roleNames = React.useMemo(
    () => new Map(roles.entries.map((entry) => [entry.roleId, roleDisplayName(entry.role)])),
    [roles.entries],
  );
  return (
    <View style={styles.content}>
      <Text variant="label" style={styles.title}>{t('newSession.crewStart.who')}</Text>
      <CrewStartRoster crew={crew} serverId={serverId} roleNames={roleNames} markId={markId} />
      <TextLinkButton
        testID="new-session-crew-open"
        label={t('crews.openCrew')}
        onPress={() => {
          onClose();
          router.push(crewSettingsHref(crewRoute(crewId), serverId ?? undefined));
        }}
      />
    </View>
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  content: { padding: theme.space.s14, gap: theme.space.s8, alignItems: 'stretch' },
  title: { color: theme.colors.text.secondary },
}));
