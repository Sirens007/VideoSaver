<p align="center">
  <img src="assets/VideoSaver.png" width="168" alt="VideoSaver 图标">
</p>

<h1 align="center">VideoSaver</h1>

<p align="center">面向 Windows 的简洁 HLS 视频保存工具</p>

VideoSaver 提供一个原生 Windows 图形界面：粘贴受支持的网址、选择保存目录，即可将符合条件的点播 HLS 媒体下载并无损封装为 MP4。示例网址只是输入格式示例，程序并未写死某一部影片或某一集。

> [!IMPORTANT]
> 只可下载你拥有版权、属于公有领域，或已获得权利人明确授权保存的内容。使用者有责任遵守网站条款和所在地法律。

## 支持范围

当前版本支持：

- 使用当前已适配页面结构的 FreeOK 播放页，例如 `https://www.freeokk.pro/play/53750-3-1.html`；
- 可直接访问的 HTTPS `.m3u8` 地址；
- 经典 MPEG-TS 点播 HLS，且音视频位于同一媒体流中；
- H.264 视频与 AAC 音频；
- 主清单包含多个画质时，自动选择分辨率和码率较高的流。

当前版本不支持：

- 任意视频网站的普通网页；每个网站都需要单独、明确的解析适配器；
- 直播流、加密 HLS、分离音视频、fMP4/CMAF、低延迟 HLS 或其他尚未实现的清单特性；
- Widevine、FairPlay 等 DRM；
- 绕过登录、付费墙、地区限制、验证码、访问控制或其他技术保护措施。

若网站修改页面结构，对应页面解析器也可能需要升级。本项目不是 FreeOK 或其他视频网站的官方软件，也不受其认可、赞助或维护。

## 下载与安装

推荐从本仓库右侧的 **Releases** 区域下载最新的 Windows 便携版压缩包。请完整解压后，再运行 `视频保存器.exe`。

不要把 GitHub 自动生成的 **Source code (zip/tar.gz)** 当作成品软件；源码包不会包含 Node.js、FFmpeg 等体积较大的运行依赖。

便携版目录中的文件需要一起保留：

```text
dist/
├─ 视频保存器.exe
├─ downloader.js
├─ assets/VideoSaver.png
├─ CHANGELOG.md
├─ CONTRIBUTING.md
├─ LICENSE
├─ README.md
├─ SECURITY.md
├─ THIRD_PARTY_NOTICES.md
├─ 使用说明.txt
├─ tools/
│  ├─ node.exe
│  ├─ ffmpeg.exe
│  └─ ffprobe.exe
└─ licenses/
   ├─ node/LICENSE.txt
   └─ ffmpeg/
      ├─ LICENSE.txt
      └─ README.txt
```

## 使用方法

1. 双击打开 `视频保存器.exe`。
2. 粘贴受支持的播放页网址或 HTTPS `.m3u8` 地址。
3. 选择 MP4 文件的保存目录。
4. 点击“开始下载 MP4”，等待状态变为完成。

程序会自动处理 Windows 文件名中的非法字符。下载过程可取消；完成后会验证媒体，并尽量清理本次任务产生的临时文件。

## 从源码构建

### 环境要求

- Windows 10/11 x64；
- Windows PowerShell 5.1 或更新版本；
- .NET Framework 4.8 或 4.8.1；
- 用于首次获取依赖的网络连接。

### 准备第三方依赖

Git 仓库不会提交 Node.js、FFmpeg 或 FFprobe 二进制文件。首次构建前，在项目根目录运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\prepare-dependencies.ps1
```

该脚本应把构建所需文件准备到以下位置，并同时保留与二进制匹配的许可文本：

```text
vendor/
├─ node/
│  ├─ node.exe
│  └─ LICENSE.txt
└─ ffmpeg/
   ├─ ffmpeg.exe
   ├─ ffprobe.exe
   ├─ LICENSE.txt
   └─ README.txt
```

请审阅脚本显示的来源、版本和校验结果。若依赖准备失败，不要从不明来源手工替换同名程序。

### 构建便携版

```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

构建脚本使用 .NET Framework 4.8 的 C# 编译器生成 WPF 图形界面，并将运行所需文件整理到 `dist/`。`dist/` 是本地产物，不应提交到 Git；发布时应将完整目录打包并上传到 GitHub Release。

需要制作可发布压缩包时运行：

```powershell
powershell -ExecutionPolicy Bypass -File .\pack.ps1 -Version 1.0.0
```

打包脚本会先检查、测试并构建项目，再在 `release/` 中生成带版本号的 Windows x64 ZIP 和对应的 SHA-256 校验文件。随后运行以下命令，准备 FFmpeg 的来源与构建追溯材料：

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\prepare-release-sources.ps1
```

公开发布前必须审阅 `THIRD_PARTY_NOTICES.md`，确认这些材料覆盖具体 FFmpeg 静态构建所要求的全部对应源码和构建信息。GitHub Release 工作流默认只执行构建与检查，不上传可下载的二进制；勾选 FFmpeg 审查确认后才会上传 Actions artifact，同时再勾选公开发布后才会创建 GitHub Release。公开 Release 应同时包含便携版 ZIP、其 SHA-256 文件以及 `release/source-materials/` 的全部文件。不要上传未打包的临时目录，也不要删除这些第三方再分发材料。

## 测试

不联网的核心冒烟测试：

```powershell
.\vendor\node\node.exe .\worker\downloader.js smoke
.\vendor\node\node.exe .\tests\CoreSmokeTests.js
```

语法检查：

```powershell
.\vendor\node\node.exe --check .\worker\downloader.js
```

上述测试不会下载视频。涉及真实站点或真实媒体的集成测试只能对明确授权的测试资源执行，且不应把下载产物提交到仓库。

## 项目结构

```text
.
├─ assets/VideoSaver.png          # 透明品牌图标
├─ assets/VideoSaver.ico          # 多尺寸 Windows 图标
├─ assets/app.manifest            # DPI、兼容性与权限清单
├─ scripts/prepare-dependencies.ps1
├─ scripts/prepare-release-sources.ps1
├─ scripts/verify-dist.ps1
├─ src/VideoSaver.cs              # WPF 图形界面
├─ worker/downloader.js           # 页面解析、HLS 下载与 FFmpeg 调用
├─ tests/CoreSmokeTests.js        # 无网络核心冒烟测试
├─ build.ps1                      # Windows 便携版构建脚本
├─ pack.ps1                       # 测试、构建并生成 Release 压缩包
├─ THIRD_PARTY_NOTICES.md         # 第三方软件与再分发说明
└─ LICENSE                        # 本项目源代码许可条款
```

下载核心将页面解析与 HLS 处理分开，后续可为其他已获授权的视频来源增加独立适配器，而无需重写界面和下载流程。

## 贡献、安全与许可

- 提交问题或代码前，请阅读 [CONTRIBUTING.md](CONTRIBUTING.md)。
- 安全问题请按 [SECURITY.md](SECURITY.md) 私下报告，不要在公开 Issue 中披露可利用细节。
- 第三方组件及其再分发要求见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
- 本仓库采用“源代码可见、保留所有权利”的许可策略，并非 MIT、Apache-2.0、GPL 等开放源代码许可证。`LICENSE` 授予个人、非商业、合法运行未经修改正式二进制版本的有限许可，也允许仅为评估、安全审查、测试或准备贡献而在本地克隆、构建和私人修改源码；公开、分发及其他用途仍需另行取得授权。
