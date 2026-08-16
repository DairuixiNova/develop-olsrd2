<#
.SYNOPSIS
    Windows 下自动安装/升级 Node.js（最新 24.x LTS）与 npm（最新 12.x）。
    无需管理员权限：安装到当前用户目录，只修改当前用户的 PATH。

.DESCRIPTION
    项目要求（根 package.json engines + .npmrc engine-strict 强制校验）：
    node >= 24，npm >= 12（packageManager: npm@12.0.2）。

    - 已满足要求：直接跳过；
    - node 缺失或过旧：从镜像（默认腾讯云，失败回退华为云/官方源）下载
      最新 v24.x 的 zip，解压安装到 %LOCALAPPDATA%\Programs\nodejs，
      并把该目录写入【当前用户】PATH（无需管理员权限）；
    - node 已满足但 npm < 12：npm install -g npm@12。

    若检测到旧版 Node 位于系统目录（C:\Program Files\...），会给出醒目提示：
    Windows 的 PATH 中系统路径优先于用户路径，新装的用户版 Node 可能被旧版遮蔽，
    建议卸载旧版或请管理员将其从系统 PATH 中移除。

.PARAMETER Check
    仅检查当前 node/npm 版本是否满足要求，不执行安装。

.PARAMETER InstallDir
    自定义安装目录（默认 %LOCALAPPDATA%\Programs\nodejs）。

.PARAMETER SkipPath
    不写入当前用户 PATH（需要自行管理 PATH 时使用）。

.EXAMPLE
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup\setup-node.ps1
    powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup\setup-node.ps1 -Check
#>
[CmdletBinding()]
param(
    [switch]$Check,
    [string]$InstallDir = '',
    [switch]$SkipPath
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'   # 大幅加速 PS 5.1 的 Invoke-WebRequest

# PS 5.1 默认可能只协商 TLS 1.0/1.1，强制启用 TLS 1.2
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$ReqNodeMajor = 24
$ReqNodeMin = '24.19.0'                                        # 精确最低版本（与根 package.json engines 一致）
$ReqNpmMajor = 12
$NodeLine = 'latest-v24.x'                                   # Node 24 LTS 最新版目录
$Mirrors = @(
    'https://mirrors.cloud.tencent.com/nodejs-release',      # 腾讯云（主，实测与官方同步）
    'https://mirrors.huaweicloud.com/nodejs',                # 华为云
    'https://nodejs.org/dist'                                # 官方兜底
)
if ($env:NODE_MIRROR) { $Mirrors = @($env:NODE_MIRROR) }     # 测试/内网镜像用

$NpmRegistry = if ($env:NPM_REGISTRY) { $env:NPM_REGISTRY } else { 'https://mirrors.cloud.tencent.com/npm/' }

if (-not $InstallDir) {
    $localAppData = $env:LOCALAPPDATA
    if (-not $localAppData) { $localAppData = Join-Path $env:USERPROFILE 'AppData\Local' }
    $InstallDir = Join-Path $localAppData 'Programs\nodejs'
}

function Log($msg)  { Write-Host "[+] $msg" -ForegroundColor Green }
function Info($msg) { Write-Host "[*] $msg" -ForegroundColor Cyan }
function Warn($msg) { Write-Host "[!] $msg" -ForegroundColor Yellow }
function Die($msg)  { Write-Host "[x] $msg" -ForegroundColor Red; exit 1 }

function Get-NodeArch {
    # 32 位 PowerShell 跑在 64 位系统时用 PROCESSOR_ARCHITEW6432
    $arch = $env:PROCESSOR_ARCHITEW6432
    if (-not $arch) { $arch = $env:PROCESSOR_ARCHITECTURE }
    switch ($arch) {
        'AMD64' { return 'x64' }
        'ARM64' { return 'arm64' }
        'x86'   { return 'x86' }
        default { Die "不支持的 CPU 架构: $arch" }
    }
}

# 版本比较：Test-VersionGe '24.19.0' '24.19.0' / 'v24.19.0' 均可，A >= B 返回 $true
# 注意：PS 5.1 不支持把 if 当表达式用，必须写成语句形式
function Test-VersionGe {
    param([string]$A, [string]$B)
    $pa = $A.TrimStart('v') -split '\.'
    $pb = $B.TrimStart('v') -split '\.'
    for ($i = 0; $i -lt 3; $i++) {
        $na = 0; $nb = 0
        if ($i -lt $pa.Count) { $na = [int]$pa[$i] }
        if ($i -lt $pb.Count) { $nb = [int]$pb[$i] }
        if ($na -gt $nb) { return $true }
        if ($na -lt $nb) { return $false }
    }
    return $true
}

# 输出 node 完整版本号（未安装/不可用时输出空字符串）
function Get-NodeVersion {
    try {
        $v = & node -v 2>$null
        if ($LASTEXITCODE -eq 0 -and $v) { return [string]$v }
    } catch { }
    return ''
}

# 输出 node 主版本号（未安装/不可用时输出 0）
function Get-NodeMajor {
    try {
        $v = & node -v 2>$null
        if ($LASTEXITCODE -eq 0 -and $v -match '^v?(\d+)') { return [int]$Matches[1] }
    } catch { }
    return 0
}

function Get-NpmMajor {
    try {
        $v = & npm -v 2>$null
        if ($LASTEXITCODE -eq 0 -and $v -match '^(\d+)') { return [int]$Matches[1] }
    } catch { }
    return 0
}

# 从镜像 latest-v24.x/SHASUMS256.txt 解析当前架构的 zip 文件名与 SHA256
function Resolve-NodeRelease {
    param([string]$Base)
    try {
        $sums = (Invoke-WebRequest -UseBasicParsing -Uri "$Base/$NodeLine/SHASUMS256.txt" -TimeoutSec 60).Content
    } catch { return $null }
    # PS 5.1 对非 text/plain 响应会把 Content 返回为字节数组，统一转成字符串
    if ($sums -is [byte[]]) { $sums = [System.Text.Encoding]::UTF8.GetString($sums) }
    $pat = "node-v\d+\.\d+\.\d+-win-$Arch\.zip"
    $line = ($sums -split "`r?`n") | Where-Object { $_ -match $pat } | Select-Object -First 1
    if (-not $line) { return $null }
    $parts = $line.Trim() -split '\s+'
    if ($parts.Count -lt 2) { return $null }
    # 关键：镜像的 latest-v24.x 可能滞后（如 npmmirror 曾停在 v24.9.0），
    # 必须精确校验 >= $ReqNodeMin，否则装上不满足项目 engines 的旧版会误报成功
    $ver = $null
    if ($parts[1] -match 'node-(v\d+\.\d+\.\d+)-win-') { $ver = $Matches[1] }
    if (-not $ver -or -not (Test-VersionGe $ver $ReqNodeMin)) {
        Warn "该镜像的 latest-v24.x 滞后（$ver < 要求的 $ReqNodeMin），跳过此镜像"
        return $null
    }
    return [pscustomobject]@{ FileName = $parts[1]; Sha256 = $parts[0] }
}

function Install-NodeUser {
    param([string]$ZipUrl, [string]$Sha256)

    New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null

    $tmpDir = Join-Path $env:TEMP ("node-setup-" + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmpDir | Out-Null
    try {
        $zip = Join-Path $tmpDir 'node.zip'
        Info "下载 $ZipUrl ..."
        $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
        if ($curl) {
            & curl.exe -fL --retry 3 --connect-timeout 10 -o $zip $ZipUrl
            if ($LASTEXITCODE -ne 0) { throw "curl 下载失败（退出码 $LASTEXITCODE）" }
        } else {
            Invoke-WebRequest -UseBasicParsing -Uri $ZipUrl -OutFile $zip -TimeoutSec 600 -MaximumRedirection 5
        }

        Info '校验 SHA256 ...'
        $hash = (Get-FileHash -Algorithm SHA256 -Path $zip).Hash.ToLower()
        if ($hash -ne $Sha256.ToLower()) {
            throw 'SHA256 校验失败（下载文件可能损坏），请重试'
        }

        Info "解压安装到 $InstallDir ..."
        $extract = Join-Path $tmpDir 'extract'
        Expand-Archive -Path $zip -DestinationPath $extract -Force
        $inner = Get-ChildItem -Path $extract -Directory | Select-Object -First 1
        if (-not $inner) { throw '压缩包内容异常' }
        Get-ChildItem -Path $inner.FullName -Force | Copy-Item -Destination $InstallDir -Recurse -Force

        if (-not (Test-Path (Join-Path $InstallDir 'node.exe'))) {
            throw '安装目录缺少 node.exe，解压或复制可能失败'
        }
    } finally {
        Remove-Item -Path $tmpDir -Recurse -Force -ErrorAction SilentlyContinue
    }

    # 写入当前用户 PATH（安装目录放最前，尽可能优先于系统 PATH 中的旧版 node）
    if (-not $SkipPath) {
        $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
        $entries = @($userPath -split ';' | Where-Object { $_ -ne '' })
        if ($entries -notcontains $InstallDir) {
            $newPath = ($InstallDir + ';' + ($entries -join ';')).TrimEnd(';')
            [Environment]::SetEnvironmentVariable('Path', $newPath, 'User')
            Info "已将 $InstallDir 写入当前用户 PATH（新开终端自动生效）"
        }
    }
    # 当前进程立即生效
    if ($env:Path -notlike "*$InstallDir*") {
        $env:Path = $InstallDir + ';' + $env:Path
    }

    # 与官方 Node.js MSI 安装器行为一致：放开当前用户的 PowerShell 执行策略，
    # 否则解压安装后，在 PowerShell 里执行 npm 会报 "npm.ps1 无法加载"（执行策略限制）
    try {
        Set-ExecutionPolicy -Scope CurrentUser -ExecutionPolicy RemoteSigned -Force -ErrorAction Stop
        Info '已设置当前用户 PowerShell 执行策略为 RemoteSigned（等价官方 MSI 安装器的行为）'
    } catch {
        Warn '未能自动设置 PowerShell 执行策略；若 PowerShell 中执行 npm 报 "npm.ps1 无法加载"，请手动运行:'
        Warn '  Set-ExecutionPolicy -Scope CurrentUser RemoteSigned'
    }

    Log "Node.js 安装完成: $(& node -v)"
}

function Update-Npm {
    param([string]$NodeDir)
    Info '升级 npm 到 12.x ...'
    $npmCmd = Join-Path $NodeDir 'npm.cmd'
    try {
        & $npmCmd install -g "npm@$ReqNpmMajor" --registry $NpmRegistry --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm 升级失败（退出码 $LASTEXITCODE）" }
    } catch {
        Die "npm 全局升级失败：$($_.Exception.Message)`n可能原因：1) 网络不可用或镜像源被屏蔽；2) 现有 Node 装在系统目录（如 C:\Program Files\nodejs），普通用户无写权限。请检查网络后重试；如为权限问题，请以管理员身份打开 PowerShell 后重试，或先卸载旧版 Node。"
    }
}

# ============================================================ 主流程
$Arch = Get-NodeArch
$nodeVer = Get-NodeVersion
$nodeMaj = Get-NodeMajor
$npmMaj = Get-NpmMajor
$nodeDisp = if ($nodeMaj -gt 0) { $nodeVer.Trim() } else { '未安装' }
$npmDisp = if ($npmMaj -gt 0) { (& npm -v).Trim() } else { '未安装' }

Write-Host ''
Write-Host '==============================================' -ForegroundColor DarkGray
Write-Host " Node.js / npm 环境安装（Windows/$Arch）"
Write-Host " 要求: node >= $ReqNodeMin, npm >= $ReqNpmMajor"
Write-Host " 当前: node $nodeDisp / npm $npmDisp"
Write-Host '==============================================' -ForegroundColor DarkGray
Write-Host ''

$nodeOk = (Test-VersionGe $nodeVer $ReqNodeMin)
if ($nodeOk -and $npmMaj -ge $ReqNpmMajor) {
    Log '当前环境已满足要求，无需安装'
    exit 0
}

if ($Check) {
    Die "未满足要求：需要 node >= $ReqNodeMin 且 npm >= $ReqNpmMajor。直接运行本脚本（不带 -Check）即可自动安装"
}

# 旧版 Node 位于系统目录时的遮蔽提醒
if ($nodeMaj -gt 0 -and -not $nodeOk) {
    try { $oldNodePath = (Get-Command node -ErrorAction Stop).Source } catch { $oldNodePath = '' }
    if ($oldNodePath -and $oldNodePath -match ('^' + [regex]::Escape($env:ProgramFiles))) {
        Warn "检测到系统目录中的旧版 Node: $oldNodePath"
        Warn 'Windows 的 PATH 中系统路径优先于用户路径，新装的用户版 Node 可能被旧版遮蔽。'
        Warn '建议卸载旧版 Node，或请管理员将其从系统 PATH 中移除；脚本仍会继续安装用户版。'
    }
}

if (-not $nodeOk) {
    # 需要完整安装：Node.js 24 官方已不再提供 32 位 Windows（win-x86）二进制。
    # 该检查只放在此处（下载安装包路径）：node 已满足时仅升级 npm 不涉及架构。
    if ($Arch -eq 'x86') {
        Die '检测到 32 位 x86 系统：Node.js 24 官方已不再提供 win-x86 安装包（需 node >= 24.19.0）。请使用 64 位系统，或前往官网手动安装'
    }
    # 先从镜像解析最新 v24.x 下载地址（多个镜像依次尝试）
    $zipUrl = ''
    $release = $null
    foreach ($base in $Mirrors) {
        Info "查询镜像 $base ..."
        $release = Resolve-NodeRelease -Base $base
        if ($release) {
            $zipUrl = "$base/$NodeLine/$($release.FileName)"
            break
        }
        Warn '该镜像不可用或未找到匹配的安装包，尝试下一个...'
    }
    if (-not $zipUrl) {
        Die '所有镜像均不可用，请检查网络后重试'
    }

    Install-NodeUser -ZipUrl $zipUrl -Sha256 $release.Sha256
    Update-Npm -NodeDir $InstallDir
} else {
    # node 已满足、仅 npm 过旧：直接在现有 node 上全局升级 npm（无需联网下载 Node）
    $nodeDir = Split-Path (Get-Command node).Source -Parent
    Update-Npm -NodeDir $nodeDir
}

$finalNode = Get-NodeVersion
$finalNpm = Get-NpmMajor
if ((Test-VersionGe $finalNode $ReqNodeMin) -and $finalNpm -ge $ReqNpmMajor) {
    Log "环境就绪: node $(& node -v) / npm $(& npm -v)"
} else {
    Warn '当前终端已生效；若新开终端仍显示旧版本，请检查系统 PATH 中的旧版 Node（见上方提示）。'
}

Write-Host ''
Log '安装完成！请【新开一个终端】后执行:'
Write-Host '    node -v && npm -v' -ForegroundColor White
Write-Host '    cd 项目目录 && npm ci && npm start' -ForegroundColor White
