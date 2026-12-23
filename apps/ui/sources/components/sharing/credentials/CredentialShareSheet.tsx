import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { credentialBrokeredSourceUseMessage } from '@/components/settings/teams/credentials/teamCredentialPresentation';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import { TeamCredentialBrokerPlacementSection } from '@/components/settings/teams/credentials/teamCredentialEditorDraft';
import { useOpenedTeamCredentialBrokerPoolNames } from '@/components/settings/teams/credentials/teamCredentialPrivateLabels';
import { TeamCredentialSharingTermsNote } from '@/components/settings/teams/credentials/TeamCredentialSharingTermsNote';
import {
  teamCredentialDetailPath,
  type TeamCredentialSourceHint,
} from '@/components/settings/teams/teamsRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { Icon } from '@/components/ui/icons/Icon';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { presentShareSheet, type ShareSheetAnchor } from '../presentShareSheet';
import type {
  ShareGrantRowModel,
  ShareSheetActions,
  ShareSheetAdapter,
  ShareSheetModel,
  ShareSheetSectionContext,
} from '../shareSheetTypes';
import { CredentialTeamOfferResolver, useCredentialTeamShareController } from './useCredentialTeamShareController';

const NO_TEAM_CONTEXTS: readonly [] = [];
const NO_OPERATIONS = Object.freeze({});
const TEAM_ONLY_PRINCIPAL_KINDS = Object.freeze(['team'] as const);

/**
 * A credential's meaning of the one share sheet. "Let them use it": the Team's agents use it through
 * the machine that holds it, and Happier doesn't give them the value. "Give them the value": members can
 * also copy the value, and removing access doesn't erase copies. Only a source whose owner supports direct
 * export offers that; elsewhere the row is locked with that owner's reason.
 */
function createCredentialShareAdapter(
  source: TeamCredentialSourceHint,
  details: React.RefObject<((row: ShareGrantRowModel, context: ShareSheetSectionContext) => React.ReactNode) | null>,
): ShareSheetAdapter {
  const description = credentialBrokeredSourceUseMessage(source.kind === 'connected_account' ? source.account.service
    : source.kind === 'connected_pool' ? source.service : undefined) ?? t('shareSheet.credentials.description');
  return {
    namespace: 'credential-share',
    title: t('shareSheet.credentials.title'),
    description: source.kind === 'connected_pool' ? `${t('shareSheet.credentials.poolPaidCredits')}\n${description}` : description,
    // Every recipient here is a Team (the directory lists no people), so the Team terms line always applies.
    footnote: <TeamCredentialSharingTermsNote />,
    // Credentials go to Teams only (the directory below lists no people), so the field says so.
    searchPlaceholder: t('shareSheet.credentials.searchPlaceholder'),
    levels: {
      view: { label: t('shareSheet.credentials.levels.canUse'), help: t('shareSheet.credentials.help.use') },
      edit: { label: t('shareSheet.credentials.levels.giveValue'), help: t('shareSheet.credentials.help.value') },
    },
    showsLevelLock: (row) => row.level.kind === 'locked',
    renderGrantDetails: (row, context) => details.current?.(row, context) ?? null,
  };
}

function teamIdOf(grant: Readonly<{ kind: string }>): string | null {
  return grant.kind === 'team' ? (grant as Readonly<{ kind: 'team'; teamId: string }>).teamId : null;
}

/** A Team row's broker choice. The sheet opens the Pools' names, as each page that mounts this choice does. */
function TeamShareBrokerPlacement(
  props: Omit<React.ComponentProps<typeof TeamCredentialBrokerPlacementSection>, 'poolDisplayNames'>,
) {
  const poolDisplayNames = useOpenedTeamCredentialBrokerPoolNames({
    scope: props.scope,
    brokerPresentation: props.brokerPresentation,
  });
  return <TeamCredentialBrokerPlacementSection {...props} poolDisplayNames={poolDisplayNames} />;
}

/**
 * Adding a Team offers this credential to it in place (teams.credentials.create); the Team's
 * credential page stays the entry for everything else about it (Groups, members, limits).
 */
function CredentialShareModal(
  props: CustomModalInjectedProps &
    Readonly<{ scope: ServerAccountScope; source: TeamCredentialSourceHint }>,
) {
  const router = useRouter();
  const { onClose, scope, source } = props;
  const [query, setQuery] = React.useState('');
  const directory = useSessionAccessDirectory({
    scope,
    availability: 'available',
    contextTeams: NO_TEAM_CONTEXTS,
    operations: NO_OPERATIONS,
    principalKinds: TEAM_ONLY_PRINCIPAL_KINDS,
    revision: 0,
    enabled: true,
  });
  const sections = directory.sections;
  const openResource = React.useCallback((teamId: string, resourceId: string) => {
    onClose();
    router.push(teamCredentialDetailPath({ serverId: scope.serverId, teamId }, resourceId) as never);
  }, [onClose, router, scope.serverId]);
  const controller = useCredentialTeamShareController({ scope, source, openResource });
  const details = React.useRef<((row: ShareGrantRowModel, context: ShareSheetSectionContext) => React.ReactNode) | null>(null);
  details.current = (row) => {
    const teamId = teamIdOf(row.grant);
    const broker = teamId === null ? undefined : controller.placementRows.get(teamId);
    if (teamId === null || broker === undefined) return null;
    return (
      <TeamShareBrokerPlacement
        scope={scope}
        testIDPrefix={`credential-share-placement:${teamId}`}
        // Inside the Team's row: one labelled field on the row's text edge, with the row's hint under it.
        presentation="field"
        // Members' agents reach the credential through this machine, so it can move but not go away.
        required
        brokerPresentation={broker.brokerPresentation}
        savedPlacement={broker.placement}
        placement={broker.placement}
        disabled={!broker.editable}
        onChange={(placement) => controller.choosePlacement(teamId, placement)}
      />
    );
  };
  const [adapter] = React.useState(() => createCredentialShareAdapter(source, details));
  const sectionsRef = React.useRef(sections);
  sectionsRef.current = sections;
  const actions = React.useMemo<ShareSheetActions>(() => {
    const withTeam = (grant: Readonly<{ kind: string }>, run: (teamId: string) => void) => {
      const teamId = teamIdOf(grant);
      if (teamId !== null) run(teamId);
    };
    return {
      setQuery,
      retryDirectory: directory.retry,
      loadMore: directory.loadMore,
      addPrincipal: (principal) => withTeam(principal, (teamId) => {
        const presentation = sectionsRef.current.flatMap((section) => section.candidates)
          .find((candidate) => teamIdOf(candidate.principal.ref) === teamId)?.principal;
        if (presentation) controller.add(presentation);
      }),
      retryMutation: (grant) => withTeam(grant, controller.retry),
      setAccessLevel: (grant, level) => withTeam(grant, (teamId) => {
        if (level === 'view' || level === 'edit') void controller.setLevel(teamId, level);
      }),
      requestRemove: (grant) => withTeam(grant, (teamId) => controller.requestRemove(teamId)),
      confirmRemove: (grant) => withTeam(grant, (teamId) => void controller.remove(teamId)),
      cancelRemove: (grant) => withTeam(grant, (teamId) => controller.setConfirmingRemove(teamId, false)),
      explain: (reason) => {
        const action = reason.action;
        Modal.alert(t('shareSheet.credentials.title'), reason.message, action
          ? [{ text: t('common.cancel'), style: 'cancel' }, { text: action.label, onPress: action.onPress }]
          : undefined);
      },
    };
  }, [controller, directory.loadMore, directory.retry]);
  const model = React.useMemo<ShareSheetModel>(
    () => ({
      revision: 0,
      editable: true,
      stale: false,
      owner: null,
      grants: controller.grants,
      directory: { query, sections },
    }),
    [controller.grants, query, sections],
  );
  return (
    <>
      {controller.resolving.map(({ teamId, heldResourceId }) => (
        <CredentialTeamOfferResolver
          key={teamId}
          scope={scope}
          teamId={teamId}
          source={source}
          heldResourceId={heldResourceId}
          onResolved={controller.resolve}
          onOpenResource={openResource}
        />
      ))}
      <ShareSheet host={SHARE_SHEET_HOST}
        model={model}
        actions={actions}
        adapter={adapter}
        presentation="full"
        onRequestClose={onClose}
        openRowRequest={controller.openRowRequest}
        testID="credential-share"
      />
    </>
  );
}

/** One credential Share action, consumed by header buttons and overflow menus. */
export function useCredentialShareAction(props: Readonly<{
  name: string;
  source?: TeamCredentialSourceHint;
}>): ((anchor?: ShareSheetAnchor) => void) | null {
  const resolution = useServerCredentialAccountScopeResolution(props.source?.serverId);
  if (resolution.kind !== 'bound' || !props.source) return null;
  const scope = resolution.scope;
  const source = props.source;
  return (anchor) => {
    presentShareSheet({
      component: CredentialShareModal,
      props: { scope, source },
      title: t('shareSheet.documents.shareTitle', { name: props.name }),
      testID: 'credential-share-modal',
      ...(anchor ? { anchor } : {}),
    });
  };
}

/** A credential's secondary Share button, absent without a bound Home Account. */
export const CredentialShareButton = React.memo(function CredentialShareButton(
  props: Readonly<{
    testID: string;
    name: string;
    source: TeamCredentialSourceHint;
    disabled?: boolean;
  }>,
) {
  const { theme } = useUnistyles();
  const share = useCredentialShareAction(props);
  if (!share) return null;
  return (
    <RoundButton
      testID={props.testID}
      size="small"
      display="secondary"
      title={t('secretsSettings.share')}
      leading={
        <Icon name="share" size={14} color={theme.colors.text.primary} />
      }
      disabled={props.disabled}
      onPress={(event?: unknown) => {
        share(resolvePressTriggerAnchor(event));
      }}
    />
  );
});
