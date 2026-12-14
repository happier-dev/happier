import { formatSeoNumber } from './seoIntlCache.js';
/**
 * Crawl and indexation: the graph-backed findings at a glance (opening each in the Audit list), AI and other
 * crawlers by purpose with their vendor mark, llms.txt (experimental), the read-only Search Console URL Inspection,
 * and the Search sources sheet with IndexNow receipts per host. Typed props only.
 */
import * as React from 'react';
import {
  Badge,
  Button,
  DetailsPane,
  DetailsPaneFooter,
  HappierBrandMark,
  Item,
  ItemGroup,
  Row,
  Stack,
  Text,
  usePluginTheme,
} from '@happier-dev/plugin-ui';
import {
  FINDING_GROUP_TITLES,
  LLMS_STATUS,
  PURPOSE_LINES,
  PURPOSE_TITLES,
  botsByPurpose,
  receiptLine,
  type SeoFindingSummary,
  type SeoIndexNowReceipt,
  type SeoInspection,
  type SeoLlmsDocument,
} from './crawlModel.js';
import { SOURCE_SETUP } from './sources.js';

export function SeoLinkGraph(
  props: Readonly<{
    summary: readonly SeoFindingSummary[];
    pages: number | null;
    onOpenIssue: (id: string) => void;
  }>,
) {
  return (
    <ItemGroup
      title="Links, rendering and structured data"
      description={
        props.pages === null
          ? 'Crawl the site to check its links.'
          : `Read from the ${formatSeoNumber(props.pages)} pages already crawled. Checking links costs no new requests.`
      }
      testID="seo-link-graph"
    >
      {props.summary.map(({ group, issues }) => (
        <Item
          key={group}
          title={FINDING_GROUP_TITLES[group]}
          subtitle={
            issues.length
              ? issues
                  .slice(0, 3)
                  .map((issue) => issue.title)
                  .join(' · ')
              : 'Nothing found'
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

function VendorMark(props: Readonly<{ vendor: string }>) {
  const theme = usePluginTheme();
  return (
    <HappierBrandMark
      displayName={props.vendor}
      size="small"
      theme={theme}
      externallyLabelled
    />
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
  return (
    <Stack gap="large" testID="seo-ai-bots">
      {botsByPurpose(props.bots).map(({ purpose, rows }) => (
        <ItemGroup
          key={purpose}
          title={PURPOSE_TITLES[purpose]}
          description={PURPOSE_LINES[purpose]}
          testID={`seo-bots-${purpose}`}
        >
          {rows.length === 0 ? (
            <Text
              variant="meta"
              tone="secondary"
              value="No crawler for this purpose in this crawl."
            />
          ) : (
            rows.map((row) => (
              <Item
                key={row.agent}
                title={row.agent}
                subtitle={row.vendor}
                icon={<VendorMark vendor={row.vendor} />}
                detail={row.allowed ? 'Allowed' : 'Blocked'}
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
        description="A short guide to the site for AI assistants. No search engine promises to read it."
        action={<Badge tone="secondary">Experimental</Badge>}
        testID="seo-llms"
      >
        <Item
          title="Status"
          detail={
            props.llms ? LLMS_STATUS[props.llms.status] : 'Not checked yet'
          }
        />
        {props.llms?.brokenLinks.length ? (
          <Item
            title="Links that returned errors"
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
    }> | null;
    onClose: () => void;
    onFixCanonical: () => void;
  }>,
) {
  const { inspection } = props;
  return (
    <DetailsPane
      open
      title="Inspect in Search Console"
      subtitle={props.url}
      onClose={props.onClose}
    >
      <Stack gap="large" testID="seo-url-inspection">
        {props.unavailable ? (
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
                  ? 'Google chose a different canonical.'
                  : (inspection.coverage ?? undefined)
              }
            >
              <Row gap="large" wrap>
                <Stack gap="none" grow>
                  <Text
                    variant="meta"
                    tone="secondary"
                    value="Declared canonical"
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
                    value="Google-selected canonical"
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
            <ItemGroup title="Crawl" surface="none">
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
            value="Reading Search Console"
          />
        )}
        <Text
          variant="meta"
          tone="secondary"
          value="Google has no API to request indexing of a normal page. Fix the page or its canonical; the next crawl picks it up."
        />
      </Stack>
      {inspection?.canonicalDiffers ? (
        <DetailsPaneFooter>
          <Button
            title="Fix canonical with agent"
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
    onEditIndexNow: () => void;
    onRetry: (deploymentId: string, host: string, receiptRevision?: number) => void;
  }>,
) {
  const { sources } = props;
  return (
    <Stack gap="large" testID="seo-search-sources">
      <ItemGroup
        title="Search sources"
        description="Where positions and clicks come from, and who hears about changed pages."
      >
        <Item
          title="Google Search Console"
          subtitle={
            sources.gsc
              ? [
                  sources.gsc.property,
                  sources.gsc.through && `data through ${sources.gsc.through}`,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : SOURCE_SETUP.gsc.line
          }
          {...(sources.gsc
            ? { detail: 'Connected' }
            : {
                accessory: (
                  <Button
                    title="Connect"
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
              : 'Not connected. Import your sites from Search Console, or paste an API key; it is kept in Secrets. Bing columns show a dash until then, never 0.'
          }
          {...(sources.bing
            ? { detail: 'Connected' }
            : {
                accessory: (
                  <Button
                    title="Connect Bing"
                    variant="secondary"
                    size="small"
                    onPress={() => props.onConnect('bing')}
                  />
                ),
              })}
        />
        <Item
          title="IndexNow after each deploy"
          subtitle="Tells Bing and others which pages changed. Google doesn't read IndexNow; it uses your sitemap."
          detail={sources.indexNow ? 'On' : 'Off'}
          onPress={props.onEditIndexNow}
          showChevron
        />
      </ItemGroup>
      {sources.indexNow ? (
        <ItemGroup
          title="Receipts"
          description="Changed pages only, never the whole site. Accepted means accepted for processing, not indexed."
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
            <Text variant="meta" tone="secondary" value="Reading receipts" />
          ) : props.receipts.length === 0 ? (
            <Text
              variant="meta"
              tone="secondary"
              value="Receipts appear after the next deploy."
            />
          ) : (
            props.receipts.map((receipt) => (
              <Stack key={receipt.deploymentId} gap="xsmall">
                <Text variant="meta" tone="secondary" value={receipt.label} />
                {receipt.hosts.length === 0 ? (
                  <Text
                    variant="label"
                    tone="secondary"
                    value="Nothing changed, not sent"
                  />
                ) : (
                  receipt.hosts.map((host) => {
                    const line = receiptLine(host);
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
                            title="Retry"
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
