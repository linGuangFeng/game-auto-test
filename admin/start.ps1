$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$server = Join-Path $PSScriptRoot 'server.mjs'
$logs = Join-Path $workspace 'logs'
$port = if ($env:GAME_ADMIN_PORT) { [int] $env:GAME_ADMIN_PORT } else { 18742 }
if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    throw "Port $port is in use. Existing service has not been changed."
}
$node = (Get-Command 'node.exe' -ErrorAction Stop).Source
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
[void](New-Item -Path $logs -ItemType Directory -Force)
$out = Join-Path $logs "admin-$stamp.log"
$err = Join-Path $logs "admin-$stamp.err.log"
$program = $node
$arguments = @(('"' + $server + '"'))
$managed = Join-Path $env:LOCALAPPDATA 'GameAutoTest\testing.json'
if ((Test-Path -LiteralPath $managed) -and !$env:GAME_TEST_OPERATOR_TOKEN) {
    $testing = Get-Content -LiteralPath $managed -Raw -Encoding UTF8 | ConvertFrom-Json
    $settings = Get-Content -LiteralPath (Join-Path $workspace 'config\windows.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $resources = Join-Path $settings.projectRoot 'hd-pg-app\hd-pg-app-web\src\main\resources'
    if (!$env:GAME_TEST_LOCAL_DEV_PROFILE) { $env:GAME_TEST_LOCAL_DEV_PROFILE = Join-Path $resources 'application-dev.properties' }
    if (!$env:GAME_TEST_INNERTEST_PROFILE) { $env:GAME_TEST_INNERTEST_PROFILE = Join-Path $resources 'application-innertest.properties' }
    $env:GAME_TEST_MANAGED_ID = [long]$testing.merchantId
    if (!$env:GAME_TEST_PLAYER) {
        $slot = 0
        foreach ($player in $testing.players) {
            $slot++
            $name = if ($slot -eq 1) { 'GAME_TEST_PLAYER' } else { "GAME_TEST_PLAYER_$slot" }
            [Environment]::SetEnvironmentVariable($name, $player, 'Process')
        }
    }
    $repo = if ($env:MAVEN_REPO_LOCAL) { $env:MAVEN_REPO_LOCAL } else { Join-Path $env:USERPROFILE '.m2\repository' }
    $driver = if ($env:GAME_TEST_LOCAL_MYSQL_JAR) { $env:GAME_TEST_LOCAL_MYSQL_JAR } else {
        Join-Path $repo 'com\mysql\mysql-connector-j\8.0.33\mysql-connector-j-8.0.33.jar'
    }
    $program = (Get-Command 'java.exe' -ErrorAction Stop).Source
    $source = Join-Path $workspace 'runner\ai\TestAccount.java'
    $arguments = @('-cp', ('"' + $driver + '"'), ('"' + $source + '"'), 'start-admin')
}
$process = Start-Process -FilePath $program -ArgumentList $arguments -WindowStyle Hidden -WorkingDirectory $workspace -RedirectStandardOutput $out -RedirectStandardError $err -PassThru
if ($program -ne $node) {
    $until = (Get-Date).AddSeconds(60)
    do {
        Start-Sleep -Milliseconds 500
        if ($process.HasExited) { throw "Testing profile unavailable. Check $err" }
        $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    } until ($listener -or (Get-Date) -ge $until)
    if (!$listener) { throw "Service pending. Check $err" }
    Write-Output "PID $($listener.OwningProcess)  http://127.0.0.1:$port  $out"
} else {
    Write-Output "PID $($process.Id)  http://127.0.0.1:$port  $out"
}
