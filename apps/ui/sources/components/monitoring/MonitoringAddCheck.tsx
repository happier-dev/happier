import * as React from 'react';

import { CollectionAddMenu } from '@/components/ui/lists/collection/CollectionAddMenu';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';
import { fireAndForget } from '@/utils/system/fireAndForget';

const n = 'projects.deployments.monitoring.metric' as const;
const MENU_MAX_WIDTH_PX = 240;
/** A job is heard from: it reports in, and the check tells when it didn't. */
const NIGHTLY_JOB = Object.freeze({ kind: 'heartbeat' });

/** Add a check of an address or a job; the Home runs it, so it needs no computer. */
export function showAddressCheckSheet(lifetime: ServerAccountScopeLifetime, initialDraft?: unknown): void {
  fireAndForget(import('@/components/projects/deployments/HomeCheckSheet')
    .then(({ showHomeCheckSheet }) => showHomeCheckSheet({ lifetime, ...(initialDraft ? { initialDraft } : {}) })));
}

async function addNumberCheck(lifetime: ServerAccountScopeLifetime): Promise<void> {
  const [{ showCheckNumberPickSheet }, { showQualifiedCheckSheet, showViewCheckSheet }] = await Promise.all([
    import('@/components/workflows/checks/CheckNumberPickSheet'),
    import('@/components/workflows/checks/ViewCheckSheet'),
  ]);
  showCheckNumberPickSheet({ lifetime, onPick: ({ artifactId, title }) => showViewCheckSheet({ artifactId, name: title }),
    onPickPluginReading: choice => showQualifiedCheckSheet({ ...choice, lifetime }),
    onPickScript: (source, once) => fireAndForget(import('@/components/workflows/checks/ScriptCheckSheet')
      .then(({ showScriptCheckSheet }) => showScriptCheckSheet({ source, once, lifetime }))),
    onPickDiscussion: (discussion) => fireAndForget(import('@/components/workflows/checks/DiscussionCheckSheet')
      .then(({ showDiscussionCheckSheet }) => showDiscussionCheckSheet({ discussion, lifetime }))),
    onPickEvent: (event) => fireAndForget(import('@/components/workflows/checks/EventCheckSheet')
      .then(({ showEventCheckSheet }) => showEventCheckSheet({ event, lifetime }))) });
}

/** "Add check": what kind it is, each with what it tells. An address or a job needs a Home that can check. */
export function MonitoringAddCheck(props: Readonly<{ lifetime: ServerAccountScopeLifetime; homeChecks: boolean }>) {
  const { lifetime } = props;
  const phone = useDeviceType() === 'phone';
  const label = t('projects.deployments.settingsSections.addCheck');
  return (
    <CollectionAddMenu
      testID="monitoring.addCheck.menu"
      triggerTestID="monitoring.addCheck"
      label={label}
      maxWidthCap={MENU_MAX_WIDTH_PX}
      items={[
        { id: 'number', title: t(`${n}.addNumber`), subtitle: t(`${n}.addNumberHint`) },
        ...(props.homeChecks ? [
          { id: 'address', title: t(`${n}.addAddress`), subtitle: t(`${n}.addAddressHint`) },
          { id: 'job', title: t(`${n}.addJob`), subtitle: t(`${n}.addJobHint`) },
        ] : []),
      ]}
      onSelect={(id) => {
        if (id === 'number') fireAndForget(addNumberCheck(lifetime));
        else showAddressCheckSheet(lifetime, id === 'job' ? NIGHTLY_JOB : undefined);
      }}
      {...(phone ? {} : { renderTrigger: (toggle: () => void) => (
        <RoundButton testID="monitoring.addCheck" size="small" display="secondary" title={label} onPress={toggle} />
      ) })}
    />
  );
}
