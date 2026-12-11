import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { openSessionAuthoringSeed } from '@/sync/ops/actions/openSessionAuthoringSeed';
import type { CommunityIndexReportV1 } from '@/sync/ops/home/communityIndexModerationOperations';
import { t } from '@/text';

type ReportKind = CommunityIndexReportV1['kind'];

export function communityReportKindLabel(kind: ReportKind): string {
  switch (kind) {
    case 'abuse':
      return t('homeGovernance.communityReports.kindAbuse');
    case 'malware':
      return t('homeGovernance.communityReports.kindMalware');
    case 'impersonation':
      return t('homeGovernance.communityReports.kindImpersonation');
    case 'copyright_dmca':
      return t('homeGovernance.communityReports.kindCopyright');
    case 'appeal_counter_notice':
      return t('homeGovernance.communityReports.kindAppeal');
  }
}

/** The one report-triage entry: exact Home lifetime, ordinary read-only draft, and its Action admission. */
export function openCommunityReportTriage(
  report: CommunityIndexReportV1,
  accountLifetime: ServerAccountScopeLifetime,
) {
  return openSessionAuthoringSeed({
    seed: {
      prompt: `${t('homeGovernance.communityReports.triagePrompt', {
        listing: report.slug,
        kind: communityReportKindLabel(report.kind),
        details: report.details,
      })}\n\n<report-identity>${report.id}</report-identity>`,
      permissionMode: 'read-only',
    },
    scope: accountLifetime.scope,
    accountLifetime,
    isCurrent: () => accountLifetime.isCurrent(),
  });
}
