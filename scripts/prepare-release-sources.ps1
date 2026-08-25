[CmdletBinding()]
param(
    [string] $OutputDirectory,

    [string] $CacheDirectory = (Join-Path ([IO.Path]::GetTempPath()) 'VideoSaver-release-sources'),

    [switch] $Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Set-StrictMode -Version Latest

$ffmpegVersion = '9.0.1'
$ffmpegCommit = 'bf1b838f2ab88b4f8fd83443325c782ea0e0f7fa'
$ffmpegArchiveName = 'ffmpeg-9.0.1-source-bf1b838f2a.zip'
$ffmpegArchiveUrl = "https://codeload.github.com/FFmpeg/FFmpeg/zip/$ffmpegCommit"
$ffmpegArchiveSha256 = 'a9440bcc594a24ed24b1fffde8536e415eed65d4eb6997cc7c413505058696f3'

# GyanD/codexffmpeg tag 9.0.1 resolves to this commit.  The repository is the
# release-mirror metadata snapshot published by the Windows binary provider.
$gyanTag = '9.0.1'
$gyanCommit = '46465995c991fe65c5de853fa79bddec09cd6c37'
$gyanArchiveName = 'gyand-codexffmpeg-9.0.1-tag-source-46465995.zip'
$gyanArchiveUrl = "https://codeload.github.com/GyanD/codexffmpeg/zip/$gyanCommit"
$gyanArchiveSha256 = 'becba8f2fcde6aa1255cf83ad2b604e8defecf368bb61e00f34edebb6619fa22'

function Assert-Sha256 {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [string] $Expected,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "缺少${Description}：$Path"
    }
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
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash.ToLowerInvariant() -eq
        $Expected.ToLowerInvariant()
}

function Get-LockedSourceArchive {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Url,

        [Parameter(Mandatory = $true)]
        [string] $CachePath,

        [Parameter(Mandatory = $true)]
        [string] $ExpectedSha256,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    if ($Force -and (Test-Path -LiteralPath $CachePath -PathType Leaf)) {
        Remove-Item -LiteralPath $CachePath -Force
    }

    if (Test-Path -LiteralPath $CachePath -PathType Leaf) {
        if (Test-Sha256 -Path $CachePath -Expected $ExpectedSha256) {
            Write-Host "使用已校验的源码缓存：$CachePath"
            return
        }
        Remove-Item -LiteralPath $CachePath -Force
    }

    $partialPath = "$CachePath.download-$PID-$([Guid]::NewGuid().ToString('N'))"
    try {
        for ($attempt = 1; $attempt -le 3; $attempt += 1) {
            try {
                if (Test-Path -LiteralPath $partialPath -PathType Leaf) {
                    Remove-Item -LiteralPath $partialPath -Force
                }
                Write-Host "正在下载${Description}（第 $attempt/3 次）：$Url"
                Invoke-WebRequest `
                    -UseBasicParsing `
                    -Uri $Url `
                    -OutFile $partialPath `
                    -Headers @{ 'User-Agent' = 'VideoSaver source bootstrap/1.0' }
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
        Move-Item -LiteralPath $partialPath -Destination $CachePath -Force
    }
    finally {
        if (Test-Path -LiteralPath $partialPath -PathType Leaf) {
            Remove-Item -LiteralPath $partialPath -Force
        }
    }
}

$projectRoot = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
if ([string]::IsNullOrWhiteSpace($OutputDirectory)) {
    $OutputDirectory = Join-Path $projectRoot 'release\source-materials'
}

$noticesPath = Join-Path $projectRoot 'THIRD_PARTY_NOTICES.md'
$ffmpegBuildReadmePath = Join-Path $projectRoot 'vendor\ffmpeg\README.txt'
if (-not (Test-Path -LiteralPath $noticesPath -PathType Leaf)) {
    throw "缺少第三方许可说明：$noticesPath"
}
if (-not (Test-Path -LiteralPath $ffmpegBuildReadmePath -PathType Leaf)) {
    throw "缺少 Gyan FFmpeg 构建配置：$ffmpegBuildReadmePath"
}

if (-not ([Net.ServicePointManager]::SecurityProtocol -band [Net.SecurityProtocolType]::Tls12)) {
    [Net.ServicePointManager]::SecurityProtocol =
        [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
}

New-Item -ItemType Directory -Path $CacheDirectory -Force | Out-Null
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null

$ffmpegCachePath = Join-Path $CacheDirectory $ffmpegArchiveName
$gyanCachePath = Join-Path $CacheDirectory $gyanArchiveName
Get-LockedSourceArchive `
    -Url $ffmpegArchiveUrl `
    -CachePath $ffmpegCachePath `
    -ExpectedSha256 $ffmpegArchiveSha256 `
    -Description 'FFmpeg 对应源码'
Get-LockedSourceArchive `
    -Url $gyanArchiveUrl `
    -CachePath $gyanCachePath `
    -ExpectedSha256 $gyanArchiveSha256 `
    -Description 'Gyan 发布标签源码'

$ffmpegOutputPath = Join-Path $OutputDirectory $ffmpegArchiveName
$gyanOutputPath = Join-Path $OutputDirectory $gyanArchiveName
Copy-Item -LiteralPath $ffmpegCachePath -Destination $ffmpegOutputPath -Force
Copy-Item -LiteralPath $gyanCachePath -Destination $gyanOutputPath -Force
Copy-Item -LiteralPath $noticesPath -Destination (Join-Path $OutputDirectory 'THIRD_PARTY_NOTICES.md') -Force
Copy-Item `
    -LiteralPath $ffmpegBuildReadmePath `
    -Destination (Join-Path $OutputDirectory 'gyan-ffmpeg-9.0.1-build-configuration.txt') `
    -Force

Assert-Sha256 -Path $ffmpegOutputPath -Expected $ffmpegArchiveSha256 -Description 'Release 中的 FFmpeg 对应源码'
Assert-Sha256 -Path $gyanOutputPath -Expected $gyanArchiveSha256 -Description 'Release 中的 Gyan 标签源码'

$checksumText = @(
    "$ffmpegArchiveSha256  $ffmpegArchiveName",
    "$gyanArchiveSha256  $gyanArchiveName"
) -join "`r`n"
[IO.File]::WriteAllText(
    (Join-Path $OutputDirectory 'SOURCE_ARCHIVES.sha256'),
    "$checksumText`r`n",
    [Text.UTF8Encoding]::new($false)
)

$sourceInfo = @"
VideoSaver FFmpeg source materials
==================================

The bundled Gyan FFmpeg executable identifies its source as FFmpeg commit:
$ffmpegCommit

FFmpeg corresponding source archive:
  File: $ffmpegArchiveName
  URL:  $ffmpegArchiveUrl
  SHA256: $ffmpegArchiveSha256

GyanD/codexffmpeg release-mirror tag $gyanTag resolves to commit:
$gyanCommit

Gyan release tag source snapshot:
  File: $gyanArchiveName
  URL:  $gyanArchiveUrl
  SHA256: $gyanArchiveSha256

The exact configure output distributed with the binary is included as:
gyan-ffmpeg-9.0.1-build-configuration.txt

These traceability materials accompany the GPLv3 FFmpeg binary distribution.
The Gyan snapshot is release-mirror metadata, not a complete build-script tree.
Redistributors remain responsible for verifying that all corresponding-source
and build-information obligations for the exact static binary are satisfied.
See THIRD_PARTY_NOTICES.md and the license files inside the portable package.
"@
[IO.File]::WriteAllText(
    (Join-Path $OutputDirectory 'SOURCE_URLS.txt'),
    $sourceInfo.Trim() + "`r`n",
    [Text.UTF8Encoding]::new($false)
)

Write-Host "Release 源码材料准备完成：$OutputDirectory" -ForegroundColor Green
