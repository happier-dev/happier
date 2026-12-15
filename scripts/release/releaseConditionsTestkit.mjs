// Like the existing workflow contracts, evaluate only the expressions these jobs use.
export function evaluate(expression, inputs, needs, github = {}, steps = {}, vars = {}, matrix = {}, secrets = {}) {
  return Function('inputs', 'needs', 'always', 'cancelled', 'github', 'contains', 'fromJSON', 'format', 'startsWith', 'steps', 'vars', 'matrix', 'secrets', `return (${expression.replaceAll('needs.*.result', 'Object.values(needs).map(job => job.result)').replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(inputs, needs, () => true, () => false, github, (list, value) => list.includes(value), JSON.parse, (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, index) => values[Number(index)]), (value, prefix) => value.startsWith(prefix), steps, vars, matrix, secrets);
}
