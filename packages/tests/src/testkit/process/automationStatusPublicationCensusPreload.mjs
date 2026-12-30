import { AsyncLocalStorage } from 'node:async_hooks';
import { appendFileSync } from 'node:fs';
import { Server } from 'node:http';
import { createRequire } from 'node:module';

const { path, probeHeader, publicationEntityId } = JSON.parse(process.env.HAPPIER_E2E_AUTOMATION_STATUS_CENSUS);
const { Client } = createRequire(new URL('../../../../../apps/server/package.json', import.meta.url))('pg');
const requestProbe = new AsyncLocalStorage();
/** The open transaction of each PostgreSQL connection that a probed request began. */
const transactions = new WeakMap();

const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  const probe = event === 'request' ? args[0].headers[probeHeader] : undefined;
  return typeof probe === 'string' ? requestProbe.run(probe, () => emit.call(this, event, ...args))
    : emit.call(this, event, ...args);
};

const writes = (text, table) => new RegExp(`(?:INSERT\\s+INTO|UPDATE)\\s+(?:"[^"]+"\\.)?"${table}"`, 'u').test(text);
const DECLARATION_OR_TARGET = /"(?:AccountPluginIntent|AccountPluginRelease|PluginMachineMaterialization|AutomationTrigger|AutomationEventCatalogState|PluginWebhookEndpoint)"/u;

const query = Client.prototype.query;
Client.prototype.query = function (...args) {
  const text = typeof args[0] === 'string' ? args[0] : args[0]?.text;
  if (typeof text !== 'string') return query.apply(this, args);
  if (/^\s*BEGIN\b/iu.test(text)) {
    const probe = requestProbe.getStore();
    if (probe) transactions.set(this, { probe, fenced: false, fencedRevisionReads: 0, fencedDeclarationOrTargetReads: 0,
      coverageWrites: 0, sourceWrites: 0, automationPublications: 0 });
    else transactions.delete(this);
  }
  const transaction = transactions.get(this);
  if (!transaction) return query.apply(this, args);
  const ends = /^\s*(?:COMMIT|ROLLBACK)\s*;?\s*$/iu.test(text);
  if (!ends) {
    // Store only what each statement does. Never retain identifiers, bindings or content.
    const values = (typeof args[0] === 'string' ? args[1] : args[0].values) ?? [];
    if (transaction.fenced && /^\s*SELECT\b/iu.test(text)) {
      if (text.includes('"pluginMaterializationRevision"')) transaction.fencedRevisionReads += 1;
      if (DECLARATION_OR_TARGET.test(text)) transaction.fencedDeclarationOrTargetReads += 1;
    }
    if (writes(text, 'AutomationEventSourceCatalogStatus')) transaction.coverageWrites += 1;
    if (writes(text, 'AutomationEventSourceStatus')) transaction.sourceWrites += 1;
    if (writes(text, 'AccountChange')
      && values.flat(2).some(value => typeof value === 'string' && value.includes(publicationEntityId))) transaction.automationPublications += 1;
    // Terminal publication takes this Account lock; every other Account writer waits from here to the end.
    if (text.includes('FROM "Account"') && text.includes('FOR NO KEY UPDATE')) transaction.fenced = true;
  } else transactions.delete(this);
  if (!ends) return query.apply(this, args);
  const { fenced: _fenced, ...row } = transaction;
  const record = (error, value) => appendFileSync(path,
    `${JSON.stringify({ ...row, committed: !error && value.command === 'COMMIT' })}\n`);
  // The Home hands the driver a prepared query with its own callback; other callers await the driver's Promise.
  // Either way the row is written before the report can answer.
  const { callback } = args[0];
  if (typeof callback === 'function') {
    args[0].callback = (error, value) => { record(error, value); callback(error, value); };
    return query.apply(this, args);
  }
  return query.apply(this, args).then(value => { record(null, value); return value; }, error => { record(error); throw error; });
};
