# 为 VideoSaver 做贡献

感谢你帮助改进 VideoSaver。为了避免重复工作，也为了保证下载功能仅用于合法、明确授权的场景，请先阅读以下约定。

## 开始之前

- 一般使用问题请先查阅 `README.md`；
- 缺陷和功能建议可使用仓库提供的 Issue 模板；
- 大型重构、新网站适配器或会改变支持边界的功能，请先创建 Issue 讨论；
- 安全漏洞不要提交公开 Issue，请按 `SECURITY.md` 私下报告；
- 不接受用于绕过 DRM、登录、付费墙、地区限制、验证码或其他访问控制的实现。

## 本地开发

1. 在 Windows 10/11 x64 上克隆仓库。
2. 运行 `scripts/prepare-dependencies.ps1` 准备 Node.js 与 FFmpeg/FFprobe。
3. 运行核心冒烟测试：

   ```powershell
   .\vendor\node\node.exe .\worker\downloader.js smoke
   .\vendor\node\node.exe .\tests\CoreSmokeTests.js
   ```

4. 构建便携版：

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\build.ps1
   ```

第三方运行时、`dist/`、Release 压缩包、测试下载的视频和任何真实会话信息都不得提交。

## 提交规范

- 每个 Pull Request 只处理一个清晰问题；
- 说明动机、行为变化、验证方式和可能的兼容性影响；
- 用户可见的改动应同步更新 README 或使用说明；
- 新适配器必须有明确、可审查的输入范围，不得退化为对任意页面执行代码或不受限抓取；
- 测试夹具不得包含受版权保护的视频、访问令牌、Cookie、账号信息或会过期的签名网址；
- 保持错误信息可操作，取消操作和失败路径必须清理本任务创建的临时文件。

建议提交信息使用简短的祈使句，例如：

```text
Fix cleanup after a cancelled download
Add parser tests for nested player data
```

## Pull Request 检查清单

- [ ] 核心冒烟测试通过；
- [ ] `worker/downloader.js` 通过 Node.js 语法检查；
- [ ] Windows 便携版构建成功；
- [ ] 未提交二进制依赖、构建产物、视频、凭据或私人数据；
- [ ] 已说明测试资源的授权情况；
- [ ] 已更新必要文档和第三方许可说明。

## 贡献权利

本项目是“源代码可见、保留所有权利”的项目，不因接受贡献而自动改用开放源代码许可证。提交贡献即表示你有权提交相关内容，并同意项目版权持有人在本项目中保存、修改和分发该贡献；你的贡献不会因此获得对其他项目代码的额外许可。如果你无法接受这一安排，请先在 Issue 中讨论，不要提交代码。
