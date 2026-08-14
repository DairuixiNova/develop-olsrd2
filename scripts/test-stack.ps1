# 现场采集全链路测试编排（Windows 开发机）
# 在同一 pwsh 进程内启动 ZLM/broadband/dualcom → 跑完测试 → 同上下文清理（不留孤儿进程）
# 用法: powershell -ExecutionPolicy Bypass -File scripts\test-stack.ps1
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$zlm = Join-Path $root 'broadband-webview\zlmediakit\windows\x64\MediaServer.exe'
$zlmCfg = Join-Path $root 'broadband-webview\zlmediakit\config\config.ini'

Write-Host "== 启动测试栈 =="
Copy-Item $zlmCfg "$zlmCfg.bak-test" -Force
$zlmProc = Start-Process -FilePath $zlm -ArgumentList '-c', $zlmCfg -PassThru -WindowStyle Hidden
$bbProc = Start-Process -FilePath node -ArgumentList 'server/src/index.js' -WorkingDirectory (Join-Path $root 'broadband-webview') -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'broadband-webview\log\test-bb.log') -RedirectStandardError (Join-Path $root 'broadband-webview\log\test-bb.err.log')
$dcProc = Start-Process -FilePath node -ArgumentList 'server/src/index.js' -WorkingDirectory (Join-Path $root 'dualcom-webview') -PassThru -WindowStyle Hidden -RedirectStandardOutput (Join-Path $root 'dualcom-webview\log\test-dc.log') -RedirectStandardError (Join-Path $root 'dualcom-webview\log\test-dc.err.log')

Write-Host "ZLM PID=$($zlmProc.Id)  broadband PID=$($bbProc.Id)  dualcom PID=$($dcProc.Id)"

# 等待就绪
$ready = $false
for ($i = 0; $i -lt 30; $i++) {
  Start-Sleep -Seconds 1
  try {
    $bb = Invoke-WebRequest -Uri 'http://127.0.0.1:8080/api/health' -TimeoutSec 2 -UseBasicParsing
    $dc = Invoke-WebRequest -Uri 'http://127.0.0.1:8091/health' -TimeoutSec 2 -UseBasicParsing
    $z = Invoke-WebRequest -Uri "http://127.0.0.1:8082/index/api/getMediaList?secret=BxvPIzwKmAY90pFDssPMyYy50PHEf2h4" -TimeoutSec 2 -UseBasicParsing
    if ($bb.StatusCode -eq 200 -and $dc.StatusCode -eq 200 -and $z.StatusCode -eq 200) { $ready = $true; break }
  } catch { }
}
if (-not $ready) {
  Write-Host "[FAIL] 服务未在 30s 内就绪，终止"
  foreach ($p in @($dcProc, $bbProc, $zlmProc)) { Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue }
  exit 1
}
Write-Host "服务就绪"

# 跑测试
$liveExit = 0; $dcExit = 0
node (Join-Path $root 'scripts\test-live-api.cjs'); $liveExit = $LASTEXITCODE
node (Join-Path $root 'scripts\test-dualcom-api.cjs'); $dcExit = $LASTEXITCODE

# 附加检查：broadband 旧路由回归（录制配置/文件列表路由仍可达）
Write-Host "== 附加回归：broadband 原路由 =="
try {
  $cfg = Invoke-WebRequest -Uri 'http://127.0.0.1:8080/api/recordings/config' -TimeoutSec 5 -UseBasicParsing
  Write-Host "recordings/config -> $($cfg.StatusCode)"
  $rf = Invoke-WebRequest -Uri 'http://127.0.0.1:8080/api/recordings/files' -TimeoutSec 5 -UseBasicParsing
  Write-Host "recordings/files -> $($rf.StatusCode)"
} catch { Write-Host "旧路由回归检查失败: $($_.Exception.Message)" }

# 清理：先杀子进程（同上下文，权限充足）
Write-Host "== 清理 =="
foreach ($p in @($dcProc, $bbProc, $zlmProc)) {
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
}
Start-Sleep -Seconds 2

# 兜底：按名字清理
Get-Process MediaServer -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

# 恢复 config.ini（若 ZLM 回写）
$cur = Get-Content $zlmCfg -Raw
$bak = Get-Content "$zlmCfg.bak-test" -Raw
if ($cur -ceq $bak) {
  Write-Host "config.ini unchanged"
} else {
  Copy-Item "$zlmCfg.bak-test" $zlmCfg -Force
  Write-Host "config.ini restored"
}
Remove-Item "$zlmCfg.bak-test" -Force -ErrorAction SilentlyContinue
Remove-Item (Join-Path $root 'scripts\tmp-export-test.zip') -Force -ErrorAction SilentlyContinue

# 确认端口释放
$left = @()
foreach ($port in 8080, 8082, 8091, 8092) {
  try { Invoke-WebRequest -Uri "http://127.0.0.1:$port/health" -TimeoutSec 2 -UseBasicParsing | Out-Null; $left += $port } catch { }
}
if ($left.Count) { Write-Host "[WARN] 端口仍占用: $($left -join ',')" } else { Write-Host "所有测试端口已释放" }

Write-Host "== 结果: live=$liveExit dualcom=$dcExit =="
if ($liveExit -ne 0 -or $dcExit -ne 0) { exit 1 } else { exit 0 }
