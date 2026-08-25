[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-File {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "缺少${Description}：$Path"
    }
    if ((Get-Item -LiteralPath $Path).Length -le 0) {
        throw "${Description}为空：$Path"
    }
}

function Assert-SameFile {
    param(
        [Parameter(Mandatory = $true)]
        [string] $ExpectedPath,

        [Parameter(Mandatory = $true)]
        [string] $ActualPath,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    Assert-File -Path $ExpectedPath -Description "${Description}源文件"
    Assert-File -Path $ActualPath -Description "${Description}构建产物"
    $expectedHash = (Get-FileHash -LiteralPath $ExpectedPath -Algorithm SHA256).Hash
    $actualHash = (Get-FileHash -LiteralPath $ActualPath -Algorithm SHA256).Hash
    if ($actualHash -ne $expectedHash) {
        throw "${Description}在打包过程中发生了变化。"
    }
}

function Assert-X64PeFile {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path
    )

    Assert-File -Path $Path -Description '图形界面程序'
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
    $reader = [IO.BinaryReader]::new($stream)
    try {
        if ($reader.ReadUInt16() -ne 0x5A4D) {
            throw '图形界面程序不是有效的 Windows PE 文件（缺少 MZ 标记）。'
        }
        $stream.Position = 0x3C
        $peOffset = $reader.ReadInt32()
        if ($peOffset -lt 0x40 -or $peOffset -gt ($stream.Length - 6)) {
            throw '图形界面程序的 PE 头位置无效。'
        }
        $stream.Position = $peOffset
        if ($reader.ReadUInt32() -ne 0x00004550) {
            throw '图形界面程序不是有效的 Windows PE 文件（缺少 PE 标记）。'
        }
        if ($reader.ReadUInt16() -ne 0x8664) {
            throw '图形界面程序不是预期的 x64 架构。'
        }
    }
    finally {
        $reader.Dispose()
        $stream.Dispose()
    }
}

$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$distPath = Join-Path $projectRoot 'dist'
$appPath = Join-Path $distPath '视频保存器.exe'
$distWorkerPath = Join-Path $distPath 'downloader.js'
$distNodePath = Join-Path $distPath 'tools\node.exe'
$distFfmpegPath = Join-Path $distPath 'tools\ffmpeg.exe'
$distFfprobePath = Join-Path $distPath 'tools\ffprobe.exe'

$requiredFiles = @(
    $appPath,
    $distWorkerPath,
    $distNodePath,
    $distFfmpegPath,
    $distFfprobePath,
    (Join-Path $distPath 'README.md'),
    (Join-Path $distPath '使用说明.txt'),
    (Join-Path $distPath 'CONTRIBUTING.md'),
    (Join-Path $distPath 'SECURITY.md'),
    (Join-Path $distPath 'THIRD_PARTY_NOTICES.md'),
    (Join-Path $distPath 'LICENSE'),
    (Join-Path $distPath 'CHANGELOG.md'),
    (Join-Path $distPath 'assets\VideoSaver.png'),
    (Join-Path $distPath 'licenses\node\LICENSE.txt'),
    (Join-Path $distPath 'licenses\ffmpeg\LICENSE.txt'),
    (Join-Path $distPath 'licenses\ffmpeg\README.txt')
)
foreach ($file in $requiredFiles) {
    Assert-File -Path $file -Description 'dist 构建产物'
}

Assert-X64PeFile -Path $appPath

$copiesToCompare = @(
    @((Join-Path $projectRoot 'worker\downloader.js'), $distWorkerPath, '下载核心'),
    @((Join-Path $projectRoot 'vendor\node\node.exe'), $distNodePath, 'Node.js'),
    @((Join-Path $projectRoot 'vendor\ffmpeg\ffmpeg.exe'), $distFfmpegPath, 'FFmpeg'),
    @((Join-Path $projectRoot 'vendor\ffmpeg\ffprobe.exe'), $distFfprobePath, 'FFprobe'),
    @((Join-Path $projectRoot 'vendor\node\LICENSE.txt'), (Join-Path $distPath 'licenses\node\LICENSE.txt'), 'Node.js 许可文件'),
    @((Join-Path $projectRoot 'vendor\ffmpeg\LICENSE.txt'), (Join-Path $distPath 'licenses\ffmpeg\LICENSE.txt'), 'FFmpeg 许可文件'),
    @((Join-Path $projectRoot 'vendor\ffmpeg\README.txt'), (Join-Path $distPath 'licenses\ffmpeg\README.txt'), 'FFmpeg 构建说明'),
    @((Join-Path $projectRoot 'assets\VideoSaver.png'), (Join-Path $distPath 'assets\VideoSaver.png'), '应用 Logo'),
    @((Join-Path $projectRoot 'README.md'), (Join-Path $distPath 'README.md'), '项目说明'),
    @((Join-Path $projectRoot '使用说明.txt'), (Join-Path $distPath '使用说明.txt'), '快速使用说明'),
    @((Join-Path $projectRoot 'CONTRIBUTING.md'), (Join-Path $distPath 'CONTRIBUTING.md'), '贡献说明'),
    @((Join-Path $projectRoot 'SECURITY.md'), (Join-Path $distPath 'SECURITY.md'), '安全策略'),
    @((Join-Path $projectRoot 'THIRD_PARTY_NOTICES.md'), (Join-Path $distPath 'THIRD_PARTY_NOTICES.md'), '第三方许可说明'),
    @((Join-Path $projectRoot 'LICENSE'), (Join-Path $distPath 'LICENSE'), '项目许可文件'),
    @((Join-Path $projectRoot 'CHANGELOG.md'), (Join-Path $distPath 'CHANGELOG.md'), '更新日志')
)
foreach ($comparison in $copiesToCompare) {
    Assert-SameFile -ExpectedPath $comparison[0] -ActualPath $comparison[1] -Description $comparison[2]
}

$nodeVersion = (& $distNodePath --version 2>&1 | Out-String).Trim()
if ($LASTEXITCODE -ne 0 -or $nodeVersion -ne 'v24.6.0') {
    throw "dist 中的 Node.js 版本错误：$nodeVersion"
}

$ffmpegOutput = @(& $distFfmpegPath -version 2>&1)
$ffmpegExitCode = $LASTEXITCODE
$ffmpegVersion = [string] ($ffmpegOutput | Select-Object -First 1)
if ($ffmpegExitCode -ne 0 -or $ffmpegVersion -notmatch '^ffmpeg version 9\.0\.1-essentials_build-www\.gyan\.dev') {
    throw "dist 中的 FFmpeg 版本错误：$ffmpegVersion"
}

$ffprobeOutput = @(& $distFfprobePath -version 2>&1)
$ffprobeExitCode = $LASTEXITCODE
$ffprobeVersion = [string] ($ffprobeOutput | Select-Object -First 1)
if ($ffprobeExitCode -ne 0 -or $ffprobeVersion -notmatch '^ffprobe version 9\.0\.1-essentials_build-www\.gyan\.dev') {
    throw "dist 中的 FFprobe 版本错误：$ffprobeVersion"
}

& $distNodePath --check $distWorkerPath
if ($LASTEXITCODE -ne 0) {
    throw "dist 中的 downloader.js 语法检查失败，退出码：$LASTEXITCODE"
}

$temporaryFiles = @(Get-ChildItem -LiteralPath $distPath -Recurse -File | Where-Object {
    $_.Name -like '*.part' -or $_.Name -like '*.tmp' -or $_.Name -like '*.download-*'
})
if ($temporaryFiles.Count -gt 0) {
    throw "dist 中存在临时文件：$($temporaryFiles.FullName -join ', ')"
}

$totalBytes = (Get-ChildItem -LiteralPath $distPath -Recurse -File | Measure-Object -Property Length -Sum).Sum
Write-Host "dist 校验通过（$($requiredFiles.Count) 个必要文件，总大小 $totalBytes 字节）。" -ForegroundColor Green
