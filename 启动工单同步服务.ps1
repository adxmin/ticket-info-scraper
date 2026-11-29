$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

function Stop-WithMessage([string]$Message) {
    Write-Host "`n$Message" -ForegroundColor Red
    Read-Host '按 Enter 关闭窗口'
    exit 1
}

$envFile = Join-Path $PSScriptRoot '.env'
if (-not (Test-Path -LiteralPath $envFile)) {
    Stop-WithMessage '没有找到 .env 配置文件。请先把 .env.example 复制为 .env，并填写飞书应用配置与同步密钥。'
}

foreach ($line in Get-Content -LiteralPath $envFile -Encoding UTF8) {
    $trimmed = $line.Trim()
    if (-not $trimmed -or $trimmed.StartsWith('#')) { continue }
    $separator = $trimmed.IndexOf('=')
    if ($separator -le 0) { continue }
    $name = $trimmed.Substring(0, $separator).Trim()
    $value = $trimmed.Substring($separator + 1).Trim()
    if (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'"))) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    [Environment]::SetEnvironmentVariable($name, $value, 'Process')
}

$required = @('FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'FEISHU_WIKI_NODE_TOKEN', 'SYNC_API_KEY')
$missing = @($required | Where-Object { -not [Environment]::GetEnvironmentVariable($_) -or [Environment]::GetEnvironmentVariable($_).StartsWith('replace_', [StringComparison]::OrdinalIgnoreCase) })
if ($missing.Count -gt 0) {
    Stop-WithMessage ("请先在 .env 中填写有效配置：" + ($missing -join ', '))
}
if ($env:SYNC_API_KEY.Length -lt 24) {
    Stop-WithMessage 'SYNC_API_KEY 至少需要 24 个字符。'
}

try {
    $null = Get-Command node -ErrorAction Stop
    $null = Get-Command npm -ErrorAction Stop
} catch {
    Stop-WithMessage '未检测到 Node.js/npm。请先安装 Node.js 22.13 或更高版本，再重新打开此脚本。'
}

$nodeVersion = (& node --version).Trim().TrimStart('v')
$versionParts = $nodeVersion.Split('.')
if ([int]$versionParts[0] -lt 22 -or ([int]$versionParts[0] -eq 22 -and [int]$versionParts[1] -lt 13)) {
    Stop-WithMessage "当前 Node.js 版本为 $nodeVersion，需要 22.13 或更高版本。"
}

$dbPath = $env:SYNC_DB_PATH
if (-not $dbPath) { $dbPath = './data/ticket-sync.sqlite' }
if (-not [IO.Path]::IsPathRooted($dbPath)) { $dbPath = Join-Path $PSScriptRoot $dbPath }
$dbDirectory = Split-Path -Parent $dbPath
if ($dbDirectory) { New-Item -ItemType Directory -Force -Path $dbDirectory | Out-Null }
$env:SYNC_DB_PATH = $dbPath

Write-Host '工单飞书同步服务正在启动。关闭此窗口或按 Ctrl+C 可停止服务。' -ForegroundColor Green
Write-Host "局域网服务端口: $($env:PORT)"
Write-Host ("本机健康检查: http://localhost:" + $env:PORT + "/health")
Write-Host ''
npm run start:sync
if ($LASTEXITCODE -ne 0) {
    Write-Host "`n同步服务已退出，退出代码：$LASTEXITCODE" -ForegroundColor Yellow
    Read-Host '按 Enter 关闭窗口'
}
