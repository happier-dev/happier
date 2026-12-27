/** Speed reads product Web Vitals for a linked deployment environment and keeps Chrome field data and lab runs independent. */
import { useSeoWords } from './useSeoWords.js';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import { deploymentProductAnalyticsReader, TELEMETRY_ANALYTICS_SCHEMAS_V1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import * as React from 'react';
import {
  Action,
  ErrorState,
  Stack,
  useExecutePluginAction,
  usePluginHostApi,
} from '@happier-dev/plugin-ui';
import type { Site } from '../sites.js';
import { SEO_ACTION_IDS, SEO_PLUGIN_ID } from '../seoActionIds.js';
import { PERIOD_DAYS, type SeoAgentIntent, type SeoPeriod } from './model.js';
import { optionalFailure, sourceSetup, type SeoOptional } from './sources.js';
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
  type SeoLabRunner,
  type SeoLabStart,
  type SeoSpeedMarker,
} from './Speed.js';
import { useSeoRead } from './useSeoRead.js';
import type { SeoSpeedDemand } from './historyReads.js';

const DAY = 86_400_000;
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

type SeoSpeedNote = Readonly<{
  line: string;
  action?: Readonly<{ title: string; onPress: () => unknown }>;
}>;

const labRefusals = (text: PluginTranslate): Readonly<Record<string, string>> => ({
  unsupported_lab_form_factor: text('plugins.seo.ui.labRunsMeasurePhoneOr', 'Lab runs measure phone or desktop only.'),
  psi_key_required: text('plugins.seo.ui.pagespeedInsightsNeedsAKey', 'PageSpeed Insights needs a Google API key on this Machine.'),
  hosted_psi_setup_required: text('plugins.seo.ui.pagespeedInsightsIsUnavailableOn', 'PageSpeed Insights is unavailable on this Home. Ask the Home administrator to configure it.'),
});

/** What `cwv/sync` answered when it brought no new periods, in words. */
const fieldNotes = (text: PluginTranslate): Readonly<Record<string, string>> => ({
  crux_key_required: text('plugins.seo.ui.chromeFieldDataNeedsA', 'Chrome field data needs a CrUX API key on this Machine.'),
  hosted_crux_key_required: text('plugins.seo.ui.chromeFieldDataIsUnavailable', 'Chrome field data is unavailable on this Home. Ask the Home administrator to configure it.'),
  rate_limited: text('plugins.seo.ui.cruxIsBusyRightNow', 'CrUX is busy right now. Try again in a minute.'),
  no_field_data: text('plugins.seo.ui.chromeHasNo28Day', 'Chrome has no 28-day data for this page yet. It appears once enough Chrome users visit.'),
});

function SpeedNote(props: Readonly<{ note: SeoSpeedNote }>) {
  const { note } = props;
  return (
    <ErrorState
      kind="unavailable"
      layout="line"
      title={note.line}
      {...(note.action
        ? { retryLabel: note.action.title, onRetry: note.action.onPress }
        : {})}
    />
  );
}

export function SeoSiteSpeed(
  props: Readonly<{
    site: Site;
    now: number;
    period: SeoPeriod;
    pages: readonly string[];
    markers: readonly SeoSpeedMarker[];
    onAgent: (intent: SeoAgentIntent) => void;
    onDemand: (demand: SeoSpeedDemand) => void;
    demand: SeoSpeedDemand | undefined;
    homeRevision: number;
    machineRead: SeoCwvRead | undefined;
    machineLive: boolean;
  }>,
) {
  const words = useSeoWords();
  const { text } = words;
  const { site, now } = props;
  const host = usePluginHostApi();
  const [metric, setMetric] = React.useState<SeoCwvMetric>('lcp');
  const [formFactor, setFormFactor] = React.useState<SeoFormFactor>('PHONE');
  const [labSelection, setLabSelection] = React.useState<Omit<SeoLabStart, 'pages'>>(() => ({
    page: site.baseUrl,
    formFactor: 'PHONE',
    runner: 'psi',
  }));
  const start: SeoLabStart = {
    ...labSelection,
    pages: props.pages.length ? props.pages : [site.baseUrl],
  };
  const [openRunId, setOpenRunId] = React.useState<string | null>(null);
  const [labNote, setLabNote] = React.useState<SeoSpeedNote | null>(null);
  const [fieldNote, setFieldNote] = React.useState<SeoSpeedNote | null>(null);
  const today = Math.floor(now / DAY) * DAY;
  const windowDays = PERIOD_DAYS[props.period];
  const since = today - (windowDays - 1) * DAY;

  const { onDemand } = props;
  React.useLayoutEffect(() => {
    onDemand({ url: start.page, formFactor });
  }, [onDemand, start.page, formFactor]);
  const machineRead = props.demand?.url === start.page && props.demand.formFactor === formFactor
    ? props.machineRead : undefined;
  const [placedRead, retryCwv] = useSeoRead(
    machineRead ? null : (signal) =>
      host.executeAction(
        action(SEO_ACTION_IDS.cwvRead),
        { siteId: site.id, url: start.page, formFactor } as never,
        { signal },
      ) as Promise<SeoCwvRead>,
    [host, site.id, start.page, formFactor, props.homeRevision],
    true,
  );
  const cwvRead = machineRead ? { kind: 'ready' as const, value: machineRead } : placedRead;
  const environmentId = site.environmentId ?? null;
  const [rumRead] = useSeoRead(
    environmentId
      ? async (signal) => {
          const rows: SeoRumRow[] = [];
          const path = pathOf(start.page);
          const device = formFactor === 'PHONE' ? 'mobile' : 'desktop';
          const vital = metric.toUpperCase() as Uppercase<SeoCwvMetric>;
          const address = { serverId: site.serverId, environmentId };
          const read = deploymentProductAnalyticsReader(host, address, signal);
          for (let offset = 0; ;) {
            signal.throwIfAborted();
            const result = TELEMETRY_ANALYTICS_SCHEMAS_V1.webVitals.result.safeParse(await read({
              operation: 'webVitals',
              input: { ...address, since, until: today + DAY, bucketMs: DAY, groupBy: 'page', path, device, metric: vital, offset },
            }));
            if (!result.success || (result.data.hasMore && result.data.rows.length === 0))
              throw new PluginError({ code: 'analytics_result_unavailable' });
            const { rows: resultRows, hasMore } = result.data;
            rows.push(...resultRows);
            if (!hasMore) return rows;
            offset += resultRows.length;
          }
        }
      : null,
    [host, site.serverId, environmentId, start.page, since, today, formFactor, metric],
    true,
  );
  const rum: SeoOptional<readonly SeoRumRow[]> = environmentId
    ? optional(rumRead)
    : {
        kind: 'unavailable',
        reason: 'notConnected',
        code: 'seo_site_environment_missing',
      };

  const lab = useExecutePluginAction(action(SEO_ACTION_IDS.cwvLabRun));
  const fieldSync = useExecutePluginAction(action(SEO_ACTION_IDS.cwvSync));
  const running = lab.execution.status === 'pending' ? { run: 1, of: 1 } : null;
  const cwv = optional(cwvRead);
  const runs: readonly SeoLabRun[] = cwv.kind === 'ready' ? cwv.value.lab : [];

  const setUpKey = (ask: Readonly<{ title: string; prompt: string }>) => ({
    title: text('plugins.seo.ui.setUpWithAgent', 'Set up with agent'),
    onPress: () => props.onAgent({ skill: 'seo-growth', ...ask }),
  });

  async function runLab(runner: SeoLabRunner = start.runner) {
    setLabNote(null);
    const outcome = await lab.execute({
      siteId: site.id,
      url: start.page,
      formFactor: start.formFactor,
      runner,
    });
    if (outcome.status !== 'success') return;
    const result = outcome.result as
      | { status: 'measured'; run: SeoLabRun }
      | { status: 'rate_limited' }
      | { status: 'unavailable'; cause: string };
    if (result.status === 'measured') {
      setFormFactor(start.formFactor);
      setLabSelection(current => ({ ...current, formFactor: start.formFactor }));
      setOpenRunId(result.run.id);
      if (!machineRead || !props.machineLive) retryCwv();
    } else if (result.status === 'rate_limited') {
      setLabNote({ line: text('plugins.seo.ui.pagespeedInsightsIsBusyRight', 'PageSpeed Insights is busy right now. Try again in a minute.') });
    } else if (result.cause === 'lighthouse_missing' || result.cause === 'chrome_missing') {
      // The same page and device can still run on PageSpeed Insights.
      setLabNote({
        line: result.cause === 'chrome_missing' ? sourceSetup(text).lab.line
          : text('plugins.seo.ui.installLighthouseOnThisMachine', 'Install Lighthouse on this Machine to measure with Local Chrome.'),
        action: {
          title: sourceSetup(text).lab.action,
          onPress: () => {
            setLabSelection((current) => ({ ...current, runner: 'psi' }));
            return runLab('psi');
          },
        },
      });
    } else if (result.cause === 'site_address_disallowed') {
      setLabNote({
        line: sourceSetup(text).psi.line,
        action: { title: sourceSetup(text).psi.action, onPress: () => {
          setLabSelection((current) => ({ ...current, runner: 'local' }));
          return runLab('local');
        } },
      });
    } else {
      setLabNote({
        line: labRefusals(text)[result.cause] ?? text('plugins.seo.ui.theLabRunDidNot', 'The lab run did not start.'),
        ...(result.cause === 'psi_key_required' ? { action: setUpKey({
          title: text('plugins.seo.ui.addAPagespeedInsightsKey', 'Add a PageSpeed Insights API key'),
          prompt: `Use the seo-growth skill to add a PageSpeed Insights API key (HAPPIER_SEO_PSI_API_KEY) to the Happier daemon on the Machine that keeps ${site.displayName}'s history, then run its lab audit.`,
        }) } : {}),
      });
    }
  }

  async function syncField() {
    setFieldNote(null);
    const outcome = await fieldSync.execute({ siteId: site.id, url: start.page, formFactor });
    if (outcome.status !== 'success') return;
    const result = outcome.result as
      | { status: 'synced'; periods: number }
      | { status: 'rate_limited' | 'no_field_data' | 'up_to_date' }
      | { status: 'unavailable'; cause: string };
    if (result.status === 'synced') {
      if (!machineRead || !props.machineLive) retryCwv();
      return;
    }
    if (result.status === 'up_to_date') {
      setFieldNote({ line: text('plugins.seo.ui.chromeFieldDataIsUp', 'Chrome field data is up to date.') });
      return;
    }
    const cause = result.status === 'unavailable' ? result.cause : result.status;
    setFieldNote({
      line: fieldNotes(text)[cause] ?? text('plugins.seo.ui.chromeFieldDataCouldNot', 'Chrome field data could not be refreshed.'),
      ...(cause === 'crux_key_required'
        ? {
            action: setUpKey({
              title: text('plugins.seo.ui.addACruxApiKey', 'Add a CrUX API key'),
              prompt: `Use the seo-growth skill to add a CrUX API key (HAPPIER_SEO_CRUX_API_KEY) to the Happier daemon on the Machine that keeps ${site.displayName}'s history, then refresh its Chrome field data.`,
            }),
          }
        : {}),
    });
  }

  const actionError = [lab.execution, fieldSync.execution].find(
    (execution) => execution.status === 'error' || execution.status === 'outcomeUnknown',
  );
  return (
    <Stack gap="medium">
      {cwvRead.kind === 'failed' ? (
        <Action.Failure layout="centered" execution={cwvRead.failure}
          title={text('plugins.seo.ui.speedHistoryCouldNotBe', 'Speed history could not be read')}
          onRetry={retryCwv}
        />
      ) : null}
      {actionError?.status === 'error' || actionError?.status === 'outcomeUnknown' ? (
        <Action.Failure layout="centered" execution={actionError} />
      ) : null}
      {labNote ? <SpeedNote note={labNote} /> : null}
      {fieldNote ? <SpeedNote note={fieldNote} /> : null}
      <SeoSpeedTab
        metric={metric}
        onMetricChange={setMetric}
        formFactor={formFactor}
        onFormFactorChange={(value) => {
          setFormFactor(value);
          setLabSelection((current) => ({ ...current, formFactor: value }));
        }}
        lanes={speedLanes({ metric, rum, cwv, running, now }, words)}
        axis={Array.from(
          { length: windowDays },
          (_, index) => since + index * DAY,
        )}
        markers={props.markers}
        runs={runs}
        running={running}
        start={start}
        onStartChange={({ page, formFactor, runner }) => setLabSelection({ page, formFactor, runner })}
        onRunLab={() => runLab()}
        openRunId={openRunId}
        onOpenRun={setOpenRunId}
        busyLane={fieldSync.execution.status === 'pending' ? 'crux' : null}
        onLaneAction={(lane) => {
          if (lane === 'rum')
            props.onAgent({
              skill: 'seo-growth',
              title: text('plugins.seo.ui.addHappierAnalytics', 'Add Happier Analytics'),
              prompt: `Use the seo-growth skill to add Happier Analytics Web Vitals to ${site.displayName} and link the site to its deployment environment.`,
            });
          else if (lane === 'crux') void syncField();
        }}
        onFixWithAgent={(run) =>
          props.onAgent({
            skill: 'seo-regressions',
            title: text('plugins.seo.ui.speedUp', 'Speed up {page}', { page: pathOf(run.url) }),
            prompt: `Use the seo-regressions skill to fix the lab run ${run.id} for ${run.url} (${run.strategy}). Blocking time stands in for INP in the lab; check LCP, blocking time and CLS against the previous deploy.`,
          })
        }
      />
    </Stack>
  );
}
