import * as React from 'react';
import { DeploymentRailpackOverridesV1Schema } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { RAILPACK_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { useOpenStoreListing } from '@/components/store/StoreListing';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { describeDetectedApplicationStack } from '@/components/projects/sources/detectedApplicationStack';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import type { RecognizedRepositoryRead } from './DeploymentPreparationRecognized';
import { projectDeploymentConfigurePreflightV1 } from './deploymentPreflightWarnings';
import { deploymentActionRefusalRemedy } from './deploymentPresentation';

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
export type DeploymentRailpackFieldKey = (typeof FIELDS)[number];
export type DeploymentRailpackInvalidField = ReturnType<typeof readDeploymentRailpackDraft>['invalidField'];

export function resolveDeploymentRailpackHints(
  recognized: RecognizedRepositoryRead | null | undefined,
  rootValue: string,
) {
  const applications = recognized?.status === 'ready' ? recognized.facts.applications : [];
  const containingFolder = (file: string) => file.split('/').slice(0, -1).join('/') || '.';
  const root = rootValue.trim().replace(/\/$/u, '');
  const candidates = root ? applications.filter(app => containingFolder(app.file) === root) : applications;
  const app = candidates.length === 1 ? candidates[0] : null;
  return {
    app,
    hints: {
      root: app ? containingFolder(app.file) : null,
      framework: app?.framework ? describeDetectedApplicationStack({ framework: app.framework, runtime: null }) : null,
      start: app?.start?.target ?? null,
      port: app?.port ?? null,
    },
  };
}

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
  /** The repository the facts come from ("acme/invoices"), for the line that leads them. */
  repository?: string | null;
  focus?: 'start' | 'port';
  disabled?: boolean;
  invalidField?: DeploymentRailpackInvalidField;
  /** Optional subset of fields to render (defaults to all four). */
  fields?: readonly DeploymentRailpackFieldKey[];
  /** Whether to show the leading "What we found" summary row (defaults to true). */
  showFoundHeader?: boolean;
}>) {
  // Which fields the person opened to change; a typed value or a refused field stays open.
  const [opened, setOpened] = React.useState<ReadonlySet<string>>(NO_OPENED);
  const { app, hints } = resolveDeploymentRailpackHints(props.recognized, props.value.root);
  const visibleFields = props.fields ?? FIELDS;
  const showFoundHeader = props.showFoundHeader ?? true;
  const input = (key: (typeof FIELDS)[number], title: string) => <FieldTextInput testID={`${props.testID}.${key}`} accessibilityLabel={title}
    value={props.value[key]} onChangeText={text => props.onChange(current => ({ ...current, [key]: text }))}
    editable={!props.disabled} autoFocus={props.focus === key || opened.has(key)} monospace={key !== 'framework'} autoCapitalize="none"
    autoComplete="off" keyboardType={key === 'port' ? 'number-pad' : 'default'} />;
  // A recovery asks for its one field directly (Railpack refused without it).
  if (props.focus) {
    const key = props.focus;
    const title = t(FIELD_LABELS[key]);
    return <Item key={key} title={title} accessoryLayout="stacked" showChevron={false}
      subtitle={props.invalidField === key ? t('errors.invalidFormat') : undefined} rightElement={input(key, title)} />;
  }
  // What the repository's own files show leads (lab siaR3 q8 "What we found"); each setting then says its found value
  // or that Railpack decides it, and opens a field only when the person changes it.
  return <>
    {/* No read (no checkout to inspect yet) says nothing rather than "Loading" that never ends. */}
    {!showFoundHeader || props.recognized == null ? null : <Item testID={`${props.testID}.found`} mode="info" showChevron={false}
      title={props.repository ? t(`${COPY}.railpack.whatWeFound`, { repo: props.repository }) : t(`${COPY}.railpack.whatWeFoundHere`)}
      subtitle={recognizedSummary(props.recognized, app !== null) ?? undefined} subtitleLines={0} />}
    {visibleFields.map(key => {
      const title = t(FIELD_LABELS[key]);
      const hint = hints[key];
      const open = opened.has(key) || props.value[key] !== '' || props.invalidField === key;
      // The folder is where the app was found; every other value says which file it came from.
      const found = hint == null ? null : key === 'root' || !app ? String(hint)
        : `${hint} · ${t(`${COPY}.railpack.foundIn`, { file: app.file })}`;
      return <Item key={key} testID={`${props.testID}.${key}.row`} title={title} showChevron={false}
        {...(open ? { accessoryLayout: 'stacked' as const } : {})}
        // While the read settles only the line above says so; each row keeps Railpack's answer until a value is found.
        subtitle={props.invalidField === key ? t('errors.invalidFormat') : found ?? t(`${COPY}.railpack.decidesAtBuild`)}
        rightElement={open ? input(key, title) : <TextLinkButton testID={`${props.testID}.${key}.change`} size="meta"
          label={t('common.change')} disabled={props.disabled}
          onPress={() => setOpened(current => new Set([...current, key]))} />} />;
    })}
  </>;
}

const NO_OPENED: ReadonlySet<string> = new Set();

/**
 * What the checkout declares beyond the rows below: the container files it already has, or each recognized app when
 * the rows cannot name one (none, or several to choose between by folder). Null when the rows say it all.
 */
function recognizedSummary(read: RecognizedRepositoryRead, rowsNameTheApp: boolean): string | null {
  if (read.status === 'loading') return t('common.loading');
  if (read.status === 'failed') return deploymentActionRefusalRemedy(read.code);
  const { applications, rootFiles } = read.facts;
  const containerFiles = [
    ...(rootFiles?.dockerfile === 'present' ? ['Dockerfile'] : []),
    ...(rootFiles?.compose === 'present' ? [t('projects.deployments.compose')] : []),
  ];
  const apps = rowsNameTheApp ? [] : applications.map(app => [describeDetectedApplicationStack(app), app.file,
    app.port === null ? null : t(`${COPY}.listensOn`, { port: app.port })].filter(Boolean).join(' · '));
  const facts = [...apps, ...containerFiles];
  if (applications.length === 0) return [...containerFiles, t(`${COPY}.railpack.nothingRecognized`)].join(' · ');
  return facts.length > 0 ? facts.join(' · ') : null;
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
