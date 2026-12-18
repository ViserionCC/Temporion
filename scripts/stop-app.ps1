# Beendet den Arbeitszeit-Server (Port 3001) und danach die XAMPP-MySQL-Datenbank (Port 3306).
$c = Get-NetTCPConnection -LocalPort 3001 -State Listen -ErrorAction SilentlyContinue
if ($c) { Stop-Process -Id $c.OwningProcess -Force; 'Server beendet.' } else { 'Server läuft nicht.' }

$db = Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue
if ($db) {
  # Sauberes Herunterfahren (schreibt alles auf die Platte); Zugangsdaten stehen nur in .env
  $root = Split-Path -Parent $PSScriptRoot
  $envFile = Join-Path $root '.env'
  $user = $null; $pw = $null
  if (Test-Path $envFile) {
    foreach ($l in Get-Content $envFile) {
      if ($l -match '^\s*DB_USER\s*=\s*(.*)$') { $user = $Matches[1].Trim().Trim('"') }
      if ($l -match '^\s*DB_PASSWORD\s*=\s*(.*)$') { $pw = $Matches[1].Trim().Trim('"') }
    }
  }
  $admin = 'C:\xampp8.2\mysql\bin\mysqladmin.exe'
  if ($user -and (Test-Path $admin)) {
    $env:MYSQL_PWD = $pw
    & $admin -h 127.0.0.1 -u $user shutdown 2>&1 | Out-Null
    Remove-Item Env:\MYSQL_PWD -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 3
  if (Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue) {
    # Der App-Benutzer darf nicht herunterfahren -> Prozess beenden (InnoDB stellt sich beim Start selbst wieder her)
    $p = Get-Process mysqld -ErrorAction SilentlyContinue | Where-Object { $_.Path -like 'C:\xampp8.2\*' }
    if ($p) { $p | Stop-Process -Force }
  }
  Start-Sleep -Seconds 1
  if (Get-NetTCPConnection -LocalPort 3306 -State Listen -ErrorAction SilentlyContinue) { 'MySQL läuft noch.' } else { 'MySQL beendet.' }
} else { 'MySQL läuft nicht.' }
