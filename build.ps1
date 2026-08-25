[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Assert-RequiredFile {
    param(
        [Parameter(Mandatory = $true)]
        [string] $Path,

        [Parameter(Mandatory = $true)]
        [string] $Description
    )

    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) {
        throw "缺少$Description：$Path"
    }

    $item = Get-Item -LiteralPath $Path
    if ($item.Length -le 0) {
        throw "$Description为空：$Path"
    }
}

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$sourcePath = Join-Path $projectRoot 'src\VideoSaver.cs'
$workerPath = Join-Path $projectRoot 'worker\downloader.js'
$logoPngPath = Join-Path $projectRoot 'assets\VideoSaver.png'
$logoIconPath = Join-Path $projectRoot 'assets\VideoSaver.ico'
$manifestPath = Join-Path $projectRoot 'assets\app.manifest'
$nodePath = Join-Path $projectRoot 'vendor\node\node.exe'
$nodeLicensePath = Join-Path $projectRoot 'vendor\node\LICENSE.txt'
$ffmpegPath = Join-Path $projectRoot 'vendor\ffmpeg\ffmpeg.exe'
$ffprobePath = Join-Path $projectRoot 'vendor\ffmpeg\ffprobe.exe'
$ffmpegLicensePath = Join-Path $projectRoot 'vendor\ffmpeg\LICENSE.txt'
$ffmpegReadmePath = Join-Path $projectRoot 'vendor\ffmpeg\README.txt'
$readmePath = Join-Path $projectRoot 'README.md'
$quickStartPath = Join-Path $projectRoot '使用说明.txt'
$contributingPath = Join-Path $projectRoot 'CONTRIBUTING.md'
$securityPath = Join-Path $projectRoot 'SECURITY.md'
$noticesPath = Join-Path $projectRoot 'THIRD_PARTY_NOTICES.md'
$licensePath = Join-Path $projectRoot 'LICENSE'
$changelogPath = Join-Path $projectRoot 'CHANGELOG.md'
$distPath = Join-Path $projectRoot 'dist'
$toolsPath = Join-Path $distPath 'tools'
$licensesPath = Join-Path $distPath 'licenses'
$distAssetsPath = Join-Path $distPath 'assets'
$outputPath = Join-Path $distPath '视频保存器.exe'

Assert-RequiredFile -Path $sourcePath -Description 'C# 图形界面源码'
Assert-RequiredFile -Path $workerPath -Description 'Node 下载核心'
Assert-RequiredFile -Path $logoPngPath -Description '应用 Logo PNG'
Assert-RequiredFile -Path $logoIconPath -Description 'Windows 应用图标'
Assert-RequiredFile -Path $manifestPath -Description 'Windows 应用清单'
Assert-RequiredFile -Path $nodePath -Description 'Node.js 便携运行时'
Assert-RequiredFile -Path $nodeLicensePath -Description 'Node.js 许可文件'
Assert-RequiredFile -Path $ffmpegPath -Description 'FFmpeg 程序'
Assert-RequiredFile -Path $ffprobePath -Description 'FFprobe 程序'
Assert-RequiredFile -Path $ffmpegLicensePath -Description 'FFmpeg 许可文件'
Assert-RequiredFile -Path $ffmpegReadmePath -Description 'FFmpeg 构建说明'
Assert-RequiredFile -Path $readmePath -Description '使用说明'
Assert-RequiredFile -Path $quickStartPath -Description '快速使用说明'
Assert-RequiredFile -Path $contributingPath -Description '贡献说明'
Assert-RequiredFile -Path $securityPath -Description '安全策略'
Assert-RequiredFile -Path $noticesPath -Description '第三方许可说明'
Assert-RequiredFile -Path $licensePath -Description '项目许可文件'
Assert-RequiredFile -Path $changelogPath -Description '更新日志'

$frameworkRelease = $null
try {
    $frameworkRelease = Get-ItemPropertyValue `
        -LiteralPath 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' `
        -Name 'Release'
}
catch {
    throw '没有检测到 .NET Framework 4.8。请安装后再运行构建脚本。'
}

# 528040 是 .NET Framework 4.8 的最低 Release 值；4.8.1 的值更高，也兼容本项目。
if ([int] $frameworkRelease -lt 528040) {
    throw "检测到的 .NET Framework 版本低于 4.8（Release=$frameworkRelease）。"
}

$compilerCandidates = @(
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'),
    (Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe')
)
$compilerPath = $compilerCandidates |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } |
    Select-Object -First 1

if (-not $compilerPath) {
    throw '没有找到 .NET Framework 4.8 的 csc.exe。'
}

$resolvedProjectRoot = [IO.Path]::GetFullPath($projectRoot).TrimEnd('\')
$resolvedDistPath = [IO.Path]::GetFullPath($distPath).TrimEnd('\')
$expectedDistPath = ($resolvedProjectRoot + '\dist')
if ($resolvedDistPath -ne $expectedDistPath -or (Split-Path -Leaf $resolvedDistPath) -ne 'dist') {
    throw "拒绝清理非预期的构建目录：$resolvedDistPath"
}
if (Test-Path -LiteralPath $resolvedDistPath) {
    Remove-Item -LiteralPath $resolvedDistPath -Recurse -Force
}

New-Item -ItemType Directory -Path $distPath -Force | Out-Null
New-Item -ItemType Directory -Path $toolsPath -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $licensesPath 'node') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $licensesPath 'ffmpeg') -Force | Out-Null
New-Item -ItemType Directory -Path $distAssetsPath -Force | Out-Null

$frameworkDirectory = Split-Path -Parent $compilerPath
$wpfDirectory = Join-Path $frameworkDirectory 'WPF'
$wpfReferences = @(
    (Join-Path $wpfDirectory 'PresentationCore.dll'),
    (Join-Path $wpfDirectory 'PresentationFramework.dll'),
    (Join-Path $wpfDirectory 'WindowsBase.dll'),
    (Join-Path $frameworkDirectory 'System.Xaml.dll')
)

foreach ($reference in $wpfReferences) {
    Assert-RequiredFile -Path $reference -Description 'WPF 编译程序集'
}

$compilerArguments = @(
    '/nologo',
    '/target:winexe',
    '/optimize+',
    '/debug-',
    '/platform:x64',
    '/utf8output',
    "/out:$outputPath",
    "/win32icon:$logoIconPath",
    "/win32manifest:$manifestPath",
    "/resource:$logoPngPath,VideoSaver.Assets.VideoSaver.png",
    '/reference:System.dll',
    '/reference:System.Core.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Net.Http.dll',
    '/reference:System.Web.Extensions.dll'
)

foreach ($reference in $wpfReferences) {
    $compilerArguments += "/reference:$reference"
}
$compilerArguments += $sourcePath

Write-Host '正在编译图形界面……'
& $compilerPath @compilerArguments
if ($LASTEXITCODE -ne 0) {
    throw "C# 编译失败，csc.exe 退出码为 $LASTEXITCODE。"
}
Assert-RequiredFile -Path $outputPath -Description '编译后的图形界面程序'

Write-Host '正在整理便携版文件……'
Copy-Item -LiteralPath $workerPath -Destination (Join-Path $distPath 'downloader.js') -Force
Copy-Item -LiteralPath $nodePath -Destination (Join-Path $toolsPath 'node.exe') -Force
Copy-Item -LiteralPath $ffmpegPath -Destination (Join-Path $toolsPath 'ffmpeg.exe') -Force
Copy-Item -LiteralPath $ffprobePath -Destination (Join-Path $toolsPath 'ffprobe.exe') -Force
Copy-Item -LiteralPath $readmePath -Destination (Join-Path $distPath 'README.md') -Force
Copy-Item -LiteralPath $quickStartPath -Destination (Join-Path $distPath '使用说明.txt') -Force
Copy-Item -LiteralPath $contributingPath -Destination (Join-Path $distPath 'CONTRIBUTING.md') -Force
Copy-Item -LiteralPath $securityPath -Destination (Join-Path $distPath 'SECURITY.md') -Force
Copy-Item -LiteralPath $noticesPath -Destination (Join-Path $distPath 'THIRD_PARTY_NOTICES.md') -Force
Copy-Item -LiteralPath $licensePath -Destination (Join-Path $distPath 'LICENSE') -Force
Copy-Item -LiteralPath $changelogPath -Destination (Join-Path $distPath 'CHANGELOG.md') -Force
Copy-Item -LiteralPath $logoPngPath -Destination (Join-Path $distAssetsPath 'VideoSaver.png') -Force
Copy-Item -LiteralPath $nodeLicensePath -Destination (Join-Path $licensesPath 'node\LICENSE.txt') -Force
Copy-Item -LiteralPath $ffmpegLicensePath -Destination (Join-Path $licensesPath 'ffmpeg\LICENSE.txt') -Force
Copy-Item -LiteralPath $ffmpegReadmePath -Destination (Join-Path $licensesPath 'ffmpeg\README.txt') -Force

$expectedArtifacts = @(
    $outputPath,
    (Join-Path $distPath 'downloader.js'),
    (Join-Path $toolsPath 'node.exe'),
    (Join-Path $toolsPath 'ffmpeg.exe'),
    (Join-Path $toolsPath 'ffprobe.exe'),
    (Join-Path $distPath 'README.md'),
    (Join-Path $distPath '使用说明.txt'),
    (Join-Path $distPath 'CONTRIBUTING.md'),
    (Join-Path $distPath 'SECURITY.md'),
    (Join-Path $distPath 'THIRD_PARTY_NOTICES.md'),
    (Join-Path $distPath 'LICENSE'),
    (Join-Path $distPath 'CHANGELOG.md'),
    (Join-Path $distAssetsPath 'VideoSaver.png'),
    (Join-Path $licensesPath 'node\LICENSE.txt'),
    (Join-Path $licensesPath 'ffmpeg\LICENSE.txt'),
    (Join-Path $licensesPath 'ffmpeg\README.txt')
)

foreach ($artifact in $expectedArtifacts) {
    Assert-RequiredFile -Path $artifact -Description '构建产物'
}

Write-Host ''
Write-Host '构建成功：' -ForegroundColor Green
Write-Host "  $outputPath"
Write-Host '请保留 dist 目录内的所有文件及 tools 子目录；它们共同组成便携版。'
