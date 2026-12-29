[CmdletBinding()]
param(
    [string]$Config = (Join-Path $PSScriptRoot 'bridge.json'),
    [string]$Python = 'python',
    [switch]$Install,
    [switch]$LocalTest
)
$ErrorActionPreference = 'Stop'
if ($Install) {
    & $Python -m pip install -r (Join-Path $PSScriptRoot 'requirements.txt')
    if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
}
if (!(Test-Path -LiteralPath $Config)) { throw 'Copy bridge.example.json to bridge.json and set project, repo, authors and scope.' }
$configData = Get-Content -LiteralPath $Config -Raw -Encoding utf8 | ConvertFrom-Json
if (!$configData.agent) {
    $entry = Get-Command codeagent -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1
    $env:BRIDGE_AGENT_PATH = $entry.Source
}
$opts = @((Join-Path $PSScriptRoot 'bridge.py'), (Resolve-Path -LiteralPath $Config).Path)
if ($LocalTest) { $opts += '--local-test' }
& $Python @opts
exit $LASTEXITCODE
