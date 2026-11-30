param(
    [ValidateRange(1024, 65535)][int]$FrontendPort = 3310,
    [ValidateRange(1024, 65535)][int]$BackendPort = 8310,
    [switch]$NoBrowser
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$frontend = Join-Path $root 'frontend'
$python = Join-Path $root 'backend/.venv/Scripts/python.exe'
$next = Join-Path $frontend 'node_modules/next/dist/bin/next'
$node = (Get-Command node.exe -ErrorAction Stop).Source
if (!(Test-Path -LiteralPath $python) -or !(Test-Path -LiteralPath $next)) {
    throw 'Install the backend and frontend dependencies before running the offline demo.'
}
if ($FrontendPort -eq $BackendPort) { throw 'Choose distinct ports for the two services.' }
foreach ($port in @($FrontendPort, $BackendPort)) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
        throw "Port $port is already in use. Choose an unused port."
    }
}

$data = Join-Path $root 'backend/data'
New-Item -ItemType Directory -Path $data -Force | Out-Null
$previousEnvironment = @{}
$demoEnvironment = @{
    DATABASE_PATH = Join-Path $data 'classroom-demo.sqlite3'
    YUEJIAN_OFFLINE = '1'
    CLASSROOM_REQUIRE_LOGIN = '1'
    CLASSROOM_SECURE_COOKIE = '0'
    CLASSROOM_SEED_TEACHER_PASSWORD = 'local-demo-teacher'
    CLASSROOM_SEED_STUDENT_PASSWORD = 'local-demo-student'
    BACKEND_URL = "http://127.0.0.1:$BackendPort"
    NEXT_DIST_DIR = '.next-classroom-demo'
    NEXT_TELEMETRY_DISABLED = '1'
}
$backend = $null
$web = $null

function Wait-Http([string]$Address, [System.Diagnostics.Process]$Process) {
    for ($index = 0; $index -lt 90; $index++) {
        if ($Process.HasExited) { throw "Service stopped early. See logs in $data." }
        try {
            $response = Invoke-WebRequest -Uri $Address -UseBasicParsing -TimeoutSec 2
            if ($response.StatusCode -eq 200) { return }
        } catch {
            Start-Sleep -Milliseconds 700
        }
    }
    throw "Service did not become ready. See logs in $data."
}

try {
    foreach ($name in $demoEnvironment.Keys) {
        $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
        [Environment]::SetEnvironmentVariable($name, $demoEnvironment[$name], 'Process')
    }
    & $python -X utf8 -m backend.classroom_setup --database $env:DATABASE_PATH demo
    if ($LASTEXITCODE) { throw 'Classroom initialization failed.' }

    $backOptions = @{
        FilePath = $python
        ArgumentList = @('-m','uvicorn','backend.app:create_app','--factory','--host','127.0.0.1','--port',"$BackendPort")
        WorkingDirectory = $root
        RedirectStandardOutput = Join-Path $data 'classroom-backend.log'
        RedirectStandardError = Join-Path $data 'classroom-backend-error.log'
    }
    $backend = Start-Process @backOptions -WindowStyle Hidden -PassThru
    Wait-Http "$env:BACKEND_URL/api/health" $backend

    $frontOptions = @{
        FilePath = $node
        ArgumentList = @('node_modules/next/dist/bin/next','dev','--webpack','--hostname','127.0.0.1','--port',"$FrontendPort")
        WorkingDirectory = $frontend
        RedirectStandardOutput = Join-Path $data 'classroom-frontend.log'
        RedirectStandardError = Join-Path $data 'classroom-frontend-error.log'
    }
    $web = Start-Process @frontOptions -WindowStyle Hidden -PassThru
    $url = "http://127.0.0.1:$FrontendPort/classroom"
    Wait-Http $url $web
    Write-Host "Classroom: $url"
    Write-Host 'Teacher: demo-teacher / local-demo-teacher'
    Write-Host 'Student: demo-student / local-demo-student'
    Write-Host "Logs: $data"
    Write-Host 'Keep this window open. Press Enter to stop the demo.'
    if (!$NoBrowser) { Start-Process $url }
    [void](Read-Host)
} finally {
    foreach ($process in @($web, $backend)) {
        if ($process -and !$process.HasExited) { Stop-Process -Id $process.Id -ErrorAction SilentlyContinue }
    }
    foreach ($name in $previousEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process')
    }
}
