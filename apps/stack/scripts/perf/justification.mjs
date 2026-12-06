const metrics = ['http', 'rpc', 'sql', 'bytes'];
const count = value => Number.isSafeInteger(value) && value >= 0;
const key = (kind, { endpoint, verb, table }) => JSON.stringify([kind, endpoint, verb, table]);

export function readSqlStatementFingerprints(value) {
  if (!Array.isArray(value) || !value.every(row => row && count(row.count) && row.count > 0
    && typeof row.verb === 'string' && /^[A-Z]+$/u.test(row.verb)
    && (row.table === null || (typeof row.table === 'string' && /^[a-zA-Z_]\w*$/u.test(row.table)))
    && typeof row.fingerprint === 'string' && /^[a-f0-9]{24}$/u.test(row.fingerprint)
    && (row.callSite === null || (typeof row.callSite === 'string' && /^[\w./-]+\.ts:\d+:\d+$/u.test(row.callSite)
      && !row.callSite.startsWith('/') && !row.callSite.split('/').includes('..'))))) return undefined;
  return value.map(({ verb, table, count, fingerprint, callSite }) => ({ verb, table, count, fingerprint, callSite }));
}

export function compileJustification(ledger) {
  if (!ledger?.basis || !['decodedBytes', 'responseBodyWireBytes'].includes(ledger.responseBytes) || !Array.isArray(ledger.operations)) {
    throw new Error('Ledger needs a fixture basis, response byte metric, and operations array');
  }
  const limits = new Map();
  const minimum = Object.fromEntries(metrics.map(metric => [metric, 0]));
  const operations = new Set();
  for (const operation of ledger.operations) {
    const { id, consumer, reason, why, http = [], rpc = [], sql = [] } = operation;
    if (!id || operations.has(id) || !consumer || !['feature', 'correctness', 'security'].includes(reason) || !why
      || !http.length && !rpc.length && !sql.length) throw new Error('Invalid justification operation ' + id);
    operations.add(id);
    for (const [kind, entries] of Object.entries({ http, rpc, sql })) {
      for (const entry of entries) {
        const { endpoint, verb, table, count: limit, bytes } = entry;
        const identity = key(kind, { endpoint, verb, table });
        if (typeof endpoint !== 'string' || !count(limit) || !limit || limits.has(identity)
          || (kind === 'sql' ? !verb || table === undefined || bytes !== undefined : !count(bytes) || verb !== undefined || table !== undefined)
          || (kind === 'http' && !/^[A-Z]+ \//u.test(endpoint))
          || (kind === 'rpc' && !/^RPC /u.test(endpoint))) throw new Error('Invalid or overlapping justification ' + identity);
        limits.set(identity, { id, consumer, reason, why, limit, bytes });
        minimum[kind] += limit;
        if (kind !== 'sql') minimum.bytes += bytes;
      }
    }
  }
  return { limits, minimum };
}

function checkFlow(row, ledger) {
  const { limits, minimum } = compileJustification(ledger);
  const known = Object.fromEntries(metrics.map(metric => [metric, 0]));
  const missing = new Set();
  const failures = [];
  const gaps = [];
  const matches = [];
  const usage = new Map();
  function record(kind, statement, source, amount, bytes) {
    known[kind] += amount;
    if (bytes !== undefined) known.bytes += bytes;
    const identity = key(kind, { ...statement, endpoint: source.endpoint });
    const limit = limits.get(identity);
    const callSite = statement.callSite ?? (source.callSite === 'unattributed'
      ? source.initiatorStack?.[0] ?? 'unattributed' : source.callSite);
    const evidence = { kind, endpoint: source.endpoint, order: source.order, callSite,
      ...(kind === 'sql' && { verb: statement.verb, table: statement.table, fingerprint: statement.fingerprint }), count: amount };
    if (!limit) {
      failures.push({ ...evidence, excess: amount });
      return;
    }
    const prior = usage.get(identity) ?? { count: 0, bytes: 0 };
    const next = { count: prior.count + amount, bytes: prior.bytes + (bytes ?? 0) };
    usage.set(identity, next);
    const granted = Math.min(amount, Math.max(0, limit.limit - prior.count));
    if (granted) matches.push({ ...evidence, count: granted, operation: limit.id, consumer: limit.consumer, reason: limit.reason, why: limit.why });
    if (granted < amount) failures.push({ ...evidence, operation: limit.id, excess: amount - granted });
    if (limit.bytes !== undefined && next.bytes > limit.bytes && bytes > 0) {
      failures.push({ ...evidence, kind: 'bytes', operation: limit.id, excess: Math.min(bytes, next.bytes - limit.bytes) });
    }
  }
  if (row?.status !== 'ok' || !Array.isArray(row.requestDetails)) {
    for (const metric of metrics) missing.add(metric);
  } else {
    for (const source of row.requestDetails) {
      const kind = source.endpoint.startsWith('RPC ') ? 'rpc' : 'http';
      const response = kind === 'rpc' ? 0 : source[ledger.responseBytes];
      const bytes = count(source.requestBytes) && count(response) ? source.requestBytes + response : undefined;
      if (bytes === undefined) missing.add('bytes');
      record(kind, {}, source, 1, bytes);
      const statements = readSqlStatementFingerprints(source.sqlFingerprints);
      if (count(source.sqlStatements)) {
        const total = statements?.reduce((sum, entry) => sum + entry.count, 0) ?? 0;
        if (total === source.sqlStatements) for (const entry of statements ?? []) record('sql', entry, source, entry.count);
        else {
          known.sql += source.sqlStatements;
          gaps.push({ endpoint: source.endpoint, order: source.order, reason: 'SQL count lacks matching fingerprints' });
        }
      } else missing.add('sql');
    }
    if (known.http !== row.requests || row.wholeFlow?.status === 'incomplete') {
      for (const metric of metrics) missing.add(metric);
    }
  }
  const totals = Object.fromEntries(metrics.map(metric => [metric, {
    minimum: minimum[metric], known: known[metric],
    observed: missing.has(metric) ? null : known[metric],
    excess: missing.has(metric) ? null : known[metric] - minimum[metric],
  }]));
  return { basis: ledger.basis, responseBytes: ledger.responseBytes, totals, matches, failures, gaps, missing: [...missing] };
}

export function checkJustifications(run, journeys) {
  const lines = [];
  let failed = false;
  let incomplete = false;
  for (const [name, row] of Object.entries(run.flows)) {
    const journey = journeys[name];
    const byFixture = journey?.fixtureJustifications;
    if (byFixture && !Object.hasOwn(byFixture, run.fixture)) {
      throw new Error(`Journey ${name} requires a justification fixture: ${Object.keys(byFixture).join(', ')}`);
    }
    const ledger = byFixture ? byFixture[run.fixture] : journey?.justification;
    if (!ledger) continue;
    const result = checkFlow(row, ledger);
    row.justification = result;
    for (const [kind, { minimum, known, observed, excess }] of Object.entries(result.totals)) {
      lines.push(`| ${name} | ${kind} | ${minimum} | ${observed ?? `≥${known} (incomplete)`} | ${excess ?? '—'} |`);
    }
    failed ||= result.failures.length > 0;
    incomplete ||= result.missing.length > 0 || result.gaps.length > 0;
  }
  if (!lines.length) return { output: '', failed, incomplete };
  const diagnostics = Object.entries(run.flows).flatMap(([name, row]) => [
    ...(row.justification?.failures ?? []).map(failure => {
      const statement = failure.kind === 'sql' ? ` ${failure.verb} ${failure.table ?? '—'} ${failure.fingerprint}` : '';
      return `UNJUSTIFIED ${name} ${failure.kind} ${failure.endpoint}${statement} ${failure.callSite} (row ${failure.order}, excess ${failure.excess})`;
    }),
    ...(row.justification?.gaps ?? []).map(gap => `INCOMPLETE ${name} ${gap.endpoint} (row ${gap.order}): ${gap.reason}`),
  ]);
  return { output: ['| Flow | Class | Minimum budget | Observed | Excess |', '| --- | --- | ---: | ---: | ---: |', ...lines, ...diagnostics].join('\n'), failed, incomplete };
}
