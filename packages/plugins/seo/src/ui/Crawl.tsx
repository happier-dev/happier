import { useSeoWords } from './useSeoWords.js';
import { formatSeoNumber } from './seoIntlCache.js';
/**
 * Crawl and indexation: the graph-backed findings at a glance (opening each in the Audit list), AI and other
 * crawlers by purpose with their vendor mark, llms.txt (experimental), the read-only Search Console URL Inspection,
 * and the Search sources sheet with IndexNow receipts per host. Typed props only.
 */
import * as React from 'react';
import {
  Action,
  Badge,
  Button,
  DetailsPane,
  DetailsPaneFooter,
  Item,
  ItemGroup,
  Row,
  Stack,
  Text,
  usePluginTranslation,
} from '@happier-dev/plugin-ui';
import {
  findingGroupTitles,
  llmsStatus,
  purposeLines,
  purposeTitles,
  botsByPurpose,
  receiptLine,
  type SeoFindingSummary,
  type SeoIndexNowReceipt,
  type SeoInspection,
  type SeoLlmsDocument,
} from './crawlModel.js';
import { SECTION_INSET, VendorMark } from './parts.js';
import { sourceSetup } from './sources.js';
import type { SeoFailure } from './useSeoRead.js';

export function SeoLinkGraph(
  props: Readonly<{
    summary: readonly SeoFindingSummary[];
    pages: number | null;
    onOpenIssue: (id: string) => void;
  }>,
) {
  const words = useSeoWords();
  const { text } = words;
  return (
    <ItemGroup
      title={text('plugins.seo.ui.linksRenderingAndStructuredData', 'Links, rendering and structured data')}
      description={
        props.pages === null
          ? text('plugins.seo.ui.crawlTheSiteToCheck', 'Crawl the site to check its links.')
          : text('plugins.seo.ui.readFromThePagesAlready', 'Read from the {count} pages already crawled. Checking links costs no new requests.', { count: formatSeoNumber(props.pages, words.locale) })
      }
      testID="seo-link-graph"
    >
      {props.summary.map(({ group, issues }) => (
        <Item
          key={group}
          title={findingGroupTitles(text)[group]}
          subtitle={
            issues.length
              ? issues
                  .slice(0, 3)
                  .map((issue) => issue.title)
                  .join(' · ')
              : text('plugins.seo.ui.nothingFound', 'Nothing found')
          }
          detail={issues.length ? String(issues.length) : undefined}
          {...(issues.some((issue) => issue.severity === 'Critical')
            ? { detailTone: 'danger' as const }
            : {})}
          {...(issues[0]
            ? {
                onPress: () => props.onOpenIssue(issues[0]!.id),
                showChevron: true,
              }
            : {})}
        />
      ))}
    </ItemGroup>
  );
}

export function SeoAiBots(
  props: Readonly<{
    bots: readonly Readonly<{
      agent: string;
      purpose: string;
      allowed: boolean;
    }>[];
    llms: SeoLlmsDocument | null;
  }>,
) {
  const text = usePluginTranslation();
  return (
    <Stack gap="large" testID="seo-ai-bots">
      {botsByPurpose(props.bots).map(({ purpose, rows }) => (
        <ItemGroup
          key={purpose}
          title={purposeTitles(text)[purpose]}
          description={purposeLines(text)[purpose]}
          testID={`seo-bots-${purpose}`}
        >
          {rows.length === 0 ? (
            <Stack style={SECTION_INSET}>
              <Text
                variant="meta"
                tone="secondary"
                value={text('plugins.seo.ui.noCrawlerForThisPurpose', 'No crawler for this purpose in this crawl.')}
              />
            </Stack>
          ) : (
            rows.map((row) => (
              <Item
                key={row.agent}
                title={row.agent}
                subtitle={row.vendor}
                icon={<VendorMark vendor={row.vendor} />}
                detail={row.allowed ? text('plugins.seo.ui.allowed', 'Allowed') : text('plugins.seo.ui.blocked', 'Blocked')}
                {...(!row.allowed && purpose === 'ai_search'
                  ? { detailTone: 'warning' as const }
                  : {})}
              />
            ))
          )}
        </ItemGroup>
      ))}
      <ItemGroup
        title="llms.txt"
        description={text('plugins.seo.ui.aShortGuideToThe', 'A short guide to the site for AI assistants. No search engine promises to read it.')}
        action={<Badge tone="secondary">{text('plugins.seo.ui.experimental', 'Experimental')}</Badge>}
        testID="seo-llms"
      >
        <Item
          title={text('plugins.seo.ui.status', 'Status')}
          detail={
            props.llms ? llmsStatus(text)[props.llms.status] : text('plugins.seo.ui.notCheckedYet', 'Not checked yet')
          }
        />
        {props.llms?.brokenLinks.length ? (
          <Item
            title={text('plugins.seo.ui.linksThatReturnedErrors', 'Links that returned errors')}
            detail={String(props.llms.brokenLinks.length)}
            detailTone="warning"
          />
        ) : null}
      </ItemGroup>
    </Stack>
  );
}

/**
 * Search Console URL Inspection, read only: status, canonical, last crawl. There is no "request indexing" control:
 * Google has no API for it on a normal page, so the fix is the page itself and the next crawl.
 */
export function SeoUrlInspection(
  props: Readonly<{
    url: string;
    inspection: SeoInspection | null;
    unavailable: Readonly<{
      line: string;
      action?: Readonly<{ title: string; onPress: () => void }>;
    }> | Readonly<{ failure: SeoFailure; onRetry: () => void }> | null;
    onClose: () => void;
    onFixCanonical: () => void;
  }>,
) {
  const text = usePluginTranslation();
  const { inspection } = props;
  return (
    <DetailsPane
      open
      title={text('plugins.seo.ui.inspectInSearchConsole', 'Inspect in Search Console')}
      subtitle={props.url}
      onClose={props.onClose}
    >
      <Stack gap="large" testID="seo-url-inspection">
        {props.unavailable && 'failure' in props.unavailable ? (
          <Action.Failure execution={props.unavailable.failure} onRetry={props.unavailable.onRetry} />
        ) : props.unavailable ? (
          <Stack gap="small" align="flex-start">
            <Text variant="label" value={props.unavailable.line} />
            {props.unavailable.action ? (
              <Button
                title={props.unavailable.action.title}
                variant="secondary"
                onPress={props.unavailable.action.onPress}
              />
            ) : null}
          </Stack>
        ) : inspection ? (
          <>
            <ItemGroup
              title={inspection.verdict}
              surface="none"
              description={
                inspection.canonicalDiffers
                  ? text('plugins.seo.ui.googleChoseADifferentCanonical', 'Google chose a different canonical.')
                  : (inspection.coverage ?? undefined)
              }
            >
              <Row gap="large" wrap>
                <Stack gap="none" grow>
                  <Text
                    variant="meta"
                    tone="secondary"
                    value={text('plugins.seo.ui.declaredCanonical', 'Declared canonical')}
                  />
                  <Text
                    variant="label"
                    value={inspection.declaredCanonical ?? '—'}
                    selectable
                  />
                </Stack>
                <Stack gap="none" grow>
                  <Text
                    variant="meta"
                    tone="secondary"
                    value={text('plugins.seo.ui.googleSelectedCanonical', 'Google-selected canonical')}
                  />
                  <Text
                    variant="label"
                    tone={inspection.canonicalDiffers ? 'warning' : 'neutral'}
                    value={inspection.googleCanonical ?? '—'}
                    selectable
                  />
                </Stack>
              </Row>
            </ItemGroup>
            <ItemGroup title={text('plugins.seo.ui.crawl', 'Crawl')} surface="none">
              {inspection.facts.map((fact) => (
                <Stack key={fact.label} gap="none">
                  <Text variant="meta" tone="secondary" value={fact.label} />
                  <Text variant="label" value={fact.value} />
                </Stack>
              ))}
            </ItemGroup>
          </>
        ) : (
          <Text
            variant="meta"
            tone="secondary"
            value={text('plugins.seo.ui.readingSearchConsole', 'Reading Search Console')}
          />
        )}
        <Text
          variant="meta"
          tone="secondary"
          value={text('plugins.seo.ui.googleHasNoApiTo', 'Google has no API to request indexing of a normal page. Fix the page or its canonical; the next crawl picks it up.')}
        />
      </Stack>
      {inspection?.canonicalDiffers ? (
        <DetailsPaneFooter>
          <Button
            title={text('plugins.seo.ui.fixCanonicalWithAgent', 'Fix canonical with agent')}
            onPress={props.onFixCanonical}
          />
        </DetailsPaneFooter>
      ) : null}
    </DetailsPane>
  );
}

export type SeoSearchSource = Readonly<{
  gsc: Readonly<{ property: string; through: string | null }> | null;
  bing: Readonly<{ property: string }> | null;
  indexNow: boolean;
}>;

export function SeoSearchSources(
  props: Readonly<{
    sources: SeoSearchSource;
    /** Null while the receipts are being read. */
    receipts: readonly SeoIndexNowReceipt[] | null;
    retrying: string | null;
    /** Send the latest deploy's changed pages; null when it already has a receipt or there is no deploy. */
    submit?: Readonly<{ title: string; busy: boolean; onPress: () => void }> | null;
    onConnect: (source: 'gsc' | 'bing') => void;
    onEditGscDaily?: () => void;
    onEditIndexNow: () => void;
    onRetry: (deploymentId: string, host: string, receiptRevision?: number) => void;
  }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const { sources } = props;
  return (
    <Stack gap="large" testID="seo-search-sources">
      <ItemGroup
        title={text('plugins.seo.ui.searchSources', 'Search sources')}
        description={text('plugins.seo.ui.wherePositionsAndClicksCome', 'Where positions and clicks come from, and who hears about changed pages.')}
      >
        <Item
          title="Google Search Console"
          subtitle={
            sources.gsc
              ? [
                  sources.gsc.property,
                  sources.gsc.through && text('plugins.seo.ui.dataThrough', 'data through {date}', { date: sources.gsc.through }),
                ]
                  .filter(Boolean)
                  .join(' · ')
              : sourceSetup(text).gsc.line
          }
          {...(sources.gsc
            ? {
                detail: text('plugins.seo.ui.connected', 'Connected'),
                accessory: props.onEditGscDaily ? (
                  <Button
                    title={text('plugins.seo.ui.syncSearchConsoleDaily', 'Sync Search Console daily')}
                    variant="secondary"
                    size="small"
                    onPress={props.onEditGscDaily}
                  />
                ) : null,
              }
            : {
                accessory: (
                  <Button
                    title={text('plugins.seo.ui.connect', 'Connect')}
                    variant="secondary"
                    size="small"
                    onPress={() => props.onConnect('gsc')}
                  />
                ),
              })}
        />
        <Item
          title="Bing Webmaster Tools"
          subtitle={
            sources.bing
              ? sources.bing.property
              : text('plugins.seo.ui.notConnectedImportYourSites', 'Not connected. Import your sites from Search Console, or paste an API key; it is kept in Secrets. Bing columns show a dash until then, never 0.')
          }
          {...(sources.bing
            ? {
                detail: text('plugins.seo.ui.connected', 'Connected'),
                accessory: (
                  <Button
                    title={text('plugins.seo.ui.changeAccount', 'Change account')}
                    variant="secondary"
                    size="small"
                    onPress={() => props.onConnect('bing')}
                  />
                ),
              }
            : {
                accessory: (
                  <Button
                    title={text('plugins.seo.ui.connectBing', 'Connect Bing')}
                    variant="secondary"
                    size="small"
                    onPress={() => props.onConnect('bing')}
                  />
                ),
              })}
        />
        <Item
          title={text('plugins.seo.ui.indexnowAfterEachDeploy', 'IndexNow after each deploy')}
          subtitle={text('plugins.seo.ui.tellsBingAndOthersWhich', "Tells Bing and others which pages changed. Google doesn't read IndexNow; it uses your sitemap.")}
          detail={sources.indexNow ? text('plugins.seo.ui.on', 'On') : text('plugins.seo.ui.off', 'Off')}
          onPress={props.onEditIndexNow}
          showChevron
        />
      </ItemGroup>
      {sources.indexNow ? (
        <ItemGroup
          title={text('plugins.seo.ui.receipts', 'Receipts')}
          description={text('plugins.seo.ui.changedPagesOnlyNeverThe', 'Changed pages only, never the whole site. Accepted means accepted for processing, not indexed.')}
          testID="seo-indexnow-receipts"
          {...(props.submit
            ? {
                action: (
                  <Button
                    title={props.submit.title}
                    variant="secondary"
                    size="small"
                    busy={props.submit.busy}
                    onPress={props.submit.onPress}
                  />
                ),
              }
            : {})}
        >
          {props.receipts === null ? (
            <Stack style={SECTION_INSET}>
              <Text variant="meta" tone="secondary" value={text('plugins.seo.ui.readingReceipts', 'Reading receipts')} />
            </Stack>
          ) : props.receipts.length === 0 ? (
            <Stack style={SECTION_INSET}>
              <Text
                variant="meta"
                tone="secondary"
                value={text('plugins.seo.ui.receiptsAppearAfterTheNext', 'Receipts appear after the next deploy.')}
              />
            </Stack>
          ) : (
            props.receipts.map((receipt) => (
              <Stack key={receipt.deploymentId} gap="xsmall" style={SECTION_INSET}>
                <Text variant="meta" tone="secondary" value={receipt.label} />
                {receipt.hosts.length === 0 ? (
                  <Text
                    variant="label"
                    tone="secondary"
                    value={text('plugins.seo.ui.nothingChangedNotSent', 'Nothing changed, not sent')}
                  />
                ) : (
                  receipt.hosts.map((host) => {
                    const line = receiptLine(host, words);
                    return (
                      <Row
                        key={host.host}
                        gap="medium"
                        align="center"
                        testID={`seo-receipt-${receipt.deploymentId}-${host.host}`}
                      >
                        <Stack grow>
                          <Text variant="label" value={host.host} />
                        </Stack>
                        <Text
                          variant="label"
                          tone={line.tone}
                          value={line.text}
                        />
                        {line.retry && receipt.retryable ? (
                          <Button
                            title={text('plugins.seo.ui.retry', 'Retry')}
                            variant="plain"
                            size="small"
                            busy={
                              props.retrying ===
                              `${receipt.deploymentId}:${host.host}`
                            }
                            onPress={() =>
                              host.receiptRevision === undefined
                                ? props.onRetry(receipt.deploymentId, host.host)
                                : props.onRetry(receipt.deploymentId, host.host, host.receiptRevision)
                            }
                          />
                        ) : null}
                      </Row>
                    );
                  })
                )}
              </Stack>
            ))
          )}
        </ItemGroup>
      ) : null}
    </Stack>
  );
}
