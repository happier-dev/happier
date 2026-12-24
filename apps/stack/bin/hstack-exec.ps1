$ErrorActionPreference = 'Stop'

# Windows runs every command here; see hstack-exec for the options.
$command = @($args)
$script = $null
while ($command.Count -gt 0 -and "$($command[0])".StartsWith('--')) {
    $option = "$($command[0])"
    $command = @($command | Select-Object -Skip 1)
    if ($option -eq '--') { break }
    if ($option -like '--script=*') { $script = $option.Substring(9); break }
    if ($option -like '--cwd=*') { Set-Location (Join-Path "$PSScriptRoot/../../.." $option.Substring(6)) }
    if ($option -like '--env=*=*') { $name, $value = $option.Substring(6) -split '=', 2; Set-Item "env:$name" $value }
}
if ($script) {
    if ($command.Count -gt 0 -and $command[0] -eq '--') { $command = @($command | Select-Object -Skip 1) }
    & node "$PSScriptRoot/../../../scripts/workspaces/execPnpmCommand.mjs" run --silent $script @command
    exit $LASTEXITCODE
}
if ($command.Count -eq 0) {
    [Console]::Error.WriteLine('[hstack-exec] name a command after --, or --script=NAME')
    exit 64
}
$rest = @($command | Select-Object -Skip 1)
& $command[0] @rest
exit $LASTEXITCODE
