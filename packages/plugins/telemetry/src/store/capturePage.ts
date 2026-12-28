export const captureSummaryFields = ['id','worktree','kind','source','at','shape','traceId','spanId','durationMs','outcome','parentSpanId','spanKind','serviceName','endpointMethod','endpointRoute','httpStatusCode','statementKind','parameterIdentity','executionIdentity','callsite','transactionId','retryOf','connectionId','severityNumber'] as const;

/** Keep the ordered prefix within the storage host's JSON row and UTF-8 byte budget. */
export function sizedCapturePage(fields: readonly string[], pageLimit: string, order: string): string {
 // Include object delimiters, property names, commas and the one-digit hasOlder flag.
 const syntaxBytes = Buffer.byteLength(JSON.stringify(Object.fromEntries(fields.map(field => [field, 0])))) - fields.length
  + Buffer.byteLength(',"hasOlder":0');
 const bytes = fields.map(field =>
  // A finite JS number needs at most 25 bytes: sign, 17 significant digits, point, exponent and exponent sign/digits.
  `CASE WHEN typeof(${field}) IN ('integer', 'real') THEN 25 ELSE length(CAST(json_quote(${field}) AS BLOB)) END`);
 return `, sized AS (
 SELECT *, row_number() OVER pageOrder AS position,
 -- Each row contributes a comma. The two array brackets replace the trailing comma.
 sum(${[syntaxBytes, ...bytes].join(' + ')} + 1) OVER pageOrder + 1 AS pageBytes,
 count(*) OVER () AS candidateCount
 FROM candidates WINDOW pageOrder AS (ORDER BY ${order} ROWS UNBOUNDED PRECEDING)
), selected AS MATERIALIZED (
 SELECT * FROM sized WHERE position <= ${pageLimit} AND (pageBytes <= ? OR position = 1)
)
SELECT ${fields.join(',')}, candidateCount > (SELECT count(*) FROM selected) AS hasOlder
FROM selected ORDER BY ${order}`;
}
