import * as React from 'react';
import { View } from 'react-native';
import { HomeHealthCheckFields } from '@happier-dev/plugins-machine-services/happier-plugin-ui/health-setup';
import { readHomeMonitorHealthCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { alwaysOnOutcomeLine, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import type { HomeHealthCheckSeed } from '@/components/store/inventory/useConfiguredCheckDefinitions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { setHealthCheckMonitorPlacement } from '@/sync/ops/plans/alwaysOnLookAfter';
import { t } from '@/text';
import { homeCheckAddressHint, readHomeCheck, type FieldCheck } from './HomeCheckSheet';
import { readSavedCheckAgain } from './ServiceCheckPlacement';

const h = 'projects.deployments.monitoring.homeCheck' as const;
const TEST_ID = 'home-check-edit';
/** What the Home can open by itself; a heartbeat's address and a computer's presence are not typed here. */
const EDITABLE = new Set<HomeHealthCheckSeed['definition']['kind']>(['http', 'certificate', 'tcp', 'dns']);

export function canEditHomeCheck(seed: HomeHealthCheckSeed): boolean {
  return EDITABLE.has(seed.definition.kind);
}

type Props = Readonly<{ lifetime: ServerAccountScopeLifetime; seed: HomeHealthCheckSeed }>;

/** Change what a check the Home runs opens, expects and how often. What its failure starts stays with its Workflow. */
export function showHomeCheckEditSheet(props: Props): string {
  return Modal.show({
    component: HomeCheckEditSheet,
    props,
    webPlacement: 'top',
    closeOnBackdrop: false,
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
      dimensions: { size: 'md' }, testID: `${TEST_ID}-sheet`, title: t('projects.deployments.services.editCheck') },
  });
}

function HomeCheckEditSheet({ lifetime, seed, setChrome, onClose }: Props & CustomModalInjectedProps) {
  const gutter = useFlowSheetGutterPx();
  const offer = useActiveHomeAlwaysOnOffer(lifetime.scope.serverId);
  const plain = useAccountEncryptionMode() === 'plain';
  const [fields, setFields] = React.useState<FieldCheck>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  React.useEffect(() => {
    const retirement = lifetime.onRetire(onClose);
    return () => retirement.dispose();
  }, [lifetime, onClose]);
  const saved = React.useMemo(() => readHomeMonitorHealthCheckV1(seed.definition, seed.triggerId), [seed]);
  // Its form has no name field: the name stays as it is.
  const check = React.useMemo(() => {
    const next = readHomeCheck(fields);
    return next && (saved.name === undefined ? next : { ...next, name: saved.name });
  }, [fields, saved]);
  const canSave = check !== null && offer.kind !== 'unavailable' && !saving;

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    setStatus(null);
    let line: string | null;
    let done = false;
    try {
      const outcome = await setHealthCheckMonitorPlacement({ lifetime, offer, seed: { placement: 'edited',
        automationId: seed.automationId, triggerId: seed.triggerId, expectedRevision: seed.expectedRevision, check } });
      line = alwaysOnOutcomeLine(outcome, offer.homeName);
      done = outcome.kind === 'done';
    } catch (error) {
      line = resolveWorkflowProblemPresentation(error).message;
    }
    if (!lifetime.isCurrent()) return;
    await readSavedCheckAgain(lifetime, seed.automationId);
    setSaving(false);
    if (done) onClose();
    else setStatus(line);
  };
  const saveRef = React.useRef(save);
  saveRef.current = save;

  React.useEffect(() => {
    setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', title: t('projects.deployments.services.editCheck'),
      subtitle: t(`${h}.editBody`),
      footer: <ModalCardFooterActions status={status} statusTestID={`${TEST_ID}.status`}
        cancel={{ onPress: onClose, disabled: saving, testID: `${TEST_ID}.cancel` }}>
        <RoundButton testID={`${TEST_ID}.save`} title={t('common.save')} disabled={!canSave} loading={saving}
          onPress={() => void saveRef.current()} />
      </ModalCardFooterActions> });
  }, [setChrome, onClose, status, canSave, saving]);

  return <View style={{ paddingHorizontal: gutter }}>
    <CorePluginUiPresentationScope translationNamespace="machineServices.healthSetup">
      <HomeHealthCheckFields savedCheck={saved} onChange={next => { setStatus(null); setFields(next); }}
        hostHint={homeCheckAddressHint(!plain, saved.name !== undefined)} />
    </CorePluginUiPresentationScope>
  </View>;
}
