import * as React from 'react';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { useSessionProviderUsageGauge } from '@/components/sessions/usage/useSessionProviderUsage';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import {
  WidgetFrame,
  type WidgetFrameStyle,
} from '@/components/widgets/frame/WidgetFrame';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { formatMoment } from '@/utils/datetime/formatMoment';

import { readSessionAgentLabel, useSessionContextUsageFacts } from '../summary/useSessionSummaryModel';

const stylesheet = StyleSheet.create((theme) => ({
  warning: { color: theme.colors.state.warning.textForeground },
  critical: { color: theme.colors.state.danger.textForeground },
}));

/**
 * The Usage section (lab crows B): the provider quota the composer's instrument shows for this Session
 * (one gauge owner, `useSessionProviderUsageGauge`), and how full the context is (the Session usage owner).
 * The quota row is absent only when there is no quota to read (a plain Account, no connected service): a failed
 * first read says usage could not be read (the composer ring's words), and a failed refresh keeps the last good
 * value with the failure and its as-of in the row's own caption. Retry is the owner's next read, where it has one.
 * A Session with neither fact has no Usage section; a Board card a person placed stays and says there is no usage yet.
 */
export function UsageGlance(
  props: Readonly<{
    session: Session;
    sessionId: string;
    serverId: string | null;
    frameStyle: WidgetFrameStyle;
    presentation?: 'frame' | 'body';
    menu?: React.ReactNode;
    measurementOnly: boolean;
    readEnabled?: boolean;
    testID: string;
  }>,
) {
  const { theme } = useUnistyles();
  const { gauge, quotaReadFailed, quotaRefreshFailedAsOf, retryQuotaRead } = useSessionProviderUsageGauge({
    session: props.session,
    serverId: props.serverId ?? props.session.serverId ?? '',
    fetchPolicy: props.measurementOnly || props.readEnabled === false ? 'cache_only' : undefined,
  });
  const expiredAsOf = gauge?.expiredAsOf;
  const quotaAsOf = quotaRefreshFailedAsOf ?? expiredAsOf;
  const resetAt = gauge?.effectiveMeter.resetAtMs ?? gauge?.effectiveMeter.resetsAt;
  const usage = useSessionContextUsageFacts(props.session, props.serverId);
  const contextPercent = usage?.contextPercent ?? null;
  const empty = !gauge && !quotaReadFailed && contextPercent === null;
  if (empty && props.presentation !== 'body') return null;
  const glyph = (name: React.ComponentProps<typeof Icon>['name']) => (
    <Icon name={name} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
  );
  const retry = !props.measurementOnly && retryQuotaRead
    ? <TextLinkButton label={t('common.retry')} size="meta" onPress={retryQuotaRead} testID={`${props.testID}.quota.retry`} />
    : undefined;
  return (
    <WidgetFrame
      testID={props.testID}
      presentation={props.presentation}
      frameStyle={props.frameStyle}
      placement="companion"
      mark="speedometer"
      title={t('sessionCompanion.sections.usage')}
      menu={props.menu}
      body={empty ? { kind: 'empty', title: t('session.workState.goal.noUsageYet') } : {
        kind: 'content',
        children: (
          <>
            {gauge ? (
              <Item
                testID={`${props.testID}.quota`}
                density="compact"
                mode="info"
                icon={glyph('speedometer')}
                title={gauge.providerDisplayName ?? readSessionAgentLabel(props.session) ?? gauge.badgeLabel}
                titleQualifier={gauge.scopePrefix}
                {...(quotaAsOf !== undefined ? {
                  subtitle: `${t(quotaRefreshFailedAsOf !== null ? 'connectedServices.errors.quotaRefreshFailed' : 'usage.board.plans.paceStale')} · ${t('settingsOverview.asOf', { time: formatAsOfTime(quotaAsOf) })}`,
                  subtitleTestID: `${props.testID}.quota.reason`,
                  // The failure and its as-of wrap under the name; the value keeps the trailing column (acceptance 1122 #35).
                  subtitleLines: 0,
                  subtitleAccessory: retry,
                } : {})}
                detail={
                  expiredAsOf !== undefined && resetAt != null
                    ? `${gauge.valueLabel} · ${t('usage.board.plans.capacityResets', { time: formatMoment(resetAt, Date.now()) })}`
                    : gauge.resetLabel && gauge.tone !== 'neutral'
                      ? `${gauge.valueLabel} · ${gauge.resetLabel}`
                      : gauge.remainingPct === 0 && !gauge.resetLabel
                        ? `${gauge.valueLabel} · ${t('usage.board.plans.resetNotGiven')}`
                        : gauge.valueLabel
                }
                {...(gauge.tone === 'neutral' || expiredAsOf !== undefined
                  ? {}
                  : {
                      detailStyle:
                        gauge.tone === 'critical'
                          ? stylesheet.critical
                          : stylesheet.warning,
                    })}
              />
            ) : quotaReadFailed ? (
              <Item
                testID={`${props.testID}.quota`}
                density="compact"
                mode="info"
                icon={glyph('speedometer')}
                title={readSessionAgentLabel(props.session) ?? t('sessionCompanion.sections.usage')}
                subtitle={t('usage.board.page.readFailedTitle')}
                subtitleTestID={`${props.testID}.quota.reason`}
                subtitleLines={0}
                subtitleAccessory={retry}
              />
            ) : null}
            {contextPercent !== null ? (
              <Item
                testID={`${props.testID}.context`}
                density="compact"
                mode="info"
                icon={glyph('chart-pie')}
                title={t('sessionCompanion.sections.context')}
                detail={t('sessionCompanion.facts.contextValue', {
                  percent: Math.round(contextPercent),
                })}
              />
            ) : null}
          </>
        ),
      }}
    />
  );
}
