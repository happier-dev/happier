import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import * as React from 'react';
import { credentialBrokeredSourceUseMessage } from '@/components/settings/teams/credentials/teamCredentialPresentation';
import { isBundledAccountServiceOwnLoginOnly } from '@/sync/domains/connectedServices/bundledAccountNativeLoginConstraints';
import { useUnistyles } from 'react-native-unistyles';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import { TeamCredentialAudiencePicker } from '@/components/settings/teams/credentials/TeamCredentialAudiencePicker';
import { TeamCredentialBrokerPlacementSection } from '@/components/settings/teams/credentials/teamCredentialEditorDraft';
import { useOpenedTeamCredentialBrokerPoolNames } from '@/components/settings/teams/credentials/teamCredentialPrivateLabels';
import { teamCredentialSourceLocatorForHint } from '@/components/settings/teams/credentials/teamCredentialSourceHint';
import { TeamCredentialReadableCopiesSection } from '@/components/settings/teams/credentials/TeamCredentialShareReview';
import { useTeamCredentialPoolAccounts } from '@/hooks/teams/useTeamCredentialPoolAccounts';
import { TeamCredentialSharingTermsNote } from '@/components/settings/teams/credentials/TeamCredentialSharingTermsNote';
import {
  teamCredentialAccessPath,
  teamCredentialDetailPath,
  type TeamCredentialSourceHint,
} from '@/components/settings/teams/teamsRoutes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeResolution } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { t } from '@/text';

import { ShareSheet } from '@happier-dev/plugin-ui/components';
import { sharePrincipalKey } from '../sharePrincipalPresentation';
import { presentShareSheet, type ShareSheetAnchor } from '../presentShareSheet';
import type {
  ShareGrantRowModel,
  ShareSheetActions,
  ShareSheetAdapter,
  ShareSheetModel,
  ShareSheetSectionContext,
} from '../shareSheetTypes';
import { CredentialAccountShareLimits } from './CredentialAccountShareLimits';
import { CredentialTeamOfferResolver, useCredentialTeamShareController } from './useCredentialTeamShareController';

const EMPTY: readonly [] = [];
const NO_OPERATIONS = Object.freeze({});
const CREDENTIAL_PRINCIPAL_KINDS = Object.freeze(['account', 'team'] as const);
const MEMBERS_ONLY = Object.freeze(['member'] as const);

/**
 * A credential's meaning of the one share sheet. "Let them use it": the Team's agents use it through
 * the machine that holds it, and Happier doesn't give them the value. "Give them the value": members can
 * also copy the value, and removing access doesn't erase copies. Only a source whose owner supports direct
 * export offers that; elsewhere the row is locked with that owner's reason.
 */
function sharedAccountService(source: TeamCredentialSourceHint) {
  return source.kind === 'connected_account' ? source.account.service
    : source.kind === 'connected_pool' ? source.service : undefined;
}

function createCredentialShareAdapter(
  source: TeamCredentialSourceHint,
  /** Every account a Pool shares, by name. */
  accounts: string | null,
  /** Using it through the holding machine gives members nothing, so that level says why. */
  ownLoginOnly: boolean,
  /** People who get the value only when the sharer shares it with them, as the Home counts them. */
  waitingPeople: ReadonlyMap<string, number>,
  details: React.RefObject<((row: ShareGrantRowModel, context: ShareSheetSectionContext) => React.ReactNode) | null>,
): ShareSheetAdapter {
  const ownLogin = credentialBrokeredSourceUseMessage(sharedAccountService(source));
  const description = ownLogin ?? t('shareSheet.credentials.description');
  return {
    namespace: 'credential-share',
    title: t('shareSheet.credentials.title'),
    description: [source.kind === 'connected_pool' ? t('teams.credentials.share.accountsDescription') : null, accounts, description]
      .filter(Boolean).join('\n'),
    // The chosen Team owns the share, including grants to its individual members.
    footnote: <TeamCredentialSharingTermsNote />,
    searchPlaceholder: t('shareSheet.credentials.searchPlaceholder'),
    levels: {
      view: { label: t('shareSheet.credentials.levels.canUse'), help: (ownLoginOnly ? ownLogin : undefined) ?? t('shareSheet.credentials.help.use') },
      edit: { label: t('shareSheet.credentials.levels.giveValue'), help: t('shareSheet.credentials.help.value') },
    },
    showsLevelLock: (row) => row.level.kind === 'locked',
    // A row this sheet wrote nothing for says why without being opened.
    principalTags: (principal, row) => {
      if (row?.level.kind === 'locked' && row.level.unchosen && row.operation.kind === 'idle') return [row.level.reason.message];
      const count = row?.level.value === 'edit' ? waitingPeople.get(principal.key) ?? 0 : 0;
      return count > 0 ? [t('teams.credentials.share.valueWaiting', { count })] : [];
    },
    renderGrantDetails: (row, context) => details.current?.(row, context) ?? null,
  };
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
    contextTeams: EMPTY,
    operations: NO_OPERATIONS,
    principalKinds: CREDENTIAL_PRINCIPAL_KINDS,
    revision: 0,
    enabled: true,
  });
  const sections = directory.sections;
  const openResource = React.useCallback((teamId: string, resourceId: string, section?: 'access') => {
    onClose();
    const address = { serverId: scope.serverId, teamId };
    router.push((section === 'access' ? teamCredentialAccessPath(address, resourceId) : teamCredentialDetailPath(address, resourceId)) as never);
  }, [onClose, router, scope.serverId]);
  const pool = useTeamCredentialPoolAccounts(scope.serverId, React.useMemo(() => teamCredentialSourceLocatorForHint(source), [source]));
  const service = sharedAccountService(source);
  const ownLoginOnly = service !== undefined && isBundledAccountServiceOwnLoginOnly(service);
  const controller = useCredentialTeamShareController({ scope, source, openResource, pool, ownLoginOnly });
  const details = React.useRef<((row: ShareGrantRowModel, context: ShareSheetSectionContext) => React.ReactNode) | null>(null);
  details.current = (row) => {
    const { grant, principal } = row;
    const { key } = principal;
    const teamId = grant.kind === 'team' ? grant.teamId : null;
    const broker = controller.placementRows.get(key);
    const copies = controller.readableCopies.get(key);
    const audience = controller.audienceDrafts.get(key);
    const account = controller.managedAccounts.get(key);
    const memberShare = controller.brokerMemberShares.get(key);
    if (audience === undefined && broker === undefined && copies === undefined && account === undefined && memberShare === undefined) return null;
    return (
      <>
      {teamId !== null && (audience !== undefined || memberShare !== undefined) ? (
        <>
          {audience === undefined ? null : audience === null || audience.length === 0 ? <Item title={t('teams.credentials.audience.everyone')}
            showChevron={false} onPress={audience === null ? undefined : () => controller.chooseEveryone(key)} />
            : audience.map(({ id, name }) => <Item key={id} title={name}
              detail={t('teams.credentials.audience.remove')} showChevron={false}
              testID={`credential-share-remove-member:${id}`} onPress={() => controller.removeMember(key, id)} />)}
          <TeamCredentialAudiencePicker
            scope={scope}
            address={{ serverId: scope.serverId, teamId }}
            allowedKinds={MEMBERS_ONLY}
            excludedGroupIds={EMPTY}
            excludedMemberIds={audience?.map(({ id }) => id) ?? EMPTY}
            label={t(memberShare === undefined ? 'shareSheet.browsePeople' : 'common.share')}
            disabled={memberShare === false}
            onChoose={(principal) => { if (principal.kind === 'member') controller.chooseMember(key, principal); }}
            testID={`credential-share-people:${teamId}`}
          />
        </>
      ) : null}
      {broker ? <TeamShareBrokerPlacement
        scope={scope}
        testIDPrefix={`credential-share-placement:${teamId ?? key}`}
        // Inside the Team's row: one labelled field on the row's text edge, with the row's hint under it.
        presentation="field"
        // Members' agents reach the credential through this machine, so it can move but not go away.
        required
        brokerPresentation={broker.brokerPresentation}
        savedPlacement={broker.placement}
        placement={broker.placement}
        disabled={!broker.editable}
        onChange={(placement) => controller.choosePlacement(key, placement)}
      /> : null}
      {copies ? <TeamCredentialReadableCopiesSection
        recipients={copies.recipients}
        value={copies.value}
        disabled={!copies.editable}
        onChange={(value) => controller.setReadableCopies(key, value)}
        testIDPrefix={`credential-share:${teamId ?? key}`}
      /> : null}
      {account && grant.kind === 'account' ? <CredentialAccountShareLimits
        scope={scope}
        resourceId={account.resourceId}
        resourceRevision={account.revision}
        recipient={{ accountId: grant.accountId, name: principal.displayName }}
      /> : null}
      </>
    );
  };
  const borrowed = pool?.accounts.filter((account) => account.accountId === null).length ?? 0;
  const accountNames = pool === null || pool.status !== 'ready' ? null : [
    `${t('teams.credentials.share.accountsTitle')}: ${pool.accounts.filter((account) => account.accountId !== null).map((account) => {
      const name = account.name ?? t('common.unavailable');
      return account.enabled ? name : `${name} (${t('teams.credentials.share.accountOff')})`;
    }).join(', ')}`,
    // Accounts somebody shared with this person stay in the Pool but aren't theirs to share.
    borrowed > 0 ? `${t('teams.credentials.create.poolAccounts', { count: borrowed })}: ${t('teams.credentials.share.accountBorrowed')}` : null,
  ].filter(Boolean).join('\n');
  const adapter = React.useMemo(() => createCredentialShareAdapter(source, accountNames, ownLoginOnly, controller.waitingPeople, details), [accountNames, controller.waitingPeople, ownLoginOnly, source]);
  const directoryRef = React.useRef(directory);
  directoryRef.current = directory;
  const actions = React.useMemo<ShareSheetActions>(() => ({

      setQuery,
      retryDirectory: directory.retry,
      loadMore: directory.loadMore,
      addPrincipal: (principal) => {
        const key = sharePrincipalKey(principal);
        const { sections, accountSearchPage } = directoryRef.current;
        const candidates = principal.kind === 'account'
          ? accountSearchPage?.rows
          : sections.flatMap((section) => section.candidates);
        const presentation = candidates?.find((candidate) => candidate.principal.key === key)?.principal;
        if (presentation) controller.add(presentation);
      },
      retryMutation: (grant, rowKey) => controller.retry(rowKey ?? sharePrincipalKey(grant)),
      setAccessLevel: (grant, level, rowKey) => {
        if (level === 'view' || level === 'edit') void controller.setLevel(rowKey ?? sharePrincipalKey(grant), level);
      },
      requestRemove: (grant, rowKey) => controller.requestRemove(rowKey ?? sharePrincipalKey(grant)),
      confirmRemove: (grant, rowKey) => void controller.remove(rowKey ?? sharePrincipalKey(grant)),
      cancelRemove: (grant, rowKey) => controller.setConfirmingRemove(rowKey ?? sharePrincipalKey(grant), false),
      explain: (reason) => {
        const action = reason.action;
        Modal.alert(t('shareSheet.credentials.title'), reason.message, action
          ? [{ text: t('common.cancel'), style: 'cancel' }, { text: action.label, onPress: action.onPress }]
          : undefined);
      },
  }), [controller, directory.loadMore, directory.retry]);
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
      {controller.resolving.map(({ key, teamId, heldResourceId }) => (
        <CredentialTeamOfferResolver
          key={key}
          scope={scope}
          rowKey={key}
          teamId={teamId}
          source={source}
          heldResourceId={heldResourceId}
          pool={pool}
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
