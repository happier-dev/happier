import * as React from 'react';
import { View } from 'react-native';
import type { SessionHistoryAccessV1, TeamInvitationAdmissibleRoleV1 } from '@happier-dev/protocol/teams';

import {
  TeamInvitationDraftBody,
  TeamInvitationDraftFooter,
  TeamInvitationReadyBody,
  TeamInvitationReadyFooter,
  teamInvitationReadyFacts,
  teamInvitationSheetChrome,
  type TeamInvitationDelivery,
} from '@/components/settings/teams/invitations/TeamInvitationSheet';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Modal } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import { t } from '@/text';

/**
 * Dev-only specimen of the Team invitation flow sheet (lab coherence-map-1203 `invite`, r2 `ready-a`): the real views
 * and chrome over fixture state; nothing is read or written. `?frame=draft` (default): Email chosen with an address.
 * `?frame=link`: the link draft. `?frame=ready`: the issued link. `?frame=readyEmail`: a mailed invitation.
 */
export function TeamInviteSpecimen(props: Readonly<{ frame?: string }>) {
  const frame = props.frame ?? 'draft';
  const open = React.useCallback(() => {
    Modal.show({
      component: InviteSheet,
      webPlacement: 'top',
      closeOnBackdrop: true,
      chrome: teamInvitationSheetChrome({ title: '', subtitle: '' }),
      props: { frame },
    });
  }, [frame]);
  React.useEffect(() => { open(); }, [open]);
  return (
    <View style={{ padding: 24, alignItems: 'flex-start' }}>
      <RoundButton title={t('homeGovernance.invite.action')} onPress={open} />
    </View>
  );
}

const TEAM = 'Fathom';
const JOIN_URL = 'https://fathom.happier.dev/join/7Qk2-mT9x';
const EXPIRES = 'Dec 10';

function InviteSheet(props: CustomModalInjectedProps & Readonly<{ frame: string }>) {
  const ready = props.frame === 'ready' || props.frame === 'readyEmail';
  const [delivery, setDelivery] = React.useState<TeamInvitationDelivery>(props.frame === 'link' ? 'link' : 'email');
  const [address, setAddress] = React.useState('dana@fathom.dev');
  const [role, setRole] = React.useState<TeamInvitationAdmissibleRoleV1>('member');
  const [history, setHistory] = React.useState<SessionHistoryAccessV1>('from_membership');
  const noop = React.useCallback(() => {}, []);
  const footer = ready ? (
    <TeamInvitationReadyFooter busy={false} onAnother={noop} onDone={props.onClose} />
  ) : (
    <TeamInvitationDraftFooter
      note={delivery === 'link' ? t('teams.invitations.linkNotice', { role: t('teams.role.member') }) : null}
      status={null}
      onCancel={props.onClose}
      busy={false}
      signIn={null}
      submit={{ disabled: false, onPress: noop }}
    />
  );
  useModalCardChrome(props.setChrome, teamInvitationSheetChrome(ready ? {
    step: 'ready',
    title: t('teams.invitations.readyTitle'),
    subtitle: teamInvitationReadyFacts({
      sent: props.frame === 'readyEmail',
      recipientMask: props.frame === 'readyEmail' ? 'd•••@fathom.dev' : null,
      expires: EXPIRES,
    }),
    footer,
  } : {
    title: t('teams.invitations.inviteTitle', { team: TEAM }),
    subtitle: t('teams.overview.setup.inviteBody'),
    footer,
  }));
  if (ready) {
    return (
      <TeamInvitationReadyBody
        role={role}
        joinUrl={props.frame === 'readyEmail' ? null : JOIN_URL}
        emailBound={props.frame === 'readyEmail'}
        linkUnavailable={false}
        deliveryFailure={null}
        error={null}
        deliveryKnown
        reissue={{ busy: false, disabled: false, onPress: noop }}
      />
    );
  }
  return (
    <TeamInvitationDraftBody
      email={{ kind: 'choice' }}
      noPublicAddress={null}
      linkUnavailable={false}
      delivery={delivery}
      onDelivery={setDelivery}
      address={address}
      onAddress={setAddress}
      role={role}
      onRole={setRole}
      history={{ value: history, onChange: setHistory }}
    />
  );
}
