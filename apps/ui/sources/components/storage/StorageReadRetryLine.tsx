import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useHappierPageSection } from '@happier-dev/plugin-ui/presentation';

import { useCurrentUiContextLocalCommands } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import type { ArtifactActionFailure } from '@/components/artifacts/artifactActionsClient';
import { presentArtifactActionFailure } from '@/components/artifacts/artifactActionFailure';
import { StorageSaySection } from '@/components/storage/StorageSayLine';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SurfaceFreshnessLine } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { t } from '@/text';
import { showActionFailureDetails } from '@/utils/errors/alertActionFailure';

export function useStorageReadCommand(key: string, title: string, onPress: (() => void) | null) {
  useCurrentUiContextLocalCommands(React.useMemo(
    () => onPress ? [{ key, title, invoke: onPress }] : [],
    [key, onPress, title],
  ));
}

export function StorageShowMoreLink({ testID, onPress, disabled }: Readonly<{
  testID: string;
  onPress: () => void;
  disabled: boolean;
}>) {
  const title = t('artifacts.browser.storageView.items.showMore');
  useStorageReadCommand(testID, title, disabled ? null : onPress);
  // The foot under a list's rows stands on the rows' own inset, so the link starts where their marks do.
  const section = useHappierPageSection();
  return (
    <View style={[stylesheet.foot, section ? { paddingHorizontal: section.rowInsetPx } : null]}>
      <TextLinkButton testID={testID} tone="strong" label={title} onPress={onPress} disabled={disabled} />
    </View>
  );
}

/**
 * A Storage read that failed with nothing of it listed yet: the page's own first read, or a filter's first read under a
 * summary that did read. One quiet say-line names what could not be read and that nothing changed, with Retry and the
 * typed cause one press away. A read whose earlier result stays listed uses `StorageReadRetryLine` instead.
 */
export function StorageFirstReadFailureSection(props: Readonly<{
  testID: string;
  failure?: ArtifactActionFailure | null;
  onRetry: () => void;
  /** What could not be read, when it is not the whole page ("Items couldn’t be read."). */
  reason?: string;
}>) {
  const { testID, failure, onRetry } = props;
  const title = t('common.retry');
  useStorageReadCommand(`${testID}:retry`, title, onRetry);
  return (
    <StorageSaySection
      testID={`${testID}:say`}
      lead={props.reason ?? t('artifacts.browser.storageView.say.failed')}
      text={t('artifacts.browser.storageView.say.failedBody')}
      trailing={<>
        <TextLinkButton testID={`${testID}:retry`} tone="strong" label={title} onPress={onRetry} />
        {failure ? <> <TextLinkButton
          testID={`${testID}:first-failed:details`}
          label={t('approvals.technicalDetails')}
          onPress={() => showActionFailureDetails(presentArtifactActionFailure(failure, ''))}
        /></> : null}
      </>}
    />
  );
}

/**
 * A Storage read that failed while what was already read stays listed (the next page, a page's file names): the
 * shared stale-content line says what could not be read, with its one Retry, and keeps the refusal's typed cause one
 * press away under Technical details, as Artifact history does. Retry is the caller's same read; nothing retries on its
 * own. The sentence names the read, not the cause: a cause's generic copy ("Unavailable") would blur into the rows'
 * own "Not available to you".
 */
export function StorageReadRetryLine(
  props: Readonly<{
    testID: string;
    /** What could not be read ("The rest couldn’t be read."). */
    reason: string;
    failure: ArtifactActionFailure;
    onRetry: () => void;
    presentation?: 'line' | 'inline';
    /** The same read is asked again: the line keeps its words and shows the ring. */
    busy?: boolean;
  }>,
): React.ReactElement {
  const { testID, failure, onRetry, reason } = props;
  const title = t('common.retry');
  useStorageReadCommand(`${testID}:retry`, `${title}: ${reason}`, onRetry);
  const actions = React.useMemo(
    () => [
      {
        label: title,
        onPress: onRetry,
        testID: `${testID}:retry`,
      },
      {
        label: t('approvals.technicalDetails'),
        onPress: () =>
          showActionFailureDetails(presentArtifactActionFailure(failure, '')),
        testID: `${testID}:details`,
      },
    ],
    [failure, onRetry, testID, title],
  );
  return (
    <SurfaceFreshnessLine
      testID={props.testID}
      reason={props.reason}
      tone="warning"
      presentation={props.presentation}
      busy={props.busy === true}
      actions={actions}
    />
  );
}

const stylesheet = StyleSheet.create((theme) => ({
  foot: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingTop: theme.space.s10,
  },
}));
