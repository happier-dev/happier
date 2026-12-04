/**
 * The Speed tab as mounted: Chrome users and lab runs through `seo/cwv/read`, real users through Happier Analytics
 * `events/web-vitals` when the site names a deployment environment, and a lab run through `seo/cwv/lab-run` only
 * when the person presses Run. A missing Analytics plugin or environment keeps the other lanes and says so in place.
 */
import * as React from 'react';
import {
  ErrorState,
  Stack,
  useExecutePluginAction,
  usePluginHostApi,
} from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import type { SeoAgentIntent } from './model.js';
import { optionalFailure, type SeoOptional } from './sources.js';
import {
  speedLanes,
  type SeoCwvMetric,
  type SeoCwvRead,
  type SeoLabRun,
  type SeoRumRow,
} from './speedModel.js';
import {
  SeoSpeedTab,
  type SeoFormFactor,
  type SeoLabStart,
  type SeoSpeedMarker,
} from './Speed.js';
import { useSeoRead } from './useSeoRead.js';

const DAY = 86_400_000;
const WINDOW_DAYS = 28;
const ANALYTICS = {
  pluginId: 'happier.telemetry',
  localId: 'events/web-vitals',
};
const action = (localId: string) => ({ pluginId: SEO_PLUGIN_ID, localId });

function optional<T>(
  read: ReturnType<typeof useSeoRead<T>>[0],
): SeoOptional<T> {
  if (read.kind === 'failed') return optionalFailure({ code: read.code });
  return read;
}

function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

const LAB_REFUSALS: Readonly<Record<string, string>> = {
  managed_lab_runner_unavailable:
    'Local Chrome runs are not available yet. Choose PageSpeed Insights.',
  unsupported_lab_form_factor: 'Lab runs measure phone or desktop only.',
};

export function SeoSiteSpeed(
  props: Readonly<{
    site: Site;
    now: number;
    pages: readonly string[];
    markers: readonly SeoSpeedMarker[];
    onAgent: (intent: SeoAgentIntent) => void;
  }>,
) {
  const { site, now } = props;
  const host = usePluginHostApi();
  const [metric, setMetric] = React.useState<SeoCwvMetric>('lcp');
  const [formFactor, setFormFactor] = React.useState<SeoFormFactor>('PHONE');
  const [start, setStart] = React.useState<SeoLabStart>(() => ({
    page: site.baseUrl,
    pages: props.pages.length ? props.pages : [site.baseUrl],
    formFactor: 'PHONE',
    runner: 'psi',
  }));
  const [openRunId, setOpenRunId] = React.useState<string | null>(null);
  const [labNote, setLabNote] = React.useState<string | null>(null);
  const today = Math.floor(now / DAY) * DAY;

  const [cwvRead, retryCwv] = useSeoRead(
    (signal) =>
      host.executeAction(
        action(SEO_ACTION_IDS.cwvRead),
        { siteId: site.id, url: start.page, formFactor } as never,
        { signal },
      ) as Promise<SeoCwvRead>,
    [host, site.id, start.page, formFactor],
    true,
  );
  const environmentId = site.environmentId ?? null;
  const [rumRead] = useSeoRead(
    environmentId
      ? async (signal) => {
          const rows: SeoRumRow[] = [];
          const path = pathOf(start.page);
          for (let offset = 0; ;) {
            const page = (await host.executeAction(
              ANALYTICS,
              {
                serverId: site.serverId,
                environmentId,
                since: today - WINDOW_DAYS * DAY,
                until: today + DAY,
                bucketMs: DAY,
                offset,
              } as never,
              { signal },
            )) as {
              rows: readonly (SeoRumRow & { path: string | null })[];
              hasMore: boolean;
            };
            rows.push(...page.rows.filter((row) => row.path === path));
            if (!page.hasMore) return rows;
            offset += page.rows.length;
          }
        }
      : null,
    [host, site.serverId, environmentId, start.page, today],
  );
  const rum: SeoOptional<readonly SeoRumRow[]> = environmentId
    ? optional(rumRead)
    : {
        kind: 'unavailable',
        reason: 'notConnected',
        code: 'seo_site_environment_missing',
      };

  const lab = useExecutePluginAction(action(SEO_ACTION_IDS.cwvLabRun));
  const running = lab.execution.status === 'pending' ? { run: 1, of: 1 } : null;
  const cwv = optional(cwvRead);
  const runs: readonly SeoLabRun[] = cwv.kind === 'ready' ? cwv.value.lab : [];

  async function runLab() {
    setLabNote(null);
    const outcome = await lab.execute({
      siteId: site.id,
      url: start.page,
      formFactor: start.formFactor,
      runner: start.runner,
    });
    if (outcome.status !== 'success') return;
    const result = outcome.result as
      | { status: 'measured'; run: SeoLabRun }
      | { status: 'rate_limited' }
      | { status: 'unavailable'; cause: string };
    if (result.status === 'measured') {
      setFormFactor(start.formFactor);
      setStart(current => ({ ...current, formFactor: start.formFactor }));
      setOpenRunId(result.run.id);
      retryCwv();
    } else if (result.status === 'rate_limited') {
      setLabNote(
        'PageSpeed Insights is busy right now. Try again in a minute.',
      );
    } else {
      setLabNote(LAB_REFUSALS[result.cause] ?? result.cause);
    }
  }

  const labError =
    lab.execution.status === 'error' ||
    lab.execution.status === 'outcomeUnknown'
      ? lab.execution
      : null;
  return (
    <Stack gap="medium">
      {cwvRead.kind === 'failed' ? (
        <ErrorState
          title="Speed history could not be read"
          description={cwvRead.message}
          details={cwvRead.code}
          onRetry={retryCwv}
        />
      ) : null}
      {labError ? (
        <ErrorState title={labError.message} details={labError.code} />
      ) : labNote ? (
        <ErrorState title="The lab run did not start" description={labNote} />
      ) : null}
      <SeoSpeedTab
        metric={metric}
        onMetricChange={setMetric}
        formFactor={formFactor}
        onFormFactorChange={(value) => {
          setFormFactor(value);
          setStart((current) => ({ ...current, formFactor: value }));
        }}
        lanes={speedLanes({ metric, rum, cwv, running, now })}
        axis={Array.from(
          { length: WINDOW_DAYS },
          (_, index) => today - (WINDOW_DAYS - 1 - index) * DAY,
        )}
        markers={props.markers}
        runs={runs}
        running={running}
        start={start}
        onStartChange={setStart}
        onRunLab={runLab}
        openRunId={openRunId}
        onOpenRun={setOpenRunId}
        onLaneAction={(lane) => {
          if (lane === 'rum')
            props.onAgent({
              skill: 'seo-growth',
              title: 'Add Happier Analytics',
              prompt: `Use the seo-growth skill to add Happier Analytics Web Vitals to ${site.displayName} and link the site to its deployment environment.`,
            });
          else retryCwv();
        }}
        onFixWithAgent={(run) =>
          props.onAgent({
            skill: 'seo-regressions',
            title: `Speed up ${pathOf(run.url)}`,
            prompt: `Use the seo-regressions skill to fix the lab run ${run.id} for ${run.url} (${run.strategy}). Blocking time stands in for INP in the lab; check LCP, blocking time and CLS against the previous deploy.`,
          })
        }
      />
    </Stack>
  );
}
