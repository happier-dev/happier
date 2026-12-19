import * as React from 'react';

import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';

import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { PLAN_SUPPORTER_SETTINGS } from './planSupporterSettings';

import { SupporterCreditsRow } from './SupporterCreditsRow';

/**
 * A supporter's own perk controls, in one group's rows: the ring around their avatar and whether they appear in the
 * credits. The Plans page's "Yours as a supporter" group and the thank-you step draw these same rows, so the switch a
 * buyer meets in the thank-you is the one they find later on the page.
 */
export function SupporterPerkRows(
  props: Readonly<{
    ring: boolean;
    onRingChange: (visible: boolean) => void;
    /** A contributor without a financial pass wears the silver Contributor ring. */
    contributorOnly?: boolean;
    /** The ring also shows on the Account's published public profile, so its description says so. */
    hasPublishedPublicProfile?: boolean;
    /** The credits list financial supporters; contributors are credited on /contributors. */
    credits: boolean;
    /** The Plans destination anchors search and opens the Credits editor on demand. */
    settingsPage?: boolean;
  }>,
) {
  const title = t(
    props.contributorOnly
      ? 'planSurface.contributorRingTitle'
      : PLAN_SUPPORTER_SETTINGS.settings.supporterRing.titleKey,
  );
  const ring = (
    <Item
      testID="plan-supporter-ring"
      title={title}
      subtitle={t(
        props.hasPublishedPublicProfile
          ? 'planSurface.thanksPublicProfileRingHint'
          : 'planSurface.ringSubtitle',
      )}
      subtitleLines={0}
      showChevron={false}
      rightElement={
        <Switch
          testID="plan-supporter-ring-switch"
          value={props.ring}
          onValueChange={props.onRingChange}
          accessibilityLabel={title}
        />
      }
    />
  );
  return (
    <>
      {props.settingsPage ? <SettingAnchor setting={PLAN_SUPPORTER_SETTINGS.settings.supporterRing}>{ring}</SettingAnchor> : ring}
      {props.credits ? <SupporterCreditsRow settingsPage={props.settingsPage} /> : null}
    </>
  );
}
