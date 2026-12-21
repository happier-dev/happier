import { PluginChangePendingReviewResultSchema, type PluginChangePendingReviewResult } from '@happier-dev/protocol/marketplace/internal';
import { readPluginInstallApprovalPendingReview } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { PluginInstallActionInputSchema } from '@happier-dev/protocol/actions/specs/pluginDevelopment';
import { resolveWorkspacePathBasenameV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { describePluginContentOmissions, projectPendingInstallationReview } from '@/components/settings/plugins/model/pluginMarketplaceModel';
import { t } from '@/text';
import type { ApprovalActionFieldsPresentation } from './approvalFieldValues';

type ApprovalFieldRow = ApprovalActionFieldsPresentation['rows'][number];

/** Protocol's `describePluginInstallApprovalDisclosure` row: its `value` is the exact evaluated pending review. */
const PLUGIN_INSTALL_REVIEW_ROW_PATH = 'preview.pluginInstall.pendingReview';

function readPendingReview(row: ApprovalFieldRow) {
  if (row.kind !== 'value' || row.path !== PLUGIN_INSTALL_REVIEW_ROW_PATH) return null;
  try {
    const parsed = PluginChangePendingReviewResultSchema.safeParse(JSON.parse(row.value));
    return parsed.success && parsed.data.reviewKind === 'installation' ? parsed.data : null;
  } catch {
    return null;
  }
}

/**
 * The evaluated review identifies an installation or an update with changed scope.
 */
export function readPluginInstallApprovalChange(preview: unknown): 'install' | 'update' | null {
  const pendingReview = readPluginInstallApprovalPendingReview(preview);
  if (!pendingReview) return null;
  return pendingReview.reason === 'authorityExpansion' ? 'update' : 'install';
}

/**
 * What an install says it installs before its review names the plugin: the Store or installed plugin's
 * id, the npm package, or the folder or archive it reads.
 */
export function readPluginInstallSourceName(actionArgs: unknown): string | null {
  const parsed = PluginInstallActionInputSchema.safeParse(actionArgs);
  if (!parsed.success) return null;
  if ('source' in parsed.data) {
    const source = parsed.data.source;
    return source.kind === 'git' ? source.locator : source.kind === 'gitCatalog' ? source.itemId : source.pluginId;
  }
  return parsed.data.kind === 'npm' ? parsed.data.path : resolveWorkspacePathBasenameV1(parsed.data.path);
}

/**
 * The install's own source arguments wait in Technical details; the consent names the plugin. A local
 * install passes `path`/`kind`/`dev`; a Store install and an installed plugin's Update pass one `source` selector.
 */
const PLUGIN_INSTALL_SOURCE_ARGUMENT_PATHS: ReadonlySet<string> = new Set(['path', 'kind', 'dev', 'source']);

type PluginInstallPendingReview = Extract<PluginChangePendingReviewResult, { reviewKind: 'installation' }>;

/** Declared ids read as words ("connectedAccounts" → "Connected accounts"). */
function humanizeDeclaredWord(word: string): string {
  const words = word
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_.-]+/g, ' ')
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : word;
}

/** Used by the approval and by the combined install review across Machines. */
export function listPluginInstallConsentFacts(
  pendingReview: PluginInstallPendingReview,
): readonly Readonly<{ key: string; title: string; value: string }>[] {
  const { review, reason, authorityExpansion, currentVersion } = pendingReview;
  const { source, notImported, publisherIdentity } = review;
  const omissions = describePluginContentOmissions(notImported);
  const { authority } = projectPendingInstallationReview(pendingReview);
  const rights = [t('settingsPlugins.installReviewSections.daemonRightsDisclosure')];
  if (authority.lastKnownHostAuthority === 'administrator') {
    rights.push(t('settingsPlugins.installReviewSections.daemonAdministratorLastObserved'));
  } else if (authority.lastKnownHostAuthority === 'unknown') {
    rights.push(t('settingsPlugins.installReviewSections.daemonAdministratorUnknown'));
  }
  if (authority.tailscaledOperator.authorization === 'allowed') {
    rights.push(t('settingsPlugins.installReviewSections.daemonTailscaleLastObserved'));
  }
  const scopeIsVisible = (scope: PluginInstallPendingReview['authorityExpansion'][number]) =>
    reason !== 'authorityExpansion' || authorityExpansion.includes(scope);
  const requiredLabels = [
    ...(scopeIsVisible('requiredHostAccess') ? review.requiredHostAccess.map((entry) => humanizeDeclaredWord(entry.capability)) : []),
    ...(authorityExpansion.includes('connectedAccountPurpose') ? [humanizeDeclaredWord('connectedAccounts')] : []),
  ];
  const scopes = [
    ['settingsPlugins.installReviewSections.requiredAccess', requiredLabels],
    ['settingsPlugins.installReviewSections.optionalAccess', scopeIsVisible('selectedOptionalHostAccess')
      ? review.optionalHostAccess.map((entry) => humanizeDeclaredWord(entry.capability)) : []],
    ['settingsPlugins.installReviewSections.requestInterceptors', scopeIsVisible('requestInterceptor')
      ? review.requestInterceptors.map((entry) => entry.origins.join(', ')) : []],
    ['settingsPlugins.installReviewSections.rawCredentials', scopeIsVisible('rawCredentialAccess')
      ? review.rawCredentialAccess.map((entry) => entry.credentialSlot.title) : []],
  ] as const;
  return [
    {
      key: 'identity',
      title: t('settingsPlugins.installReviewSections.identity'),
      value: [
        `${review.displayName} · ${review.version}`,
        ...(reason === 'authorityExpansion' && currentVersion ? [`${currentVersion} → ${review.version}`] : []),
        ...(publisherIdentity.status === 'unavailable'
          ? []
          : [t('settingsPlugins.installReviewSections.publisherUnverified', publisherIdentity)]),
      ].join('\n'),
    },
    { key: 'daemonRights', title: t('settingsPlugins.installReviewSections.daemonRightsTitle'), value: rights.join(' ') },
    ...(source.kind === 'git' ? [{ key: 'git', title: t('settingsPlugins.gitInstall.mode'),
      value: [source.locator, source.subdirectory, source.resolvedCommit].filter(Boolean).join('\n') }] : []),
    ...(omissions.length ? [{ key: 'notImported', title: t('settingsPlugins.gitInstall.notImported'), value: omissions.join('\n') }] : []),
    ...scopes.flatMap(([key, labels]) => labels.length
      ? [{ key, title: t(key), value: [...new Set(labels)].join(', ') }]
      : []),
  ];
}

/**
 * A plugin-install approval reads as the same simple install consent the in-place Store prompt
 * shows: the plugin, its publisher and the scopes in review. Technical details carry the evaluated review.
 */
export function presentPluginInstallApprovalRows(
  rows: readonly ApprovalFieldRow[],
): readonly ApprovalFieldRow[] {
  if (!rows.some((row) => row.kind === 'value' && row.path === PLUGIN_INSTALL_REVIEW_ROW_PATH)) return rows;
  return rows.flatMap((row): ApprovalFieldRow[] => {
    if (row.kind === 'value' && PLUGIN_INSTALL_SOURCE_ARGUMENT_PATHS.has(row.path)) {
      return [{ ...row, technical: true }];
    }
    const pendingReview = readPendingReview(row);
    if (!pendingReview || row.kind !== 'value') return [row];
    return [
      ...listPluginInstallConsentFacts(pendingReview).map((fact): ApprovalFieldRow => ({
        kind: 'value',
        path: `${row.path}#${fact.key}`,
        title: fact.title,
        value: fact.value,
      })),
      {
        ...row,
        title: pendingReview.review.displayName,
        technical: true,
        entries: row.entries?.map((entry) =>
          entry.value === null ? entry : { ...entry, technical: true as const },
        ),
      },
    ];
  });
}
