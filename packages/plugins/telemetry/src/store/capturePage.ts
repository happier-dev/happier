export const captureSummaryFields = ['id','worktree','kind','source','at','shape','traceId','spanId','durationMs','outcome','parentSpanId','spanKind','serviceName','endpointMethod','endpointRoute','httpStatusCode','statementKind','parameterIdentity','executionIdentity','callsite','transactionId','retryOf','connectionId','severityNumber'] as const;

export const captureSummaryDisplayTextFields = ['shape', 'callsite'] as const;

// Reuse a retained observation as the reference for an exact shape. The member
// index supplies the oldest observation for both the group and its scoped trace.
export function captureQueryShapeRefSql(shape: string, worktree: string, member?: string): string {
 return `(SELECT shapeRow.id FROM captureSummaries shapeRow ${member === undefined ? 'INDEXED BY captureShape' : ''}
  WHERE shapeRow.worktree = ${worktree} AND shapeRow.kind = 'query' AND shapeRow.shape = ${shape}
  ${member === undefined ? '' : `AND shapeRow.databaseMemberKey = ${member} ORDER BY shapeRow.at,shapeRow.id`} LIMIT 1)`;
}

function encodedValueBytes(field: string): string {
 // A finite JS number needs at most 25 bytes: sign, 17 significant digits, point, exponent and exponent sign/digits.
 return `CASE WHEN typeof(${field}) IN ('integer', 'real') THEN 25 ELSE length(CAST(json_quote(${field}) AS BLOB)) END`;
}

/** Keep the ordered prefix within the storage host's JSON row and UTF-8 byte budget. */
export function sizedCapturePage(fields: readonly string[], pageLimit: string, order: string,
 freeTextFields: readonly string[] = []): string {
 // Include object delimiters, property names, commas and the one-digit hasOlder flag.
 const syntaxBytes = Buffer.byteLength(JSON.stringify(Object.fromEntries(fields.map(field => [field, 0])))) - fields.length
  + Buffer.byteLength(',"hasOlder":0');
 const bytes = fields.map(encodedValueBytes);
 const fittedFields = fields.filter(field => freeTextFields.includes(field));
 const resultBudget = fittedFields.length === 0 ? '?' : '(SELECT bytes FROM resultBudget)';
 const budget = fittedFields.length === 0 ? '' : ', resultBudget(bytes) AS (VALUES (?))';
 const textBytes = fittedFields.map(encodedValueBytes).join(' + ');
 const share = `((${resultBudget} - pageBytes + ${textBytes}) / ${fittedFields.length})`;
 const needsFit = (field: string) => `position = 1 AND pageBytes > ${resultBudget} AND ${encodedValueBytes(field)} > ${share}`;
 const projection = fields.map(field => {
  if (field === 'bodyPrefixTruncated' && fittedFields.includes('bodyPrefix')) {
   return `(${field} OR (${needsFit('bodyPrefix')})) AS ${field}`;
  }
  if (!fittedFields.includes(field)) return field;
  // Only the leading row can exceed the budget. Allow up to six encoded
  // bytes per Unicode code point after reserving the JSON quotes and suffix.
  const isLogPrefix = field === 'bodyPrefix';
  const suffix = isLogPrefix ? '' : " || '…'";
  return `CASE WHEN ${needsFit(field)}
   THEN substr(${field}, 1, max(0, (${share} - ${isLogPrefix ? 2 : 5}) / 6))${suffix} ELSE ${field} END AS ${field}`;
 });
 return `, sized AS (
 SELECT *, row_number() OVER pageOrder AS position,
 -- Each row contributes a comma. The two array brackets replace the trailing comma.
 sum(${[syntaxBytes, ...bytes].join(' + ')} + 1) OVER pageOrder + 1 AS pageBytes,
 count(*) OVER () AS candidateCount
 FROM candidates WINDOW pageOrder AS (ORDER BY ${order} ROWS UNBOUNDED PRECEDING)
), selected AS MATERIALIZED (
 SELECT * FROM sized WHERE position <= ${pageLimit} AND (pageBytes <= ${resultBudget} OR position = 1)
)${budget}
SELECT ${projection.join(',')}, candidateCount > (SELECT count(*) FROM selected) AS hasOlder
FROM selected ORDER BY ${order}`;
}
