import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import type { useMachineOwnIsolationStatus } from '@/hooks/machine/useMachineOwnIsolationStatus';
import { presentSessionTargetMachinePairingRequired } from '@/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { describeAgentIsolationUnavailable } from '@/sync/domains/machines/agentIsolationUnavailableCopy';
import { isRequesterDirectoryLaunchPreparable } from '@/utils/sessions/machineDefaultDirectory';

/**
 * A member starting a session on someone else's machine (MEMBER-WORKSPACE): the folder their session can
 * use is theirs, not the owner's. While that requester read runs the line says so; a failed read keeps its
 * one Retry; a machine that refuses every Agent start says why; a separated member gets one quiet hint. On a machine that runs sessions as its owner, or with
 * no requester read, nothing is drawn. Sits with the launch notices, above the composer.
 */
export function NewSessionRequesterFolderHint(
  props: Readonly<{
    isolation: Pick<ReturnType<typeof useMachineOwnIsolationStatus>, 'status' | 'loading' | 'failed' | 'failureCode' | 'retry'>
      & Partial<Pick<ReturnType<typeof useMachineOwnIsolationStatus>, 'ownMachine'>> | undefined;
    testID?: string;
  }>,
): React.ReactElement | null {
  const isolation = props.isolation;
  const testID = props.testID ?? 'new-session-requester-folders';
  if (!isolation) return null;
  if (isolation.failed) {
    return (
      <View style={styles.slot}>
        <SurfaceStateCard
          testID={`${testID}.failed`}
          kind="warning"
          size="line"
          title={presentSessionTargetMachinePairingRequired(isolation.failureCode, isolation.ownMachine)
            ?? (isolation.status?.protection === 'unavailable'
              ? describeAgentIsolationUnavailable(isolation.status.status)
              : t('newSession.requesterFoldersFailed'))}
          action={{
            label: t('common.retry'),
            onPress: isolation.retry,
            testID: `${testID}.failed.retry`,
          }}
        />
      </View>
    );
  }
  if (isolation.loading) {
    return (
      <View style={styles.slot}>
        <SurfaceStateCard
          testID={`${testID}.loading`}
          kind="loading"
          size="line"
          title={t('newSession.requesterFoldersChecking')}
        />
      </View>
    );
  }
  const pending = isRequesterDirectoryLaunchPreparable(isolation.status);
  if (!pending && isolation.status?.protection !== 'member_separated') return null;
  return (
    <View style={styles.slot} testID={`${testID}.${pending ? 'pending' : 'member'}`}>
      <Text style={styles.hint}>{t(pending ? 'newSession.requesterFoldersSetupPending' : 'newSession.requesterFoldersHint')}</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  slot: {
    marginBottom: theme.space.s8,
  },
  hint: {
    ...Typography.variant('meta'),
    color: theme.colors.text.secondary,
  },
}));
