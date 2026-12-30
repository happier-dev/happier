import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

for (const powerShell of ['powershell.exe', 'pwsh']) {
  const available = spawnSync(powerShell, ['-NoProfile', '-Command', 'exit 0']).status === 0;
  test(`Windows installer keeps terminal and background-service homes aligned under ${powerShell}`, {
    skip: !available && 'PowerShell is unavailable',
  }, async () => {
    const source = (await readFile(join(repoRoot, 'scripts/release/installers/install.ps1'), 'utf8')).replaceAll('\r\n', '\n');
    const resolution = source.match(/^\$InstallDir = [\s\S]*?(?=\n\$LegacyBinDir = )/m)?.[0];
    const syncInstallerPath = source.match(/function Sync-InstallerPath\s*\{[\s\S]*?\n\}(?=\n\nfunction )/)?.[0];
    const environmentSetup = source.match(/  if \([^\n]*\$LegacyBinDir -ne \$BinDir\) \{[\s\S]*?\n  \}\n([\s\S]*?)\n  \$invoker = Resolve-InstalledCliInvoker/)?.[1];
    assert.ok(resolution && syncInstallerPath && environmentSetup, 'expected installed CLI environment setup');
    // The Windows user/machine environment is an OS boundary. Keep the real
    // installer resolution and setup, but avoid changing the test user's registry.
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `Add-Type -TypeDefinition @'
namespace InstallerTest {
  public static class Environment {
    public static System.Collections.Generic.Dictionary<string, string> User = new System.Collections.Generic.Dictionary<string, string>();
    public static string GetEnvironmentVariable(string name, System.EnvironmentVariableTarget target) {
      return target == System.EnvironmentVariableTarget.User && User.ContainsKey(name) ? User[name] : null;
    }
    public static void SetEnvironmentVariable(string name, string value, System.EnvironmentVariableTarget target) {
      if (target != System.EnvironmentVariableTarget.User) throw new System.Exception("Unexpected environment scope");
      User[name] = value;
    }
  }
}
'@`,
      syncInstallerPath.replaceAll('[Environment]', '[InstallerTest.Environment]'),
      '$env:USERPROFILE = [IO.Path]::GetTempPath().TrimEnd([IO.Path]::DirectorySeparatorChar)',
      'foreach ($case in @("custom-install", "separate-home", "home-only", "default", "no-path-update", "alpha", "alpha-after-stable", "alpha-signed-in-0.2", "alpha-installed-0.2", "alpha-own-choice")) {',
      '  $Channel = if ($case -like "alpha*") { "alpha" } else { "stable" }',
      '  [InstallerTest.Environment]::User.Clear()',
      '  $env:HAPPIER_INSTALL_DIR = $null; $env:HAPPIER_HOME_DIR = $null',
      '  $NoPathUpdate = if ($case -eq "no-path-update") { "1" } else { "0" }',
      '  $expected = Join-Path $env:USERPROFILE ".happier"',
      '  if ($case -in @("custom-install", "separate-home", "no-path-update")) { $env:HAPPIER_INSTALL_DIR = Join-Path $env:USERPROFILE "Programs\\happier"; $expected = $env:HAPPIER_INSTALL_DIR }',
      '  if ($case -in @("separate-home", "home-only")) { $env:HAPPIER_HOME_DIR = Join-Path $env:USERPROFILE "happier-data"; $expected = $env:HAPPIER_HOME_DIR }',
      '  if ($case -eq "alpha-after-stable") { $env:HAPPIER_HOME_DIR = $expected }',
      '  if ($Channel -eq "alpha") { $expected = Join-Path $env:USERPROFILE ".happier-alpha" }',
      '  if ($case -in @("alpha-signed-in-0.2", "alpha-installed-0.2", "alpha-own-choice")) {',
      '    $env:HAPPIER_HOME_DIR = Join-Path $env:USERPROFILE ("happier-chosen-" + [guid]::NewGuid().ToString("N"))',
      '    New-Item -ItemType Directory -Path $env:HAPPIER_HOME_DIR | Out-Null',
      '    if ($case -eq "alpha-signed-in-0.2") { Set-Content -LiteralPath (Join-Path $env:HAPPIER_HOME_DIR "settings.json") -Value \'{ "machineIdByServerId": { "cloud": "machine-1" } }\' }',
      '    if ($case -eq "alpha-installed-0.2") { New-Item -ItemType Directory -Path (Join-Path (Join-Path $env:HAPPIER_HOME_DIR "cli") "current") | Out-Null }',
      '    if ($case -eq "alpha-own-choice") { $expected = $env:HAPPIER_HOME_DIR }',
      '    $chosenFolder = $env:HAPPIER_HOME_DIR',
      '  } else { $chosenFolder = $null }',
      '  $InstallerAction = "install"',
      resolution,
      '  if ($chosenFolder) { Remove-Item -LiteralPath $chosenFolder -Recurse -Force }',
      '  if ($Channel -eq "alpha") {',
      '    if ($InstallDir -ne $expected -or $DaemonServiceStateHomeDir -ne $expected) { throw ("Wrong alpha home: " + $case) }',
      '  }',
      '  $BinDir = Join-Path $InstallDir "bin"',
      environmentSetup.replaceAll('[Environment]', '[InstallerTest.Environment]'),
      '  if ($Channel -eq "alpha") {',
      '    if ([InstallerTest.Environment]::User.ContainsKey("HAPPIER_HOME_DIR")) { throw "Alpha published a user-scope home override" }',
      '    continue',
      '  }',
      '  if ($env:HAPPIER_HOME_DIR -ne $expected) { throw ("Installer CLI home differs from service home: " + $case) }',
      // A new terminal receives user-scoped environment, not the installer's
      // temporary process environment or HAPPIER_INSTALL_DIR input.
      '  $env:HAPPIER_INSTALL_DIR = $null; $env:HAPPIER_HOME_DIR = $null',
      '  $env:HAPPIER_HOME_DIR = [InstallerTest.Environment]::GetEnvironmentVariable("HAPPIER_HOME_DIR", [EnvironmentVariableTarget]::User)',
      '  if ($env:HAPPIER_HOME_DIR -ne $DaemonServiceStateHomeDir -or $env:HAPPIER_HOME_DIR -ne $expected) { throw ("New terminal home differs from service home: " + $case) }',
      '}',
      'Write-Output "installer-homes-aligned"',
    ].join('\n');
    const result = spawnSync(powerShell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /installer-homes-aligned/);
    // Said for the two folders 0.2 uses, not for a free one or the stock folder.
    assert.equal(result.stdout.match(/Another Happier uses .*happier-chosen-\w+\. The alpha keeps its own data in .*\.happier-alpha\./g)?.length, 2);
  });
}
