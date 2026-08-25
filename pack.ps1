[CmdletBinding()]
param(
    [ValidatePattern('^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$')]
    [string] $Version = '1.0.0',

    [switch] $SkipBuild
)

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
        throw "缺少$Description：$Path"
    }
    if ((Get-Item -LiteralPath $Path).Length -le 0) {
        throw "$Description为空：$Path"
    }
}

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$nodePath = Join-Path $projectRoot 'vendor\node\node.exe'
$workerPath = Join-Path $projectRoot 'worker\downloader.js'
$testsPath = Join-Path $projectRoot 'tests\CoreSmokeTests.js'
$buildPath = Join-Path $projectRoot 'build.ps1'
$verifyDistPath = Join-Path $projectRoot 'scripts\verify-dist.ps1'
$distPath = Join-Path $projectRoot 'dist'
$releasePath = Join-Path $projectRoot 'release'
$packageName = "VideoSaver-v$Version-win-x64"
$archivePath = Join-Path $releasePath "$packageName.zip"
$checksumPath = "$archivePath.sha256"
$stagingPath = Join-Path $releasePath ('.pack-' + [Guid]::NewGuid().ToString('N'))
$packagePath = Join-Path $stagingPath $packageName

Assert-File -Path $nodePath -Description 'Node.js 便携运行时；可先运行 scripts\prepare-dependencies.ps1 获取'
Assert-File -Path $workerPath -Description '下载核心'
Assert-File -Path $testsPath -Description '核心测试'
Assert-File -Path $buildPath -Description '构建脚本'
Assert-File -Path $verifyDistPath -Description 'dist 校验脚本'

if (-not $SkipBuild) {
    Write-Host '正在运行 JavaScript 语法检查……'
    & $nodePath --check $workerPath
    if ($LASTEXITCODE -ne 0) {
        throw "Node.js 语法检查失败，退出码：$LASTEXITCODE"
    }

    Write-Host '正在运行下载核心冒烟测试……'
    & $nodePath $workerPath smoke
    if ($LASTEXITCODE -ne 0) {
        throw "下载核心冒烟测试失败，退出码：$LASTEXITCODE"
    }

    Write-Host '正在运行核心单元测试……'
    & $nodePath $testsPath
    if ($LASTEXITCODE -ne 0) {
        throw "核心单元测试失败，退出码：$LASTEXITCODE"
    }

    & $buildPath
    if ($LASTEXITCODE -ne 0) {
        throw "便携版构建失败，退出码：$LASTEXITCODE"
    }
}

& $verifyDistPath
if ($LASTEXITCODE -ne 0) {
    throw "便携版校验失败，退出码：$LASTEXITCODE"
}

$requiredDistFiles = @(
    (Join-Path $distPath '视频保存器.exe'),
    (Join-Path $distPath 'downloader.js'),
    (Join-Path $distPath 'tools\node.exe'),
    (Join-Path $distPath 'tools\ffmpeg.exe'),
    (Join-Path $distPath 'tools\ffprobe.exe'),
    (Join-Path $distPath 'README.md'),
    (Join-Path $distPath 'CONTRIBUTING.md'),
    (Join-Path $distPath 'SECURITY.md'),
    (Join-Path $distPath 'THIRD_PARTY_NOTICES.md'),
    (Join-Path $distPath 'LICENSE'),
    (Join-Path $distPath 'CHANGELOG.md'),
    (Join-Path $distPath 'assets\VideoSaver.png')
)
foreach ($file in $requiredDistFiles) {
    Assert-File -Path $file -Description '便携版构建产物'
}

$productVersion = (Get-Item -LiteralPath (Join-Path $distPath '视频保存器.exe')).VersionInfo.ProductVersion
if ([String]::IsNullOrWhiteSpace($productVersion) -or $productVersion.Trim() -ne $Version) {
    throw "Release 版本与 EXE 产品版本不一致。参数：$Version；EXE：$productVersion"
}

New-Item -ItemType Directory -Path $releasePath -Force | Out-Null
New-Item -ItemType Directory -Path $packagePath -Force | Out-Null

try {
    foreach ($item in Get-ChildItem -LiteralPath $distPath -Force) {
        Copy-Item -LiteralPath $item.FullName -Destination $packagePath -Recurse -Force
    }

    if (Test-Path -LiteralPath $archivePath -PathType Leaf) {
        Remove-Item -LiteralPath $archivePath -Force
    }
    if (Test-Path -LiteralPath $checksumPath -PathType Leaf) {
        Remove-Item -LiteralPath $checksumPath -Force
    }

    Write-Host '正在生成 GitHub Release 压缩包……'
    Compress-Archive -LiteralPath $packagePath -DestinationPath $archivePath -CompressionLevel Optimal
    Assert-File -Path $archivePath -Description 'Release 压缩包'

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive = [System.IO.Compression.ZipFile]::OpenRead($archivePath)
    try {
        $entryNames = @($archive.Entries | ForEach-Object { $_.FullName.Replace('\', '/') })
        $requiredEntries = @(
            "$packageName/视频保存器.exe",
            "$packageName/downloader.js",
            "$packageName/tools/node.exe",
            "$packageName/tools/ffmpeg.exe",
            "$packageName/tools/ffprobe.exe"
        )
        foreach ($entry in $requiredEntries) {
            if ($entryNames -notcontains $entry) {
                throw "Release 压缩包缺少文件：$entry"
            }
        }
    }
    finally {
        $archive.Dispose()
    }

    $hash = (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText(
        $checksumPath,
        "$hash  $([IO.Path]::GetFileName($archivePath))`r`n",
        [Text.UTF8Encoding]::new($false)
    )

    Write-Host ''
    Write-Host 'Release 打包成功：' -ForegroundColor Green
    Write-Host "  $archivePath"
    Write-Host "  $checksumPath"
    Write-Host "  SHA256: $hash"
}
finally {
    $resolvedRelease = [IO.Path]::GetFullPath($releasePath).TrimEnd('\')
    $resolvedStaging = [IO.Path]::GetFullPath($stagingPath).TrimEnd('\')
    $expectedPrefix = $resolvedRelease + '\.pack-'
    if ($resolvedStaging.StartsWith($expectedPrefix, [StringComparison]::OrdinalIgnoreCase) -and
        (Test-Path -LiteralPath $resolvedStaging)) {
        Remove-Item -LiteralPath $resolvedStaging -Recurse -Force
    }
}
