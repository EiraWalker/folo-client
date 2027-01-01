$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$server = '.sources/foloscale-server'
if ((git -C $server rev-parse HEAD) -ne $env:FOLOSCALE_MINIFLUX_SHA) {
  throw 'Unexpected Miniflux checkout'
}
$env:CGO_ENABLED = '0'
$env:FOLOSCALE_BIN = Join-Path $env:RUNNER_TEMP 'foloscale-fixture.exe'
go -C $server build -o $env:FOLOSCALE_BIN ./main.go

$postgres = Get-ChildItem "$env:ProgramFiles/PostgreSQL/*/bin/pg_ctl.exe" |
  Sort-Object FullName -Descending | Select-Object -First 1
if (-not $postgres) { throw 'The Windows runner PostgreSQL installation was not found' }
$bin = $postgres.Directory.FullName
$db = Join-Path $env:RUNNER_TEMP 'foloscale-postgres'
$dbLog = Join-Path $env:RUNNER_TEMP 'foloscale-postgres.log'
$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 0)
$listener.Start()
$dbPort = $listener.LocalEndpoint.Port
$listener.Stop()
& "$bin/initdb.exe" -D $db -U fixture -A trust -E UTF8 --no-locale
try {
  & "$bin/pg_ctl.exe" start -D $db -l $dbLog -o "-h 127.0.0.1 -p $dbPort" -w
  & "$bin/createdb.exe" -h 127.0.0.1 -p $dbPort -U fixture first
  & "$bin/createdb.exe" -h 127.0.0.1 -p $dbPort -U fixture second
  $env:FOLOSCALE_WINDOWS_DB = "postgres://fixture@127.0.0.1:$dbPort"
  $env:FOLOSCALE_WIN_LIVE = '1'
  node scripts/test-foloscale-electron.mjs
} finally {
  & "$bin/pg_ctl.exe" stop -D $db -m fast -w
}
