# 第三方软件说明

VideoSaver 的便携版会随附 Node.js、FFmpeg 和 FFprobe。它们是独立的第三方软件，不因被本项目调用或一同分发而改变其原有版权与许可。

本文件不替代第三方发行物中的完整许可证文本。重新分发便携版前，必须同时保留与实际二进制相匹配的许可证、版权声明、构建信息和第三方通知。依赖准备脚本位于 `scripts/prepare-dependencies.ps1`；更新脚本中的版本或下载来源时，也必须重新核对并更新本文件。

## Node.js

- 项目主页：<https://nodejs.org/>
- 上游源代码：<https://github.com/nodejs/node>
- 许可概况：Node.js 本体使用 MIT License；官方发行物还包含采用各自许可证的第三方组件。

当前便携版使用 Node.js `v24.6.0` Windows x64 运行时。完整且实际适用的条款以该发行物随附的 `LICENSE` 文件为准。构建时应保留 `vendor/node/LICENSE.txt`，并将其复制到成品的 `licenses/node/LICENSE.txt`。

更换 Node.js 版本或发行物时，必须同时更换与该二进制匹配的许可文件，并更新这里记录的版本。

## FFmpeg 与 FFprobe

- 项目主页：<https://ffmpeg.org/>
- 上游源代码与下载入口：<https://ffmpeg.org/download.html>
- 当前 Windows 构建来源：<https://www.gyan.dev/ffmpeg/builds/>
- 许可概况：FFmpeg 的适用许可取决于具体构建配置；默认可适用 LGPL 2.1 或更高版本，启用 GPL 组件的构建则适用相应 GPL 条款。

当前便携版使用 Gyan.dev 提供的 FFmpeg `9.0.1 essentials_build` Windows x64 构建。该构建说明记录了 `--enable-gpl --enable-version3`，因此再分发时必须遵守该发行物附带的 GNU GPL v3 条款及对应的源代码提供要求。

构建时应保留以下与实际二进制匹配的文件，并一同放入便携包：

```text
vendor/ffmpeg/LICENSE.txt  ->  dist/licenses/ffmpeg/LICENSE.txt
vendor/ffmpeg/README.txt   ->  dist/licenses/ffmpeg/README.txt
```

更换 FFmpeg/FFprobe 版本、构建提供方或编译配置时，必须重新判断适用许可、源代码提供方式及通知义务，不能只替换 `.exe` 文件。

### Release 源码与构建材料

`scripts/prepare-release-sources.ps1` 会为 Release 准备以下内容：随附二进制所标识的精确 FFmpeg 上游提交源码、Gyan 发布标签的元数据快照、二进制随附的完整配置输出、来源链接和 SHA-256 校验文件。Gyan 标签快照属于发行镜像元数据，并不等同于该二进制的完整构建脚本。

这些材料用于使来源和构建配置可核验，但不能替代发布者自己的许可证审查。若静态构建中包含受额外源码提供义务约束的外部库，公开再分发者仍须确认 Release 中的材料覆盖该具体二进制所需的全部对应源码和构建信息，并按适用许可证持续提供。

## VideoSaver 品牌资产

`assets/VideoSaver.png` 是本项目品牌资产，适用仓库根目录 `LICENSE` 中的保留权利条款；它不因被第三方软件许可文件提及而获得开放源代码许可。

## 无隶属关系声明

Node.js、FFmpeg、FreeOK 以及其他服务或项目的名称仅用于说明依赖或兼容关系。本项目与这些第三方之间不存在未经其明确声明的赞助、认可或官方隶属关系。
