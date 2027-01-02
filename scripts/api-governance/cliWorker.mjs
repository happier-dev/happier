async function runParsedCli(options) {
  const { renderApiGovernanceSummary, runApiGovernance } = await import('./apiGovernance.mjs');
  const report = await runApiGovernance(options);
  process.stdout.write(options.json
    ? `${JSON.stringify(report, null, 2)}\n`
    : renderApiGovernanceSummary(report));
  if (options.check && report.summary.changedFiles > 0) process.exitCode = 1;
}

try {
  await runParsedCli(JSON.parse(process.argv[2]));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
