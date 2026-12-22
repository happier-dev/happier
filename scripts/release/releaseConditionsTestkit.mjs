// Like the existing workflow contracts, evaluate only the expressions these jobs use.
export function evaluate(expression, inputs, needs, github = {}, steps = {}, vars = {}, matrix = {}) {
  return Function('inputs', 'needs', 'always', 'failure', 'cancelled', 'github', 'contains', 'fromJSON', 'format', 'startsWith', 'endsWith', 'steps', 'vars', 'matrix', `return (${expression.replace(/^\$\{\{\s*|\s*\}\}$/g, '')});`)(inputs, needs, () => true, () => Object.values(needs).some(job => job.result === 'failure'), () => false, github, (list, value) => list.includes(value), JSON.parse, (pattern, ...values) => pattern.replace(/\{(\d+)\}/g, (_, index) => values[Number(index)]), (value, prefix) => value.startsWith(prefix), (value, suffix) => value.endsWith(suffix), steps, vars, matrix);
}
