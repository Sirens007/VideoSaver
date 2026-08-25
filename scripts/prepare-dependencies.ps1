[CmdletBinding()]
param(
    [string] $CacheDirectory = (Join-Path ([IO.Path]::GetTempPath()) 'VideoSaver-dependencies'),

    [switch] $Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest

# These values intentionally lock both the upstream archives and the exact
# executables copied into vendor/.  Update them together when upgrading a
# runtime.  Archive hashes come from the upstream release metadata.
$nodeVersion = '24.6.0'
$nodeArchiveName = "node-v$nodeVersion-win-x64.zip"
$nodeArchiveUrl = "https://nodejs.org/dist/v$nodeVersion/$nodeArchiveName"
$nodeArchiveSha256 = '3a6d32fe5883698e6c59ca5a6554b41c1b2a95db4f7ab7c4edd272f4391780da'
$nodeExeSha256 = '3428a3d055501883385d78b19128550d3e8be39a89e7edba683a9b06830257c7'
$nodeLicenseSha256 = 'b4c7840e841ab8f14543646bd941d01a459fb0f8ce1249244341b2a63272ca79'

$ffmpegVersion = '9.0.1'
$ffmpegArchiveName = "ffmpeg-$ffmpegVersion-essentials_build.zip"
$ffmpegArchiveUrl = "https://github.com/GyanD/codexffmpeg/releases/download/$ffmpegVersion/$ffmpegArchiveName"
$ffmpegArchiveSha256 = 'fec81ae03971d9dd4be3ebe02e263bd2ec1d789483f931bdba5f5715e65da2e9'
$ffmpegExeSha256 = '72a489eccd008c2ec2c0a5856c5c75bc3d8bbfa90166c4566865c246445e6aa3'
$ffprobeExeSha256 = '19202b23c0043f15ad1b7bce2344f406fd52bd6efd8f995ce02e7392a1cec52f'
$ffmpegLicenseSha256 = '8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903'
$ffmpegReadmeSha256 = '1c8c50e4df1623673ec236bafe774f3c4ee41a1e6b0cde05e31b7d89b31efa06'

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

function Assert-Sha256 {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [string] $Expected,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    Assert-File -Path $Path -Description $Description
    $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($actual -ne $Expected.ToLowerInvariant()) {
        throw "${Description}的 SHA256 不匹配。期望：$Expected；实际：$actual"
    }
}

function Test-Sha256 {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [string] $Expected
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        return $false
    }
    $actual = (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant()
    return $actual -eq $Expected.ToLowerInvariant()
}

function Get-LockedArchive {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Url,

        [Parameter(Mandatory = $true)]
        [string] $Destination,

        [Parameter(Mandatory = $true)]
        [string] $ExpectedSha256,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    if ($Force -and (Test-Path -LiteralPath $Destination -PathType Leaf)) {
        Remove-Item -LiteralPath $Destination -Force
    }

    if (Test-Path -LiteralPath $Destination -PathType Leaf) {
        if (Test-Sha256 -Path $Destination -Expected $ExpectedSha256) {
            Write-Host "使用已校验的缓存：$Destination"
            return
        }

        Write-Warning "${Description}缓存校验失败，将重新下载。"
        Remove-Item -LiteralPath $Destination -Force
    }

    $partialPath = "$Destination.download-$PID-$([Guid]::NewGuid().ToString('N'))"
    try {
        for ($attempt = 1; $attempt -le 3; $attempt += 1) {
            try {
                if (Test-Path -LiteralPath $partialPath) {
                    Remove-Item -LiteralPath $partialPath -Force
                }
            Write-Host "正在下载${Description}（第 $attempt/3 次）：$Url"
                Invoke-WebRequest `
                    -UseBasicParsing `
                    -Uri $Url `
                    -OutFile $partialPath `
                    -Headers @{ 'User-Agent' = 'VideoSaver dependency bootstrap/1.0' }
                break
            }
            catch {
                if ($attempt -eq 3) {
                    throw
                }
                Write-Warning "下载失败，将重试：$($_.Exception.Message)"
                Start-Sleep -Seconds (2 * $attempt)
            }
        }

        Assert-Sha256 -Path $partialPath -Expected $ExpectedSha256 -Description "${Description}压缩包"
        Move-Item -LiteralPath $partialPath -Destination $Destination -Force
    }
    finally {
        if (Test-Path -LiteralPath $partialPath -PathType Leaf) {
            Remove-Item -LiteralPath $partialPath -Force
        }
    }
}

function Remove-ExtractionDirectory {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [string] $AllowedRoot
    )

    $resolvedRoot = [IO.Path]::GetFullPath($AllowedRoot).TrimEnd('\') + '\'
    $resolvedPath = [IO.Path]::GetFullPath($Path).TrimEnd('\')
    $leaf = Split-Path -Leaf $resolvedPath
    if (-not $resolvedPath.StartsWith($resolvedRoot, [StringComparison]::OrdinalIgnoreCase) -or
        -not $leaf.StartsWith('extract-', [StringComparison]::Ordinal)) {
        throw "拒绝清理不在依赖缓存中的路径：$resolvedPath"
    }

    if (Test-Path -LiteralPath $resolvedPath) {
        Remove-Item -LiteralPath $resolvedPath -Recurse -Force
    }
}

function Assert-RuntimeVersions {
    param(
        [Parameter(Mandatory = $true)]
        [string] $NodePath,

        [Parameter(Mandatory = $true)]
        [string] $FfmpegPath,

        [Parameter(Mandatory = $true)]
        [string] $FfprobePath
    )

    $reportedNodeVersion = (& $NodePath --version 2>&1 | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or $reportedNodeVersion -ne "v$nodeVersion") {
        throw "Node.js 版本校验失败。期望：v$nodeVersion；实际：$reportedNodeVersion"
    }

    $ffmpegOutput = @(& $FfmpegPath -version 2>&1)
    $ffmpegExitCode = $LASTEXITCODE
    $ffmpegFirstLine = [string] ($ffmpegOutput | Select-Object -First 1)
    if ($ffmpegExitCode -ne 0 -or $ffmpegFirstLine -notmatch "^ffmpeg version $([regex]::Escape($ffmpegVersion))-essentials_build-www\.gyan\.dev") {
        throw "FFmpeg 版本校验失败：$ffmpegFirstLine"
    }

    $ffprobeOutput = @(& $FfprobePath -version 2>&1)
    $ffprobeExitCode = $LASTEXITCODE
    $ffprobeFirstLine = [string] ($ffprobeOutput | Select-Object -First 1)
    if ($ffprobeExitCode -ne 0 -or $ffprobeFirstLine -notmatch "^ffprobe version $([regex]::Escape($ffmpegVersion))-essentials_build-www\.gyan\.dev") {
        throw "FFprobe 版本校验失败：$ffprobeFirstLine"
    }
}

$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$vendorNodeDirectory = Join-Path $projectRoot 'vendor\node'
$vendorFfmpegDirectory = Join-Path $projectRoot 'vendor\ffmpeg'
$nodeExePath = Join-Path $vendorNodeDirectory 'node.exe'
$nodeLicensePath = Join-Path $vendorNodeDirectory 'LICENSE.txt'
$ffmpegExePath = Join-Path $vendorFfmpegDirectory 'ffmpeg.exe'
$ffprobeExePath = Join-Path $vendorFfmpegDirectory 'ffprobe.exe'
$ffmpegLicensePath = Join-Path $vendorFfmpegDirectory 'LICENSE.txt'
$ffmpegReadmePath = Join-Path $vendorFfmpegDirectory 'README.txt'

$existingFilesAreComplete =
    (Test-Sha256 -Path $nodeExePath -Expected $nodeExeSha256) -and
    (Test-Sha256 -Path $ffmpegExePath -Expected $ffmpegExeSha256) -and
    (Test-Sha256 -Path $ffprobeExePath -Expected $ffprobeExeSha256) -and
    (Test-Sha256 -Path $nodeLicensePath -Expected $nodeLicenseSha256) -and
    (Test-Sha256 -Path $ffmpegLicensePath -Expected $ffmpegLicenseSha256) -and
    (Test-Sha256 -Path $ffmpegReadmePath -Expected $ffmpegReadmeSha256)

if ($existingFilesAreComplete -and -not $Force) {
    Assert-RuntimeVersions -NodePath $nodeExePath -FfmpegPath $ffmpegExePath -FfprobePath $ffprobeExePath
    Write-Host 'vendor 依赖已存在，哈希与版本均正确。' -ForegroundColor Green
    return
}

if ([Net.ServicePointManager]::SecurityProtocol -band [Net.SecurityProtocolType]::Tls12) {
    # TLS 1.2 is already enabled.
}
else {
    [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}

New-Item -ItemType Directory -Path $CacheDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $vendorNodeDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $vendorFfmpegDirectory -Force | Out-Null

$nodeArchivePath = Join-Path $CacheDirectory $nodeArchiveName
$ffmpegArchivePath = Join-Path $CacheDirectory $ffmpegArchiveName
Get-LockedArchive -Url $nodeArchiveUrl -Destination $nodeArchivePath -ExpectedSha256 $nodeArchiveSha256 -Description 'Node.js'
Get-LockedArchive -Url $ffmpegArchiveUrl -Destination $ffmpegArchivePath -ExpectedSha256 $ffmpegArchiveSha256 -Description 'FFmpeg'

$extractionRoot = Join-Path $CacheDirectory ("extract-$PID-$([Guid]::NewGuid().ToString('N'))")
try {
    $nodeExtractionPath = Join-Path $extractionRoot 'node'
    $ffmpegExtractionPath = Join-Path $extractionRoot 'ffmpeg'
    New-Item -ItemType Directory -Path $nodeExtractionPath -Force | Out-Null
    New-Item -ItemType Directory -Path $ffmpegExtractionPath -Force | Out-Null

    Write-Host '正在解压并安装锁定版本的依赖……'
    Expand-Archive -LiteralPath $nodeArchivePath -DestinationPath $nodeExtractionPath -Force
    Expand-Archive -LiteralPath $ffmpegArchivePath -DestinationPath $ffmpegExtractionPath -Force

    $nodeSourceRoot = Join-Path $nodeExtractionPath "node-v$nodeVersion-win-x64"
    $ffmpegSourceRoot = Join-Path $ffmpegExtractionPath "ffmpeg-$ffmpegVersion-essentials_build"
    $nodeSourceExe = Join-Path $nodeSourceRoot 'node.exe'
    $nodeSourceLicense = Join-Path $nodeSourceRoot 'LICENSE'
    $ffmpegSourceExe = Join-Path $ffmpegSourceRoot 'bin\ffmpeg.exe'
    $ffprobeSourceExe = Join-Path $ffmpegSourceRoot 'bin\ffprobe.exe'
    $ffmpegSourceLicense = Join-Path $ffmpegSourceRoot 'LICENSE'
    $ffmpegSourceReadme = Join-Path $ffmpegSourceRoot 'README.txt'

    Assert-Sha256 -Path $nodeSourceExe -Expected $nodeExeSha256 -Description 'Node.js 可执行文件'
    Assert-Sha256 -Path $nodeSourceLicense -Expected $nodeLicenseSha256 -Description 'Node.js 许可文件'
    Assert-Sha256 -Path $ffmpegSourceExe -Expected $ffmpegExeSha256 -Description 'FFmpeg 可执行文件'
    Assert-Sha256 -Path $ffprobeSourceExe -Expected $ffprobeExeSha256 -Description 'FFprobe 可执行文件'
    Assert-Sha256 -Path $ffmpegSourceLicense -Expected $ffmpegLicenseSha256 -Description 'FFmpeg 许可文件'
    Assert-Sha256 -Path $ffmpegSourceReadme -Expected $ffmpegReadmeSha256 -Description 'FFmpeg 构建说明'

    Copy-Item -LiteralPath $nodeSourceExe -Destination $nodeExePath -Force
    Copy-Item -LiteralPath $nodeSourceLicense -Destination $nodeLicensePath -Force
    Copy-Item -LiteralPath $ffmpegSourceExe -Destination $ffmpegExePath -Force
    Copy-Item -LiteralPath $ffprobeSourceExe -Destination $ffprobeExePath -Force
    Copy-Item -LiteralPath $ffmpegSourceLicense -Destination $ffmpegLicensePath -Force
    Copy-Item -LiteralPath $ffmpegSourceReadme -Destination $ffmpegReadmePath -Force
}
finally {
    Remove-ExtractionDirectory -Path $extractionRoot -AllowedRoot $CacheDirectory
}

Assert-Sha256 -Path $nodeExePath -Expected $nodeExeSha256 -Description '安装后的 Node.js'
Assert-Sha256 -Path $nodeLicensePath -Expected $nodeLicenseSha256 -Description '安装后的 Node.js 许可文件'
Assert-Sha256 -Path $ffmpegExePath -Expected $ffmpegExeSha256 -Description '安装后的 FFmpeg'
Assert-Sha256 -Path $ffprobeExePath -Expected $ffprobeExeSha256 -Description '安装后的 FFprobe'
Assert-Sha256 -Path $ffmpegLicensePath -Expected $ffmpegLicenseSha256 -Description '安装后的 FFmpeg 许可文件'
Assert-Sha256 -Path $ffmpegReadmePath -Expected $ffmpegReadmeSha256 -Description '安装后的 FFmpeg 构建说明'
Assert-RuntimeVersions -NodePath $nodeExePath -FfmpegPath $ffmpegExePath -FfprobePath $ffprobeExePath

Write-Host ''
Write-Host '依赖准备完成：' -ForegroundColor Green
Write-Host "  Node.js v$nodeVersion (win-x64)"
Write-Host "  FFmpeg $ffmpegVersion essentials (win-x64)"
