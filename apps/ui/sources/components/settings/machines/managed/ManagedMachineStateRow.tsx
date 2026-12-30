import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';

import {
  describeManagedLifecycleState,
  isManagedLifecycleActionDestructive,
  managedLifecycleActionLabel,
  type ManagedLifecycleAction,
  type ManagedLifecycleState,
} from './managedLifecyclePresentation';

export type ManagedLifecycleHandlers = Partial<
  Record<ManagedLifecycleAction, () => void>
>;

/**
 * A created machine in a state that needs words (lab `m-life`). A state that blocks use or leaves
 * billing uncertain is the page's banner, titled with the state and carrying its next step; every
 * other state is a fact on the resource's own row: its mark and name, then the cause — the only
 * tinted words — and the plain next step. An action renders only when its owner supplied it, so
 * nothing offers a button that cannot work. The first action is the bordered one; the rest stay quiet.
 */
export const ManagedMachineStateRow = React.memo(
  function ManagedMachineStateRow(
    props: Readonly<{
      /** The resource name, when the row should lead with that instead of the lifecycle word. */
      name?: string;
      mark: React.ReactNode;
      state: ManagedLifecycleState;
      /** The provider's name, for "Open Hetzner". */
      provider?: string;
      handlers: ManagedLifecycleHandlers;
      /** The action its owner is running now; its button shows the work. */
      pendingAction?: ManagedLifecycleAction;
      /** Mute an ended resource's name and mark; its cause stays readable and its recovery actions stay primary. */
      ended?: boolean;
      /**
       * The page header already says the state's word (an enrolled machine's power word): the row leads with its
       * line instead, so the word is said once.
       */
      leadWithLine?: boolean;
      /** When the state was observed ("As of 4:45 PM"): quiet meta on the row's own line, or the banner's last words. */
      asOf?: string;
      /** What the state means for the bill, said in the row's own description rather than a row of its own (TH D-J). */
      consequence?: string;
      /** A banner's on-demand diagnostics (the last check's own message), behind its quiet Details. */
      details?: readonly string[];
      testID: string;
    }>,
  ) {
    const { theme } = useUnistyles();
    const presentation = describeManagedLifecycleState(props.state);
    const actions = presentation.actions.filter(
      (action) => props.handlers[action] !== undefined,
    );
    if (presentation.banner) {
      // One lead way forward, the others quiet, and the destructive way last in its own colour (TH MB-3).
      const ordered = [...actions.filter(action => !isManagedLifecycleActionDestructive(action)),
        ...actions.filter(isManagedLifecycleActionDestructive)];
      const [first, ...rest] = ordered.map((action) => ({
        label: managedLifecycleActionLabel(action, props.provider),
        onPress: props.handlers[action]!,
        loading: props.pendingAction === action,
        testID: `${props.testID}:${action}`,
        ...(isManagedLifecycleActionDestructive(action) ? { display: 'quietDestructive' as const } : {}),
      }));
      return (
        <AttentionBanner
          testID={props.testID}
          tone={
            presentation.tone === 'danger'
              ? 'danger'
              : presentation.tone === 'warning'
                ? 'warning'
                : 'neutral'
          }
          title={presentation.banner.title}
          // The cause and what it means, then when it was seen: one body, said once (TH D-J).
          description={[presentation.line, props.asOf].filter(Boolean).join(' ') || undefined}
          details={props.details}
          // The bordered next step leads; a way out of the app (Open Hetzner) stays quiet beside it.
          action={first ?? null}
          secondaryAction={rest[0] ?? null}
          moreActions={rest.slice(1)}
        />
      );
    }
    const tint =
      presentation.tone === 'warning'
        ? theme.colors.state.warning.textForeground
        : presentation.tone === 'danger'
          ? theme.colors.state.danger.textForeground
          : null;
    const leadWithLine = props.leadWithLine === true && !tint && Boolean(presentation.line);
    return (
      <Item
        testID={props.testID}
        title={leadWithLine ? presentation.line : props.name ?? presentation.word}
        titleStyle={props.ended ? styles.ended : undefined}
        subtitle={
          leadWithLine ? props.asOf
          : tint && presentation.cause ? (
            <Text style={styles.line}>
              <Text style={{ color: tint }}>{presentation.cause}</Text>
              {presentation.detail ? ` ${presentation.detail}` : null}
              {props.consequence ? ` ${props.consequence}` : null}
              {props.asOf ? ` · ${props.asOf}` : null}
            </Text>
          ) : (
            [[presentation.line, props.consequence].filter(Boolean).join(' '), props.asOf].filter(Boolean).join(' · ') || undefined
          )
        }
        subtitleLines={0}
        subtitleLeading={
          presentation.tone === 'pending' ? (
            <ActivitySpinner
              size="small"
              accessibilityElementsHidden
              importantForAccessibility="no"
            />
          ) : undefined
        }
        icon={props.ended && props.mark ? <View style={styles.ended}>{props.mark}</View> : props.mark}
        mode="info"
        showChevron={false}
        // Two actions don't fit beside the row on a phone; they move beneath it.
        accessoryLayout={actions.length > 1 ? 'adaptive' : undefined}
        rightElement={
          actions.length > 0 ? (
            <View style={styles.actions}>
              {actions.map((action, index) => (
                <RoundButton
                  key={action}
                  testID={`${props.testID}:${action}`}
                  size="small"
                  display={isManagedLifecycleActionDestructive(action) ? 'quietDestructive' : index === 0 ? 'secondary' : 'inverted'}
                  title={managedLifecycleActionLabel(action, props.provider)}
                  loading={props.pendingAction === action}
                  onPress={props.handlers[action]!}
                />
              ))}
            </View>
          ) : undefined
        }
      />
    );
  },
);

/**
 * "Creating machines is off" wherever a creation path is opened (lab `m-life` 9): a neutral banner
 * whose Change opens the Account default that turned it off. Machines already created keep their
 * rows and cleanup; this notice never hides them.
 */
export const ManagedCreationDisabledBanner = React.memo(
  function ManagedCreationDisabledBanner(props: Readonly<{ testID: string }>) {
    const router = useRouter();
    const handlers = React.useMemo<ManagedLifecycleHandlers>(
      () => ({
        change: () => router.push(SETTINGS_ROUTES.machineDefaults as never),
      }),
      [router],
    );
    return (
      <ManagedMachineStateRow
        testID={props.testID}
        name=""
        mark={null}
        state={CREATION_DISABLED}
        handlers={handlers}
      />
    );
  },
);

const CREATION_DISABLED: ManagedLifecycleState = { kind: 'creationDisabled' };

const styles = StyleSheet.create((theme) => ({
  ended: { opacity: 0.5 },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
  },
  // The row description's own step: the same metrics a banner's description uses.
  line: {
    ...Typography.default('regular'),
    ...happierPageTextMetrics('rowDescription'),
    color: theme.colors.text.secondary,
  },
}));
