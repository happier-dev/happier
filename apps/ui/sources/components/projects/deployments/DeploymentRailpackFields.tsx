import * as React from 'react';
import { DeploymentRailpackOverridesV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { useOpenStoreListing } from '@/components/store/StoreListing';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import type { RecognizedRepositoryRead } from './DeploymentPreparationRecognized';
import { projectDeploymentConfigurePreflightV1 } from './deploymentPreflightWarnings';

export const EMPTY_RAILPACK_FIELDS = { root: '', framework: '', start: '', port: '' };
type DeploymentRailpackFieldValues = typeof EMPTY_RAILPACK_FIELDS;
export type DeploymentRailpackPreparation = Readonly<{ scope: ServerAccountScope; recognized: RecognizedRepositoryRead | null }>;

export function readDeploymentRailpackDraft(value: DeploymentRailpackFieldValues) {
  const { root, framework, start, port } = value;
  const reviewedPort = projectDeploymentConfigurePreflightV1({ name: '', port }).port;
  if (port.trim() !== '' && reviewedPort.status !== 'valid') return { overrides: null, invalidField: 'port' } as const;
  const parsed = DeploymentRailpackOverridesV1Schema.safeParse({
    ...(root.trim() ? { root: root.trim() } : {}),
    ...(framework.trim() ? { framework: framework.trim() } : {}),
    ...(start.trim() ? { start: start.trim() } : {}),
    ...(reviewedPort.value == null ? {} : { port: reviewedPort.value }),
  });
  return parsed.success ? { overrides: parsed.data, invalidField: null }
    : { overrides: null, invalidField: parsed.error.issues[0]?.path[0] };
}

const COPY = 'projects.deployments.preparation';
const FIELD_LABELS = {
  root: `${COPY}.railpack.root`, framework: `${COPY}.framework`, start: `${COPY}.railpack.start`, port: `${COPY}.listeningPort`,
} as const;
const FIELDS = ['root', 'framework', 'start', 'port'] as const;
export type DeploymentRailpackInvalidField = ReturnType<typeof readDeploymentRailpackDraft>['invalidField'];

export function readDeploymentRailpackRecovery(code: string | undefined) {
  switch (code) {
    case 'railpack_missing_start': return { kind: 'override', field: 'start', text: t(`${COPY}.railpack.startNeeded`) } as const;
    case 'railpack_missing_port': return { kind: 'override', field: 'port', text: t(`${COPY}.railpack.portNeeded`) } as const;
    case 'railpack_setup_required': return { kind: 'setup', text: t(`${COPY}.railpack.setupNeeded`) } as const;
    case 'railpack_install_conflict': return { kind: 'setup', text: t(`${COPY}.railpack.installConflict`) } as const;
    case 'railpack_unsupported_platform': return { kind: 'builder', text: t(`${COPY}.railpack.builderUnsupported`) } as const;
    default: return null;
  }
}

export function DeploymentRailpackFields(props: Readonly<{
  value: DeploymentRailpackFieldValues;
  onChange: React.Dispatch<React.SetStateAction<DeploymentRailpackFieldValues>>;
  testID: string;
  recognized?: RecognizedRepositoryRead | null;
  focus?: 'start' | 'port';
  disabled?: boolean;
  invalidField?: DeploymentRailpackInvalidField;
}>) {
  const applications = props.recognized?.status === 'ready' ? props.recognized.facts.applications : [];
  const containingFolder = (file: string) => file.split('/').slice(0, -1).join('/') || '.';
  const root = props.value.root.trim().replace(/\/$/u, '');
  const candidates = root ? applications.filter(app => containingFolder(app.file) === root) : applications;
  const app = candidates.length === 1 ? candidates[0] : null;
  const hints = { root: app ? containingFolder(app.file) : null, framework: app?.framework,
    start: app?.start?.target, port: app?.port };
  const unknown = props.recognized?.status === 'loading' ? t('common.loading') : t('common.unknown');
  return (props.focus ? [props.focus] : FIELDS).map(key => {
    const title = t(FIELD_LABELS[key]);
    const hint = hints[key];
    return <Item key={key} title={title} accessoryLayout="stacked" showChevron={false}
      subtitle={props.invalidField === key ? t('errors.invalidFormat')
        : props.recognized === undefined ? undefined : hint == null ? unknown : `${t(`${COPY}.railpack.foundInRepo`)} · ${hint}`}
      rightElement={<FieldTextInput testID={`${props.testID}.${key}`} accessibilityLabel={title}
        value={props.value[key]} onChangeText={text => props.onChange(current => ({ ...current, [key]: text }))}
        editable={!props.disabled} autoFocus={props.focus === key} monospace={key !== 'framework'} autoCapitalize="none"
        autoComplete="off" keyboardType={key === 'port' ? 'number-pad' : 'default'} />} />;
  });
}

/** Opens the pinned listing on the selected builder. Store owns support, setup plan, apply and progress. */
export function useOpenDeploymentRailpackSetup() {
  const open = useOpenStoreListing();
  return (scope: ServerAccountScope, machineId: string) => {
    const serverIdentityId = getServerProfileById(scope.serverId)?.serverIdentityId;
    if (serverIdentityId) open({ type: 'software', value: RAILPACK_RECIPE_REF_V1,
      target: { scope, machine: { machineId, serverIdentityId } } });
  };
}
