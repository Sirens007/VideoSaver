# 更新日志

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [1.0.0] - 2026-08-25

### 新增

- Windows WPF 图形界面：粘贴网址、选择输出目录、显示真实进度并支持取消。
- 支持当前页面结构的 FreeOK 播放页，以及直接的 HTTPS `m3u8` 点播地址。
- 自动选择 HLS 主清单中的最高画质。
- 并发下载 MPEG-TS 分片并使用 FFmpeg 无损封装为 H.264 + AAC MP4。
- 输出文件校验、faststart 检查和强标记临时目录安全清理。
- VideoSaver 应用图标、便携版构建脚本、依赖准备脚本及 GitHub CI/Release 流程。

### 安全边界

- 明确拒绝 DRM、加密 HLS、直播、外置音轨及首版尚未支持的 HLS 特性。
- 不绕过付费、登录、授权或其他访问控制。
