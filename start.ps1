[CmdletBinding()]
param(
    [string]$Project = (Get-Location).Path,
    [string]$AgentPath,
    [string]$Python = 'python',
    [ValidateRange(1,65535)][int]$Port = 8765,
    [switch]$SkipPermissions,
    [switch]$Mock,
    [switch]$Install
)
$ErrorActionPreference = 'Stop'
$server = Join-Path $PSScriptRoot 'server.py'
$pythonExe = (Get-Command $Python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($Install) {
    & $pythonExe -m pip install -r (Join-Path $PSScriptRoot 'requirements.txt')
    if ($LASTEXITCODE -ne 0) { throw 'Dependency installation failed.' }
}
$params = @($server, '--port', $Port)
if (!$Mock) {
    $params += '--real'
    if (!$AgentPath) {
        $AgentPath = (Get-Command codeagent -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1).Source
    }
    $params += @('--agent-path', (Resolve-Path -LiteralPath $AgentPath).Path)
    if ($SkipPermissions) { $params += '--skip-permissions' }
}
Push-Location -LiteralPath $Project
try { & $pythonExe @params }
finally { Pop-Location }
