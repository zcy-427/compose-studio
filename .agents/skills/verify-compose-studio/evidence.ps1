param([switch]$Delivery)

$ErrorActionPreference = 'Stop'
$command = if ($Delivery) { @('run', 'delivery', '--', 'verify') } else { @('run', 'verify') }
$out = Join-Path ([IO.Path]::GetTempPath()) ('compose-studio-evidence-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $out | Out-Null
$log = Join-Path $out 'verify.txt'
$old = $env:STUDIO_TEST_SCREENSHOTS
$stages = @(
  'Docker engine and web typecheck OK'
  'Temporary projects, composition, cancellation and input limits OK'
  'Local workspace, CSRF, settings revision and preferences OK'
  'Service and database recovery OK'
  'Exclusive editing, handoff, disconnected copies and lease expiry OK'
  'Safe drafts, unfinished YAML, handoff, stale revisions and disk isolation OK'
  'Project save, full target set, safety gates, late edits and disk readback OK'
  'Conflict review, revision fences, exclusive restore and merged disk readback OK'
  'YAML save gate, cross-environment navigation, draft restore, 422 and three-file retry OK'
  'Mounted search, selection, read-only aliases and boundary checks OK'
  'New browser, persistence and mount permissions OK'
  'Password, logout and idle expiry OK'
  'Reverse proxy and direct access denial OK'
)
Write-Output "Evidence: $out"
try {
  $env:STUDIO_TEST_SCREENSHOTS = $out
  ('npm ' + ($command -join ' ')) | Set-Content -LiteralPath $log
  npm @command | Where-Object {
    $_ -cin $stages -or $_ -cmatch '^Testing isolated deployments: studio-test-[0-9a-f-]{36}$' -or
      $_ -cmatch '^ℹ (tests|pass|fail) [0-9]+$'
  } | Tee-Object -FilePath $log -Append
  $code = $LASTEXITCODE
  "exit=$code" | Add-Content -LiteralPath $log
  if ($code -ne 0) { throw "Verification failed ($code)" }
} finally {
  $env:STUDIO_TEST_SCREENSHOTS = $old
}
