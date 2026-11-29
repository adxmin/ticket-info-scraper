@echo off
chcp 65001 >nul
pushd "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$script = Get-ChildItem -LiteralPath . -Filter '*.ps1' | Where-Object { Select-String -LiteralPath $_.FullName -Pattern 'FEISHU_APP_ID' -Quiet } | Select-Object -First 1; if (-not $script) { Write-Error 'Cannot find the sync startup script.'; exit 1 }; & $script.FullName"
popd
