import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { TeamComputeReadV1 } from '@happier-dev/protocol/home/governance';

import { ComputeLimitRow } from '@/components/settings/compute/ComputeLimitRow';
import { ComputeMachines } from '@/components/settings/compute/ComputeMachines';
import { alertComputeFailure, computeRefusal } from '@/components/settings/compute/computeOwner';
import { ComputeProviderPage } from '@/components/settings/compute/ComputeProviderDetail';
import { ComputeProviders } from '@/components/settings/compute/ComputeProviders';
import { ComputeStateNotices } from '@/components/settings/compute/ComputeStateNotices';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

import { managesTeamCompute } from '../teamOverviewDestinations';
import { TeamSection } from '../TeamSection';
import type { TeamSectionContext } from '../teamSectionContext';
import { useTeamComputeOwner, type TeamComputeOwner } from './useTeamComputeOwner';

/** The marks of the first few providers a Team can connect stand for all of them. */
const EMPTY_MARKS = 4;

/**
 * Team › Cloud computers (lab cloud-machines-r2 d1): the providers the Team pays itself, in the order they are tried,
 * what each member may use of them, and every computer on them. For whoever manages the Team's credentials.
 */
export const TeamComputeScreen = React.memo(function TeamComputeScreen(props: Readonly<{ serverId: string; teamId: string }>) {
  return (
    <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('homeGovernance.compute.title')} description={t('teams.compute.description')}
      renderHeaderActions={(context) => managesTeamCompute(context.team.capabilities) ? <AddProvider context={context} /> : null}>
      {(context) => managesTeamCompute(context.team.capabilities) ? <ComputeBody context={context} /> : <Denied />}
    </TeamSection>
  );
});

/** One provider of the Team. */
export const TeamComputeProviderScreen = React.memo(function TeamComputeProviderScreen(
  props: Readonly<{ serverId: string; teamId: string; providerId: string }>,
) {
  return (
    <TeamSection serverId={props.serverId} teamId={props.teamId} title={t('homeGovernance.compute.title')} childRendersHeader>
      {(context, banners) => <ProviderPage context={context} banners={banners} providerId={props.providerId} />}
    </TeamSection>
  );
});

function ProviderPage(props: Readonly<{ context: TeamSectionContext; banners: React.ReactNode; providerId: string }>) {
  const { context } = props;
  return <ComputeProviderPage owner={useTeamComputeOwner(context)} providerId={props.providerId} banners={props.banners}
    {...(managesTeamCompute(context.team.capabilities) ? {} : { denied: <Denied /> })} />;
}

/** Says who can, as the Home's own page does. */
function Denied() {
  return <SurfaceStateCard replacesContent testID="team-compute-forbidden" kind="denied" title={t('errors.permissionDenied')} reason={t('teams.compute.managersOnly')} />;
}

/** Without a provider the page itself offers the first one, so its head does not ask twice. */
function AddProvider({ context }: Readonly<{ context: TeamSectionContext }>) {
  const { state: { read }, canChange, showKeySheet } = useTeamComputeOwner(context);
  if (!read || isEmpty(read) || read.isDeploymentLocked || context.archived) return null;
  return <SectionActionButton testID="team-compute-add" icon="plus" title={t('homeGovernance.compute.addProvider')} disabled={!canChange}
    onPress={() => showKeySheet({ kind: 'connect' })} />;
}

function isEmpty(read: TeamComputeReadV1): boolean {
  return read.providers.length === 0 && !read.invalidProviders?.length;
}

function ComputeBody({ context }: Readonly<{ context: TeamSectionContext }>) {
  const owner = useTeamComputeOwner(context);
  return <ComputeStateNotices owner={owner}>{(read) => isEmpty(read) ? <EmptyCompute owner={owner} read={read} /> : <ComputeSections owner={owner} read={read} />}</ComputeStateNotices>;
}

type SectionsProps = Readonly<{ owner: TeamComputeOwner; read: TeamComputeReadV1 }>;

function EmptyCompute({ owner, read }: SectionsProps) {
  return (
    <EmptyState
      testID="team-compute-empty"
      layout="page"
      icon={(
        <View style={styles.marks}>
          {read.choices.slice(0, EMPTY_MARKS).map(({ provider, service }) => (
            <ConnectedServiceMark key={`${provider.pluginId}/${provider.localId}`} legacyServiceId={null} service={service} size="page" />
          ))}
        </View>
      )}
      title={t('teams.compute.emptyTitle')}
      subtitle={t('teams.compute.emptyBody', { providers: read.choices.map(({ name }) => name).join(', ') })}
      {...(read.isDeploymentLocked ? {} : { primaryAction: {
        testID: 'team-compute-empty-add',
        label: t('homeGovernance.compute.addProvider'),
        disabled: !owner.canChange,
        onPress: () => owner.showKeySheet({ kind: 'connect' }),
      } })}
    />
  );
}

function ComputeSections({ owner, read }: SectionsProps) {
  return (
    <>
      {read.providers.length > 0 ? <ComputeProviders owner={owner} read={read} /> : null}
      {read.invalidProviders?.length ? (
        <ItemGroup title={t('teams.compute.unreadableTitle')} description={t('teams.compute.unreadableBody')}>
          {read.invalidProviders.map(({ id }) => <UnreadableProvider key={id} owner={owner} id={id} />)}
        </ItemGroup>
      ) : null}
      <ItemGroup title={t('teams.compute.eachMember')} description={t('teams.compute.eachMemberBody')}>
        <ComputeLimitRow
          testID="team-compute-member-hours"
          kind="hours"
          title={t('homeGovernance.compute.hoursPerMonth')}
          hint={t('teams.compute.memberHoursBody', { size: cloudComputerSizeText('standard') })}
          value={read.memberLimit.standardHoursPerMemberPerMonth ?? undefined}
          disabled={!owner.canChange}
          onCommit={async (hours) => computeRefusal(await owner.setMemberLimit(hours))}
        />
      </ItemGroup>
      <ComputeMachines owner={owner} read={read} title={{ title: t('teams.compute.machines'), description: t('teams.compute.machinesBody') }} />
    </>
  );
}

/** An entry nobody can use any more: the others go on, and this one can only go. */
function UnreadableProvider({ owner, id }: Readonly<{ owner: TeamComputeOwner; id: string }>) {
  const [isRemoving, setIsRemoving] = React.useState(false);
  const remove = async () => {
    setIsRemoving(true);
    const result = await owner.remove(id);
    setIsRemoving(false);
    await alertComputeFailure(result);
  };
  return (
    <Item testID={`team-compute-unreadable:${id}`} mode="info" title={t('teams.compute.unreadableProvider', { id: id.slice(0, 8) })} showChevron={false}
      rightElement={(
        <RoundButton testID={`team-compute-unreadable-remove:${id}`} size="small" display="secondary" title={t('common.remove')}
          loading={isRemoving} disabled={!owner.canChange || isRemoving} onPress={() => { void remove(); }} />
      )} />
  );
}

const styles = StyleSheet.create((theme) => ({
  marks: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: theme.space.s16 },
}));
