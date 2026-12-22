$log = "C:\Users\raja dafa\agent-office\tools\install-remaining.log"
"$(Get-Date) START" | Out-File -Encoding utf8 $log
foreach ($p in @(
  @{id="KDE.Krita"; name="Krita"},
  @{id="GIMP.GIMP.3"; name="GIMP"}
)) {
  "$(Get-Date) Installing $($p.name)..." | Out-File -Append -Encoding utf8 $log
  $out = winget install --id $p.id -e --accept-package-agreements --accept-source-agreements 2>&1 | Out-String
  $tail = ($out -split "`n" | Where-Object { $_ -match '\S' } | Select-Object -Last 5) -join ' | '
  "$(Get-Date) $($p.name) exit=$LASTEXITCODE $tail" | Out-File -Append -Encoding utf8 $log
}
"$(Get-Date) DONE" | Out-File -Append -Encoding utf8 $log
