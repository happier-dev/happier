import * as React from 'react';
import type { ProjectSourceV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { presentShareAudience } from '@/components/sharing/sharePrincipalPresentation';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { readRecordedProjectOwner } from '@/sync/ops/teams/shareRecordTransport';
import { t } from '@/text';

import type { ProjectSourcesController } from './projectSourcesController';

/**
 * A Team owns this Project, but the person's own record still calls it theirs: they gave it away on a device that
 * couldn't save the record. New content then waits for the Team until the person confirms the Team here.
 */
export const SourceFinishSharingRow = React.memo(function SourceFinishSharingRow(
  props: Readonly<{
    controller: ProjectSourcesController;
    source: ProjectSourceV1;
    teamName: (teamId: string) => string | null;
    busy: boolean;
  }>,
) {
  const { controller, source, teamName, busy } = props;
  const { id, owner } = source;
  const { serverId, accountId } = controller.scope;
  const teamId = owner.kind === 'team' ? owner.teamId : null;
  const [unfinished, setUnfinished] = React.useState<string | null>(null);
  const subject = `${serverId}:${accountId}:${id}:${teamId}`;
  const read = React.useCallback(async () => {
    if (teamId === null) return false;
    // A record this device can't read has nothing to correct here.
    return await readRecordedProjectOwner({ serverId, accountId }, { id, owner: { kind: 'team', teamId } })
      .then((recorded) => recorded.kind === 'account', () => false);
  }, [serverId, accountId, id, teamId]);
  const current = React.useRef(subject);
  current.current = subject;
  const check = React.useCallback(async () => {
    const found = await read();
    if (current.current === subject) setUnfinished(found ? subject : null);
  }, [read, subject]);
  React.useEffect(() => { void check(); }, [check]);
  const finish = React.useCallback(async () => {
    if (teamId === null) return;
    await controller.updateSource({ owner: { kind: 'team', teamId } });
    await check();
  }, [controller, teamId, check]);
  if (unfinished !== subject) return null;
  return (
    <Item
      testID="projects.sources.detail.finishSharing"
      title={presentShareAudience({ owner, grants: [], teamName })}
      showChevron={false}
      rightElementOutsidePressable
      rightElement={
        <RoundButton
          testID="projects.sources.detail.finishSharing.action"
          size="small"
          display="secondary"
          title={t('secrets.catalog.recipientFinishSharing')}
          loading={busy}
          disabled={busy}
          onPress={() => { void finish(); }}
        />
      }
    />
  );
});
