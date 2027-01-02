import { readSessionCapabilityNoticeV1, type SessionCapabilityNoticeV1 } from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';

import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { mcpServerRoute, MCP_COLLECTION_ROUTE } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { SKILLS_COLLECTION_ROUTE, skillDisplayName, skillHref } from '@/components/settings/skills/skillsCollectionModel';
import { describeCapabilityNoticeReason, describeRunStartContentOmissions, describeStartWithoutHome, readCapabilityNoticeReason } from '@/components/capabilities/status/capabilityNoticeReason';
import type { TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { t } from '@/text';

type NoticeItem = SessionCapabilityNoticeV1['items'][number];

export type CapabilityNoticePresentation = Readonly<{
  lines: readonly string[];
  href: string;
  linkLabel: string;
  projectSetupRepair?: true;
  technicalDetails: readonly TechnicalDetailsLine[];
}>;

function describeReason(item: NoticeItem): string | null {
  const reason = readCapabilityNoticeReason(item);
  return reason ? describeCapabilityNoticeReason(reason) : null;
}

function isMissingProjectValue(item: NoticeItem): boolean {
  return item.kind === 'project_setup' && item.code === 'project_environment_binding_unavailable';
}

/** The start couldn't read a whole list because the Home was away. */
function isHomeAwayAtStart(item: NoticeItem): boolean {
  return !item.itemId && (item.kind === 'skill' ? item.code === 'skills_unavailable' && item.detail === 'catalog_unreachable'
    : item.kind === 'mcp_server' && item.code === 'mcp_catalog_unavailable' && item.detail === 'unreachable');
}

/** The item stands for everything of its kind, not for one named server, Skill or prompt with a cause of its own. */
function isWholeKind(item: NoticeItem): boolean {
  if (isHomeAwayAtStart(item)) return false;
  switch (item.kind) {
    case 'git_identity':
      return true;
    case 'project_setup':
      return !isMissingProjectValue(item);
    case 'mcp_server':
      return item.code === 'mcp_catalog_unavailable' && !item.itemId;
    case 'prompt_library':
      return item.code === 'prompt_library_unavailable';
    case 'skill':
      return !item.itemId && describeReason(item) === null;
  }
}

/**
 * One sentence for the kinds that are missing as a whole, one quiet line per other skipped item, and one link to
 * where it is fixed: the item's own page when a single item was skipped, otherwise its collection. Null for a message that carries no readable notice.
 */
export function describeCapabilityNotice(event: unknown): CapabilityNoticePresentation | null {
  const notice = readSessionCapabilityNoticeV1(event);
  if (!notice || notice.items.length === 0) return null;
  const wholeKinds = [...new Set(notice.items.filter(isWholeKind).map(item => item.kind))];
  const awayKinds = [...new Set(notice.items.filter(isHomeAwayAtStart).map(item => item.kind))];
  const missingValues = [...new Set(notice.items.filter(isMissingProjectValue).map(item => item.name))];
  const itemLines = notice.items.filter(item => !isWholeKind(item) && !isHomeAwayAtStart(item) && !isMissingProjectValue(item)).map((item) => {
    if (item.code === 'plugin_account_list_failed') return t('capabilities.notice.pluginListUnchecked');
    const name = item.kind === 'skill' && item.itemId ? skillDisplayName(item.name, item.itemId) : item.name;
    const title = item.code === 'plugin_account_census_failed'
      ? t('capabilities.notice.pluginMissing', { name: item.name })
      : item.kind === 'mcp_server'
      ? t('capabilities.notice.couldntStart', { name: item.name })
      : t('capabilities.notice.couldntLoad', { name });
    const reason = describeReason(item);
    return reason ? `${title} · ${reason}` : title;
  });
  const lines = [...(awayKinds.length ? [describeStartWithoutHome(awayKinds)] : []),
    ...(wholeKinds.length ? [describeRunStartContentOmissions(wholeKinds)] : []),
    ...(missingValues.length ? [t('capabilities.notice.projectValuesMissing', { name: missingValues.join(', ') })] : []), ...itemLines];
  const [first] = notice.items;
  const itemId = notice.items.length === 1 ? first.itemId : undefined;
  const technicalDetails = notice.items.flatMap(item => item.requestId ? [
    { key: `${item.requestId}:code`, label: t('approvals.failureTechnicalLabels.causeCode'), value: item.code },
    { key: `${item.requestId}:id`, label: t('approvals.failureTechnicalLabels.requestId'), value: item.requestId },
  ] : []);
  if (first.kind === 'project_setup') {
    return {
      lines, href: '/projects', linkLabel: t('projects.title'), technicalDetails,
      ...(isMissingProjectValue(first) ? { projectSetupRepair: true } : {}),
    };
  }
  if (first.kind === 'git_identity') {
    return { lines, href: SETTINGS_ROUTES.sourceControl, linkLabel: t('settingsSourceControl.gitIdentity.title'), technicalDetails };
  }
  if (first.kind === 'prompt_library') {
    return { lines, href: '/settings/prompts', linkLabel: t('promptLibrary.library'), technicalDetails };
  }
  if (notice.items.every(item => item.code === 'plugin_account_census_failed' || item.code === 'plugin_account_list_failed')) {
    return { lines, href: SETTINGS_ROUTES.plugins, linkLabel: t('settingsPlugins.surfaces.navigationTitle'), technicalDetails };
  }
  return first.kind === 'mcp_server'
    ? { lines, href: itemId ? mcpServerRoute(itemId) : MCP_COLLECTION_ROUTE, linkLabel: t('capabilities.notice.openMcp'), technicalDetails }
    : { lines, href: itemId ? skillHref(itemId) : SKILLS_COLLECTION_ROUTE, linkLabel: t('capabilities.notice.openSkills'), technicalDetails };
}
