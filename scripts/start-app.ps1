# Startet den Arbeitszeit-Server (falls nicht aktiv) und öffnet die App im Browser.
$ErrorActionPreference = 'Stop'
try {
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$port = 3001
$url = "http://localhost:$port"

function Test-Health {
  try { return (Invoke-WebRequest "$url/api/health" -UseBasicParsing -TimeoutSec 2).StatusCode -eq 200 } catch { return $false }
}

if (-not (Test-Health)) {
  if (-not (Test-Path (Join-Path $root '.env'))) { throw '.env fehlt (siehe README, Abschnitt Datenbank und Master Key).' }
  if (-not (Test-Path (Join-Path $root 'backend\dist\server.js')) -or -not (Test-Path (Join-Path $root 'frontend\dist\index.html'))) {
    & npm run build | Out-Null
  }
  # MySQL (XAMPP) starten, falls nicht aktiv
  $xampp = 'C:\xampp8.2\mysql'
  function Test-Db { (Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue | Measure-Object).Count -gt 0 }
  if (-not (Test-Db) -and (Test-Path "$xampp\bin\mysqld.exe")) {
    Start-Process "$xampp\bin\mysqld.exe" -ArgumentList "--defaults-file=$xampp\bin\my.ini", '--standalone' -WorkingDirectory "$xampp\bin" -WindowStyle Hidden
    for ($i = 0; $i -lt 60 -and -not (Test-Db); $i++) { Start-Sleep -Milliseconds 500 }
  }
  $ErrorActionPreference = 'Continue'   # Ausgaben auf stderr sind bei nativen Programmen kein Skriptfehler
  & node --env-file=.env backend/dist/migrate.js 2>&1 | Out-Null   # Datenbank auf aktuellen Stand bringen
  $migrateExit = $LASTEXITCODE
  $ErrorActionPreference = 'Stop'
  if ($migrateExit -ne 0) { throw 'Die Datenbank (MySQL, localhost:3306) ist nicht erreichbar. Bitte den MySQL-Server (XAMPP) starten.' }
  $env:NODE_ENV = 'production'
  $env:COOKIE_SECURE = 'false'   # lokal über http; hinter HTTPS auf true setzen
  $env:APP_ORIGIN = $url
  $env:PORT = "$port"
  Start-Process node -ArgumentList '--env-file=.env', 'backend/dist/server.js' -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $root 'server.out.log') -RedirectStandardError (Join-Path $root 'server.err.log')
  for ($i = 0; $i -lt 40 -and -not (Test-Health); $i++) { Start-Sleep -Milliseconds 500 }
  if (-not (Test-Health)) { throw "Server startet nicht. Siehe server.err.log in $root" }
}
Start-Process $url
} catch {
  (New-Object -ComObject WScript.Shell).Popup($_.Exception.Message, 0, 'Arbeitszeit', 16) | Out-Null
  exit 1
}
