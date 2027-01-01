/**
 * Copy of an Environment's Telemetry tab and its one setup sheet (P7 J1, lab `p7Setup`). Wired as the
 * `deploymentTelemetry` namespace by every locale.
 */
import type { TelemetryComparisonReasonKey } from '@happier-dev/plugins-telemetry/capture-views';

type ComparisonCopy = Readonly<Record<
  'measure' | 'comparing' | 'rerun' | 'start' | 'unavailable' | 'versionRecovery' | 'inconclusive' | 'change' | 'errorsStarted' | TelemetryComparisonReasonKey,
  string
>>;

type Name = Readonly<{ name: string }>;
type MachineName = Readonly<{ machine: string }>;
type Count = Readonly<{ count: number }>;
type Window = Readonly<{ window: string }>;
/** A count as the reader sees it: exact ("214") or a known floor ("8+") when the store says more exist. */
type Shown = Readonly<{ count: string }>;

/** The Product tab: KPIs, the trend and its deploys, breakdowns, the funnel, Live now and deploy impact. */
type ProductCopy = Readonly<{
  tab: string;
  metrics: Readonly<{ visitors: string; visits: string; pageviews: string; bounceRate: string; conversionRate: string }>;
  vsPrevious: (p: Window) => string;
  noChange: string;
  points: (p: Readonly<{ value: string }>) => string;
  perBucket: (p: Readonly<{ metric: string; bucket: string }>) => string;
  bucket: Readonly<{ minute: string; hour: string; day: string }>;
  deploy: string;
  comparePrevious: string;
  chartForm: string;
  chartLine: string;
  chartBar: string;
  releaseLive: (p: Readonly<{ version: string }>) => string;
  live: Readonly<{
    count: (p: Readonly<{ count: string }>) => string;
    lastEvent: (p: Readonly<{ age: string }>) => string;
    title: string;
    scope: (p: Name) => string;
    activeVisitors: string;
    eventsPerMinute: string;
    activePages: string;
    visitors: string;
    incoming: string;
    now: string;
    minutesAgo: (p: Count) => string;
    close: string;
  }>;
  filter: Readonly<{
    release: string;
    allReleases: string;
    clearAll: string;
    dimensions: Readonly<{
      page: string; source: string; utmSource: string; campaign: string; event: string; device: string; browser: string; os: string;
      release: string; service: string;
    }>;
    empty: (p: Window) => string;
    clear: string;
    showingUntil: (p: Readonly<{ time: string }>) => string;
  }>;
  cards: Readonly<{
    pages: string;
    sources: string;
    direct: string;
    events: string;
    devices: string;
    segments: Readonly<{
      top: string; entry: string; exit: string; referrers: string; utmSource: string; campaign: string;
      events: string; properties: string; browser: string; os: string;
    }>;
    columns: Readonly<{
      page: string; source: string; event: string; property: string; browser: string; os: string;
      visitors: string; actors: string; conversion: string; change: string;
      beforeAfter: (p: Readonly<{ unit: string }>) => string;
    }>;
    empty: Readonly<{ pages: string; sources: string; events: string; devices: string }>;
    all: Readonly<{
      top: (p: Shown) => string; entry: (p: Shown) => string; exit: (p: Shown) => string;
      referrers: (p: Shown) => string; utmSource: (p: Shown) => string; campaign: (p: Shown) => string;
      events: (p: Shown) => string; properties: (p: Shown) => string; browser: (p: Shown) => string; os: (p: Shown) => string;
    }>;
    deviceKinds: Readonly<{ desktop: string; mobile: string; tablet: string }>;
    search: string;
    noMatch: string;
  }>;
  funnel: Readonly<{
    title: string;
    steps: (p: Count) => string;
    thisPeriod: string;
    previous: (p: Window) => string;
    edit: string;
    visited: (p: Readonly<{ path: string }>) => string;
    drop: (p: Readonly<{ share: string }>) => string;
    median: (p: Readonly<{ time: string }>) => string;
    converted: string;
    medianToConvert: string;
    scope: (p: Window) => string;
    noActors: string;
    noneTitle: string;
    noneBody: string;
    define: string;
    editorTitle: string;
    editorDescription: string;
    stepEvent: string;
    stepPath: string;
    addStep: string;
    removeStep: string;
    moveUp: string;
    moveDown: string;
    minimumSteps: string;
    save: string;
    newFunnel: string;
    defaultName: (p: Count) => string;
    deleteFunnel: string;
    deleteConfirm: (p: Name) => string;
  }>;
  retention: Readonly<{
    identityCoverage: string;
    title: string;
    scope: string;
    dau: string;
    wau: string;
    mau: string;
    stickiness: string;
    cohort: string;
    users: string;
    day: (p: Readonly<{ offset: number }>) => string;
    notYet: string;
    row: (p: Readonly<{ date: string; users: string; days: string }>) => string;
    showAll: (p: Count) => string;
    showFewer: string;
    empty: string;
    noActors: string;
  }>;
  impact: Readonly<{
    eachSide: (p: Window) => string;
    everyCard: string;
    backToTrend: string;
    biggestShifts: string;
    commits: (p: Readonly<{ count: number; files: number }>) => string;
    viewDiff: string;
    hideDiff: string;
    before: string;
    after: string;
    windowAverage: string;
    eachWindow: (p: Window) => string;
    beforeAverage: (p: Readonly<{ value: string }>) => string;
    afterAverage: (p: Readonly<{ value: string }>) => string;
    now: string;
    compare: (p: Readonly<{ version: string }>) => string;
    olderRelease: string;
    reasons: Readonly<{
      previous_deployment_required: (p: Name) => string;
      observation_window_empty: (p: Readonly<{ version: string; age: string }>) => string;
      previous_window_incomplete: (p: Readonly<{ previous: string; live: string; version: string }>) => string;
    }>;
  }>;
  onboarding: Readonly<{
    title: string;
    promise: (p: MachineName) => string;
    listening: (p: MachineName) => string;
    snippet: string;
    copy: string;
    copied: string;
    serverNote: string;
    identityNote: string;
    originPending: string;
    keyPending: string;
    values: Readonly<{ deploys: string; private: string; agents: string }>;
  }>;
  offline: Readonly<{ noEventsSince: (p: Readonly<{ time: string }>) => string }>;
  unavailable: string;
  reading: string;
  actions: Readonly<{
    more: string;
    createView: string;
    viewCreated: string;
    viewCreateFailed: string;
    exportEvents: string;
    exportTitle: string;
    exportComplete: (p: Count) => string;
    exportCompletePartial: (p: Count) => string;
    exportFailed: string;
    deleteActor: string;
    deleteActorTitle: string;
    deleteActorPrompt: string;
    deleteActorPlaceholder: string;
    deleteActorConfirm: string;
    deleteActorComplete: (p: Readonly<{ count: number; actorId: string }>) => string;
    deleteActorFailed: string;
  }>;
  sheet: Readonly<{ events: string; eventsDescription: string; snippet: string }>;
}>;

export type Copy = Readonly<{
  comparison: ComparisonCopy;
  tab: string;
  empty: Readonly<{
    title: (p: Name) => string;
    body: string;
    action: string;
    note: string;
  }>;
  recording: Readonly<{
    title: string;
    keptOn: (p: MachineName) => string;
    collectorMissing: string;
    appCollector: (p: Name) => string;
    nextDeploy: string;
    vercelTracingIntegration: string;
    waiting: string;
    storageFull: string;
    receiving: (p: Readonly<{ time: string }>) => string;
  }>;
  state: Readonly<{ on: string; off: string }>;
  tabs: Readonly<{
    label: string;
    endpoints: string;
    traces: string;
    logs: string;
    queries: string;
    llmCalls: string;
    metrics: string;
  }>;
  /** While a recorded choice has kept nothing yet (lab p7Setup-waiting): each choice's own delivery. */
  readiness: Readonly<{ title: string; description: string; addVariables: (p: Readonly<{ services: string }>) => string }>;
  exceptionSummary: Readonly<{
    ownerOpenEnvironment: string;
    openTriage: string;
    openCount: (p: Readonly<{ count: number }>) => string;
    lastSeen: (p: Readonly<{ time: string }>) => string;
  }>;
  /** Telemetry → LLM calls (J4): typed totals and coverage, then each retained call. */
  logs: Readonly<{ severity: string; allSeverities: string }>;
  llm: Readonly<{
    calls: string;
    reported: string;
    reportedFor: (p: Readonly<{ reported: string; calls: string }>) => string;
    reportedNone: string;
    note: string;
    openUsage: string;
    /** The service filter chip with no service chosen. */
    allServices: string;
    /** The LLM calls tab's ranking of the routes that spend it. */
    byRoute: string;
    reading: string;
    unavailable: string;
    /** No model call and no cost in the window: one state for the whole tab, with the way to add capture. */
    emptyTitle: string;
    emptyReason: string;
    addWithAgent: string;
  }>;
  /** Telemetry → Metrics (J5): one service's request time, traffic, errors and heap over the window. */
  metrics: Readonly<{
    service: string;
    duration: string;
    durationDetail: (p: Readonly<{ p50: string }>) => string;
    requests: string;
    requestsDetail: string;
    errorRate: string;
    heap: string;
    heapNotReported: string;
    allVersions: string;
    gc: string;
    activeRequests: string;
    notReported: string;
    noService: string;
    reading: string;
    unavailable: string;
  }>;
  window: Readonly<{ label: string; hour: string; day: string; week: string }>;
  menu: Readonly<{ settings: string; addTelemetry: string; clear: string; clearFailed: string }>;
  offline: Readonly<{
    title: (p: MachineName) => string;
    reason: string;
    body: string;
  }>;
  unavailable: Readonly<{ title: string; reason: string }>;
  request: Readonly<{
    back: string;
    backToCalls: string;
    waterfall: string;
    reading: string;
    unavailable: string;
    investigate: string;
    investigateFailed: string;
    databaseNotLinked: string;
    queries: (p: Readonly<{ count: number }>) => string;
  }>;
  addCheck: string;
  /** Telemetry → Product (native product analytics, lab `native-analytics-1202`). */
  product: ProductCopy;
  /** A worktree's own capture on its Dev servers page (P5 F7, lab dbCapture). */
  local: Readonly<{
    views: string;
    servers: string;
    on: string;
    off: string;
    offTitle: string;
    offBody: string;
    turnOn: string;
    turnOnAndRestart: string;
    turnOnFailed: string;
    turnOff: string;
    turnOffFailed: string;
    retry: string;
    preparing: string;
    missed: (p: Readonly<{ count: number; formattedCount: string }>) => string;
    gaps: string;
    unavailableTitle: string;
    unavailableBody: string;
    stale: string;
    openServers: string;
    restart: string;
    restartReason: string;
    waitingTitle: string;
    waitingBody: string;
    waitingRestartBody: string;
    emptyEndpointsTitle: string;
    emptyEndpointsBody: string;
    faultFailedTitle: (p: Readonly<{ service: string }>) => string;
    faultUnhealthyTitle: (p: Readonly<{ service: string }>) => string;
    faultBody: string;
    window: Readonly<{ quarter: string; hour: string; day: string }>;
  }>;
  measurement: Readonly<{ sampled: string; partial: string; unknown: string }>;
  sheet: Readonly<{
    title: (p: Name) => string;
    purpose: string;
    collector: string;
    collectorDescription: string;
    collectorPublicDomain: string;
    collectorPublicDomainEmpty: string;
    wranglerTitle: string;
    wranglerBody: string;
    machine: string;
    rotate: string;
    rotateDescription: string;
    noCollector: string;
    team: string;
    deployCollector: string;
    enableRole: string;
    askRoleOwner: string;
    record: string;
    requests: string;
    requestsDescription: string;
    notReceiving: string;
    lastSample: (p: Readonly<{ time: string }>) => string;
    afterDeploy: string;
    regression: string;
    regressionDescription: string;
    regressionAction: string;
    regressionFailed: string;
    exceptions: string;
    exceptionsDescription: string;
    llm: string;
    llmDescription: string;
    metrics: string;
    metricsDescription: string;
    sampling: string;
    samplingUnset: string;
    samplingAuthored: string;
    samplingSet: (p: Readonly<{ percent: string }>) => string;
    samplingVariables: string;
    samplingLower: string;
    samplingPrompt: string;
    keptEncrypted: (p: MachineName) => string;
    keptPlain: (p: MachineName) => string;
    save: string;
    confirmDeleteTitle: string;
    confirmDelete: (p: MachineName) => string;
    deleteAndSave: string;
    noAccess: string;
    refused: Readonly<{
      collector_required: string;
      telemetry_role_inactive: string;
      machine_unavailable: string;
      hosted_analytics_not_included: string;
      hosted_analytics_not_configured: string;
      plan_config_unavailable: string;
      other: string;
    }>;
  }>;
}>;

const en: Copy = {
  comparison: {
    measure: 'Comparison metric',
    comparing: 'Comparing deployments…',
    rerun: 'Compare again',
    start: 'Compare deployments',
    unavailable: 'Deployment comparison is unavailable',
    versionRecovery: 'Update the older of your Home and the machine’s daemon, then try again.',
    inconclusive: 'Inconclusive',
    change: 'Change since previous deployment',
    errorsStarted: 'Worse: the release before had no errors.',
    incompleteMeasurements: 'One window is missing comparable measurements.',
    zeroBaseline: 'Percentage change is unavailable because the baseline is zero.',
    previousDeploymentRequired: 'There is no previous distinct deployment to compare.',
    deploymentSourceUnavailable: 'One deployment has no recorded release identity.',
    previousWindowIncomplete: 'The previous deployment did not run long enough for this window.',
    emptyWindow: 'One deployment has no observations for this window.',
    noTraffic: 'One window has too little recorded traffic.',
    mixedVersions: 'Multiple service versions were observed in one window.',
    sampledTraffic: 'One window contains sampled traces instead of complete measurements.',
    missingCoverage: 'One window has gaps in retained telemetry.',
    incompatibleWindows: 'The recorded measurement windows cannot be compared.',
    incompatibleMeasurements: 'The windows contain different kinds of measurements.',
    reset: 'The metric reset during one window.',
    multipleGaugeSeries: 'Multiple instances reported this metric in one window.',
    httpStatusMissing: 'One window has requests without reported status codes.',
    metricsDisabled: 'Turn on Metrics in the Environment’s Telemetry settings.',
    collectorUnavailable: 'The telemetry collector is unavailable.',
  },
  tab: 'Telemetry',
  empty: {
    title: ({ name }) => `See what ${name} does`,
    body: 'Slow endpoints, the queries each request runs, errors and model calls, kept on a Machine you choose. Agents can read them to fix what they find.',
    action: 'Set up telemetry…',
    note: 'Your app sends OpenTelemetry; Happier sets the variables at the next deploy.',
  },
  recording: {
    title: 'Recording',
    keptOn: ({ machine }) => `Kept on ${machine}.`,
    collectorMissing: 'The computer for this app’s telemetry is no longer available to you.',
    appCollector: ({ name }) => `Uses your own collector · ${name}`,
    nextDeploy: 'Changes apply at the next deploy.',
    vercelTracingIntegration: 'A configured Vercel tracing integration may receive your traces instead.',
    waiting: 'Waiting for first data',
    storageFull: 'Collector storage full',
    receiving: ({ time }) => `Receiving · ${time}`,
  },
  state: { on: 'On', off: 'Off' },
  tabs: {
    label: 'What the collector kept',
    endpoints: 'Endpoints',
    traces: 'Traces',
    logs: 'Logs',
    queries: 'Queries',
    llmCalls: 'LLM calls',
    metrics: 'Metrics',
  },
  readiness: {
    addVariables: ({ services }) => `Add OpenTelemetry variables to ${services}.`,
    title: 'Getting ready',
    description: 'Each choice starts as soon as its data arrives.',
  },
  exceptionSummary: {
    ownerOpenEnvironment: 'The owner has to open this Environment, or choose its collector again.',
    openTriage: 'Open in PRs & Issues',
    openCount: ({ count }) => count === 1 ? '1 open exception issue' : `${count} open exception issues`,
    lastSeen: ({ time }) => `Last seen ${time}`,
  },
  logs: { severity: 'Severity', allSeverities: 'All severities' },
  llm: {
    calls: 'Model calls',
    reported: 'Reported by the provider',
    reportedFor: ({ reported, calls }) => `for ${reported} of ${calls} calls`,
    reportedNone: 'Your SDK doesn’t report cost',
    note: 'Your app’s own model calls, priced with your Usage prices. What your agents use is in Usage, and the two are never added together.',
    openUsage: 'Open Usage',
    allServices: 'All services',
    byRoute: 'By route',
    reading: 'Reading model calls',
    unavailable: 'Model calls aren’t available right now',
    emptyTitle: 'No model calls recorded yet',
    emptyReason: 'When your app calls a model, its SDK can record the model, tokens and time on each request. Happier prices them with your Usage prices.',
    addWithAgent: 'Add with an agent…',
  },
  metrics: {
    service: 'Service',
    duration: 'Request duration',
    durationDetail: ({ p50 }) => `p95 · p50 ${p50}`,
    requests: 'Requests',
    requestsDetail: 'per second',
    errorRate: 'Error rate',
    heap: 'Heap used',
    heapNotReported: 'This runtime doesn’t report heap use.',
    allVersions: 'All versions',
    gc: 'Garbage collection',
    activeRequests: 'Active requests',
    notReported: 'This runtime doesn’t report this metric.',
    noService: 'No service metrics in this window yet',
    reading: 'Reading metrics',
    unavailable: 'Metrics aren’t available right now',
  },
  window: { label: 'Time window', hour: '1 h', day: '24 h', week: '7 d' },
  menu: { settings: 'Telemetry settings…', addTelemetry: 'Add telemetry to this app', clear: 'Clear capture…', clearFailed: 'Capture could not be cleared.' },
  offline: {
    title: ({ machine }) => `${machine} isn’t answering`,
    reason: 'your app keeps running; this is what Happier last read',
    body: 'Your app keeps running. Its telemetry shows here once the collector is back.',
  },
  unavailable: {
    title: 'Telemetry isn’t available right now',
    reason: 'the collector didn’t answer this read',
  },
  request: {
    investigate: 'Send to agent',
    investigateFailed: 'Could not open the finding brief',
    databaseNotLinked: 'These queries don’t belong to a database linked to this Environment, so nothing can watch them yet. Open the Environment and link its database.',
    back: 'All traces',
    backToCalls: 'All LLM calls',
    waterfall: 'Waterfall',
    reading: 'Reading the request',
    unavailable: 'This request isn’t available',
    queries: ({ count }) => (count === 1 ? '1 query' : `${count} queries`),
  },
  addCheck: 'Add a check…',
  product: {
    tab: 'Product',
    metrics: {
      visitors: 'Unique visitors',
      visits: 'Visits',
      pageviews: 'Pageviews',
      bounceRate: 'Bounce rate',
      conversionRate: 'Conversion rate',
    },
    vsPrevious: ({ window }) => `vs previous ${window}`,
    noChange: 'No change',
    points: ({ value }) => `${value} pts`,
    perBucket: ({ metric, bucket }) => `${metric} · per ${bucket}`,
    bucket: { minute: 'minute', hour: 'hour', day: 'day' },
    deploy: 'Deploy',
    comparePrevious: 'vs previous',
    chartForm: 'Chart form',
    chartLine: 'Line',
    chartBar: 'Bar',
    releaseLive: ({ version }) => `${version} was live`,
    live: {
      count: ({ count }) => `${count} live now`,
      lastEvent: ({ age }) => `Last visit ${age}`,
      title: 'Live now',
      scope: ({ name }) => `${name} · last 30 min`,
      activeVisitors: 'active visitors',
      eventsPerMinute: 'events/min',
      activePages: 'Active pages',
      visitors: 'Visitors',
      incoming: 'Incoming',
      now: 'now',
      minutesAgo: ({ count }) => `−${count}m`,
      close: 'Close Live now',
    },
    filter: {
      release: 'Release',
      allReleases: 'All releases',
      clearAll: 'Clear all',
      dimensions: {
        page: 'Page', source: 'Source', utmSource: 'UTM source', campaign: 'Campaign', event: 'Event', device: 'Device',
        browser: 'Browser', os: 'OS', release: 'Release', service: 'Surface',
      },
      empty: ({ window }) => `Nothing matches these filters in the last ${window}.`,
      clear: 'Clear filters',
      showingUntil: ({ time }) => `Showing events up to ${time}`,
    },
    cards: {
      pages: 'Pages',
      sources: 'Sources',
      direct: 'Direct',
      events: 'Events',
      devices: 'Devices',
      segments: {
        top: 'Top pages', entry: 'Entry', exit: 'Exit', referrers: 'Referrers', utmSource: 'UTM Source', campaign: 'Campaign',
        events: 'Events', properties: 'Properties', browser: 'Browser', os: 'OS',
      },
      columns: {
        page: 'Page', source: 'Source', event: 'Event', property: 'Property', browser: 'Browser', os: 'OS',
        visitors: 'Visitors', actors: 'Actors', conversion: 'Conv.', change: 'Change',
        beforeAfter: ({ unit }) => `${unit}, before → after`,
      },
      all: {
        top: ({ count }) => `All ${count} pages`,
        entry: ({ count }) => `All ${count} entry pages`,
        exit: ({ count }) => `All ${count} exit pages`,
        referrers: ({ count }) => `All ${count} sources`,
        utmSource: ({ count }) => `All ${count} UTM sources`,
        campaign: ({ count }) => `All ${count} campaigns`,
        events: ({ count }) => `All ${count} events`,
        properties: ({ count }) => `All ${count} properties`,
        browser: ({ count }) => `All ${count} browsers`,
        os: ({ count }) => `All ${count} systems`,
      },
      empty: {
        pages: 'Nobody opened a page in this period.',
        sources: 'No visitor came from another site or a campaign in this period.',
        events: 'Your site sent no events of its own in this period.',
        devices: 'No visitors in this period.',
      },
      deviceKinds: { desktop: 'Desktop', mobile: 'Mobile', tablet: 'Tablet' },
      search: 'Search',
      noMatch: 'Nothing matches',
    },
    funnel: {
      title: 'Funnel',
      steps: ({ count }) => `${count} steps, in order`,
      thisPeriod: 'This period',
      previous: ({ window }) => `Previous ${window}`,
      edit: 'Edit steps',
      visited: ({ path }) => `Visited ${path}`,
      drop: ({ share }) => `${share} drop`,
      median: ({ time }) => `median ${time}`,
      converted: 'Converted',
      medianToConvert: 'Median time to convert',
      scope: ({ window }) => `Visitors who did each step in order · last ${window}`,
      noActors: 'Send actorId on events to measure unique actors and funnels.',
      noneTitle: 'See where people drop off',
      noneBody: 'Pick the steps people take, in order. Each step shows how many got there and how long it took.',
      define: 'Choose steps…',
      editorTitle: 'Funnel steps',
      editorDescription: 'People who do each step in order, within the chosen window.',
      stepEvent: 'Event',
      stepPath: 'Page (for $pageview)',
      addStep: 'Add a step',
      removeStep: 'Remove step',
      moveUp: 'Move up',
      moveDown: 'Move down',
      minimumSteps: 'A funnel needs at least two steps.',
      save: 'Save',
      newFunnel: 'New funnel',
      defaultName: ({ count }) => `Funnel ${count}`,
      deleteFunnel: 'Delete funnel',
      deleteConfirm: ({ name }) => `Delete ${name}?`,
    },
    retention: {
      identityCoverage: 'Visitors are counted by ID. IDs that stay the same can show return visits across days. Anonymous browser IDs change daily, so the same browser may count again on a different day.',
      title: 'Retention',
      scope: 'Last 30 days',
      dau: 'DAU',
      wau: 'WAU',
      mau: 'MAU',
      stickiness: 'DAU/MAU',
      cohort: 'First seen',
      users: 'Visitors',
      day: ({ offset }) => `D${offset}`,
      notYet: 'not yet',
      row: ({ date, users, days }) => `${date}: ${users} visitors · ${days}`,
      showAll: ({ count }) => `All ${count} days`,
      showFewer: 'Last 8 days',
      empty: 'No visitors in the last 30 days.',
      noActors: 'Send the same actorId on each visit to see who comes back.',
    },
    impact: {
      eachSide: ({ window }) => `${window} each side`,
      everyCard: 'every card below compares the same two windows',
      backToTrend: 'Back to trend',
      biggestShifts: 'Biggest shifts',
      commits: ({ count, files }) => `${count === 1 ? '1 commit' : `${count} commits`} · ${files === 1 ? '1 file' : `${files} files`}`,
      viewDiff: 'View commit diff',
      hideDiff: 'Hide commit diff',
      before: 'Before',
      after: 'After',
      windowAverage: 'Window average',
      eachWindow: ({ window }) => `each window ${window}`,
      beforeAverage: ({ value }) => `before ${value}`,
      afterAverage: ({ value }) => `after ${value}`,
      now: 'now',
      compare: ({ version }) => `Compare ${version} with the release before`,
      olderRelease: 'Deploy impact compares the live release with the one before it.',
      reasons: {
        previous_deployment_required: ({ name }) =>
          `This is ${name}’s first deploy. Deploy impact compares each release with the one before it, so it starts with your next deploy.`,
        observation_window_empty: ({ version, age }) =>
          `${version} went out ${age}. Deploy impact reads as soon as visitors arrive after it, and fills in on this chart without a reload.`,
        previous_window_incomplete: ({ previous, live, version }) =>
          `${previous} was live for only ${live}, shorter than the time since ${version}.`,
      },
    },
    onboarding: {
      title: 'See how people use your app',
      promise: ({ machine }) =>
        `Visitors, pages and events from your app, kept on ${machine} and lined up with every deploy. No cookies and no third party: a visitor is a hash that changes every day.`,
      listening: ({ machine }) => `Listening on ${machine} · this tab fills in the moment the first event arrives.`,
      snippet: 'Add to your app',
      copy: 'Copy',
      copied: 'Copied',
      serverNote: 'Server events use the collector credential and need one redeploy.',
      identityNote: 'Anonymous visitor IDs rotate daily. Set an optional stable actorId for signed-in retention cohorts.',
      originPending: 'Add a public HTTPS domain to your collector to get a copyable snippet.',
      keyPending: 'Save Product events settings to create a public write key.',
      values: {
        deploys: 'Every deploy marks the trend, so you see what each release changed.',
        private: 'Raw IP addresses are never stored.',
        agents: 'Agents can read the same numbers to check their own changes.',
      },
    },
    offline: { noEventsSince: ({ time }) => `No events since ${time}` },
    unavailable: 'Product analytics aren’t available right now',
    reading: 'Reading product analytics',
    actions: {
      more: 'More analytics actions',
      createView: 'Create Data View',
      viewCreated: 'Data View created',
      viewCreateFailed: 'Couldn’t create Data View',
      exportEvents: 'Export events',
      exportTitle: 'Export events',
      exportComplete: ({ count }) => (count === 1 ? 'Exported 1 event.' : `Exported ${count} events.`),
      exportCompletePartial: ({ count }) => `Exported the first ${count} events for this window.`,
      exportFailed: 'Couldn’t export events',
      deleteActor: 'Delete actor…',
      deleteActorTitle: 'Delete actor events',
      deleteActorPrompt: 'Enter the actorId whose product events should be permanently deleted from this Environment.',
      deleteActorPlaceholder: 'actorId',
      deleteActorConfirm: 'Delete',
      deleteActorComplete: ({ count, actorId }) =>
        count === 1 ? `Deleted 1 event for ${actorId}.` : `Deleted ${count} events for ${actorId}.`,
      deleteActorFailed: 'Couldn’t delete actor events',
    },
    sheet: {
      events: 'Product events',
      eventsDescription: 'Pageviews and the events your app sends, kept apart from traces and lined up with every deploy.',
      snippet: 'Add to your app',
    },
  },
  local: {
    views: 'What this checkout ran',
    servers: 'Servers',
    on: 'Capture on',
    off: 'Request capture is off',
    offTitle: 'See what your dev servers do',
    offBody: 'Each request’s route, time, database queries and logs, kept on this Machine.',
    turnOn: 'Turn on capture',
    turnOnAndRestart: 'Turn on and restart',
    turnOnFailed: 'Capture could not be turned on.',
    turnOff: 'Turn off capture',
    turnOffFailed: 'Capture could not be turned off.',
    retry: 'Retry capture',
    preparing: 'Preparing capture…',
    missed: ({ count, formattedCount }) => count === 1 ? `${formattedCount} event wasn’t kept` : `${formattedCount} events weren’t kept`,
    gaps: 'Capture on with gaps',
    unavailableTitle: 'Capture isn’t answering right now',
    unavailableBody: 'Capture keeps each request’s route, time, database queries and logs on this Machine. Try again in a moment.',
    stale: 'Capture isn’t answering',
    openServers: 'Open Servers',
    restart: 'Restart the dev servers to capture their requests.',
    restartReason: 'Capture changed while they were running.',
    waitingTitle: 'Waiting for the first request',
    waitingBody: 'Open the app and its requests appear here as they happen.',
    waitingRestartBody: 'If a service is still running from before Capture was turned on, restart it in Dev servers to start capturing. Open the app and its requests appear here as they happen.',
    emptyEndpointsTitle: 'No grouped endpoints',
    emptyEndpointsBody: 'Requests without a route template appear in Traces.',
    faultFailedTitle: ({ service }) => `${service} isn’t running`,
    faultUnhealthyTitle: ({ service }) => `${service} isn’t responding`,
    faultBody: 'Capture picks up again once it’s running. The details show what it reported.',
    window: { quarter: '15 min', hour: '1 h', day: '24 h' },
  },
  measurement: {
    sampled: 'Includes sampled requests',
    partial: 'Some observations are missing',
    unknown: 'No collector data for this window',
  },
  sheet: {
    title: ({ name }) => `Telemetry for ${name}`,
    purpose: 'What Happier records from this app, and where it keeps it.',
    collector: 'Collector',
    collectorDescription:
      'The Machine that receives and keeps what this Environment records.',
    collectorPublicDomain: 'Choose a public HTTPS Domain for the collector',
    collectorPublicDomainEmpty: 'There is no public HTTPS Domain for this collector.',
    wranglerTitle: 'Add to your Wrangler config',
    wranglerBody: 'Add these destination names to your Worker’s observability configuration, then deploy again.',
    machine: 'Machine',
    rotate: 'Rotate collector credential',
    rotateDescription: 'Replaces the current credential. Deploy again to send telemetry with the new credential.',
    noCollector:
      'No Machine has its Telemetry role on yet. Turn it on for a Machine that stays on, in that Machine’s Roles.',
    team: 'Your teammates read telemetry from the same Machine, as this Environment’s permissions allow. Personal computers sleep, so choose one that stays on.',
    deployCollector: 'Deploy a collector next to your relay',
    enableRole: 'Turn on Telemetry',
    askRoleOwner: 'Ask the Machine’s owner to turn on Telemetry.',
    record: 'Record',
    requests: 'Requests and queries',
    requestsDescription:
      'Endpoints, traces, logs and the queries each request runs.',
    notReceiving: 'Not receiving yet',
    lastSample: ({ time }) => `Receiving · last sample ${time}`,
    afterDeploy: 'After each deploy',
    regression: 'Compare each deploy with the one before',
    regressionDescription:
      'Sets up a workflow you can read and change: what to compare, for how long, and what counts as slower.',
    regressionAction: 'Set up…',
    regressionFailed: 'The workflow couldn’t be opened.',
    exceptions: 'Exceptions',
    exceptionsDescription:
      'Server errors become issues in PRs & Issues. Browser errors need a small addition to your app.',
    llm: 'App LLM calls',
    llmDescription:
      'Model, tokens and time for each call your app makes. Prompts and replies are never kept.',
    metrics: 'Runtime metrics',
    metricsDescription:
      'Heap, garbage collection, request duration and requests in flight.',
    sampling: 'Trace sampling',
    samplingUnset: 'Sampler variable not set (SDK default 100%).',
    samplingAuthored: 'Set by your app for services with their own sampler.',
    samplingSet: ({ percent }) => `Environment sampler: ${percent} (applies on deploy).`,
    samplingVariables: 'Set in this Environment’s Variables.',
    samplingLower: 'Lower…',
    samplingPrompt: 'Enter the percentage of traces to keep (0 to 100). This applies at the next deploy.',
    keptEncrypted: ({ machine }) =>
      `Requests, stacks and logs stay on ${machine}. Issue titles and counts are saved to your account, encrypted.`,
    keptPlain: ({ machine }) =>
      `Requests, stacks and logs stay on ${machine}. Issue titles and counts are saved to your account.`,
    save: 'Save',
    confirmDeleteTitle: 'This deletes the telemetry kept so far',
    confirmDelete: ({ machine }) =>
      `${machine} deletes what it kept for this Environment. Save again to go ahead.`,
    deleteAndSave: 'Delete and save',
    noAccess:
      'Only people who can change this Environment’s variables can change its telemetry.',
    refused: {
      collector_required:
        'Choose a Machine to keep this Environment’s telemetry.',
      telemetry_role_inactive:
        'That Machine’s Telemetry role is off. Turn it on, or choose another Machine.',
      machine_unavailable:
        'That Machine isn’t in this Home anymore. Choose another one.',
      hosted_analytics_not_included: 'This Environment’s plan doesn’t include hosted Product events.',
      hosted_analytics_not_configured: 'This Home doesn’t collect Product events. Turn on Requests and queries too, to keep them on your own Machine.',
      plan_config_unavailable: 'This Home couldn’t check the plan for hosted Product events. Try again.',
      other: 'Telemetry couldn’t be saved. Your choices are kept here.',
    },
  },
};

export const deploymentTelemetryTranslations = {
  en,
} as const;
