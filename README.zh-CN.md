# Desktop Commander Sandbox

**在加固的 Docker 沙箱中运行 Desktop Commander Remote MCP 设备，让网页版 ChatGPT / Claude / Gemini 在你指定的宿主机文件夹里处理本地文件、整理资料和运行脚本。**

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/xinnie-live/desktop-commander-sandbox/actions/workflows/ci.yml/badge.svg)](https://github.com/xinnie-live/desktop-commander-sandbox/actions/workflows/ci.yml)
![Node.js 22.12.0+](https://img.shields.io/badge/node-22.12.0%2B-339933)
![Docker](https://img.shields.io/badge/docker-compose%202.24.1%2B-2496ED)

[English](README.md) | [简体中文](README.zh-CN.md)

![新版控制台演示：准备镜像、文件夹权限、启动入口和验收结果摘要](docs/assets/demo.zh-CN.gif)

13 秒控制台界面与试用结果演示。高清静态图：[控制台](docs/assets/overview-zh.png) · [准备镜像](docs/assets/prepare-zh.png) · [文件夹权限](docs/assets/workspace-zh.png)。

[Desktop Commander Remote](https://mcp.desktopcommander.app/) 通过云端中继把 ChatGPT、Claude 和 Gemini 的 MCP（Model Context Protocol）工具调用转发到你电脑上的 Desktop Commander 设备。默认情况下，这个设备能访问的是**你的整台电脑**。Desktop Commander Sandbox 把 Remote Device 及其本地 MCP 工具放进锁紧的 Linux 容器（支持 Docker Desktop、OrbStack 或 Docker Engine），并提供一个本机控制台，由你选择向 AI 开放哪些宿主机文件夹，每个文件夹单独设为**只读**或**读写**。

> 独立社区项目，与 Desktop Commander 官方无隶属或背书关系。需要符合使用条件并已连接 Desktop Commander Remote 的 ChatGPT、Claude 或 Gemini 账号。

## 快速开始

环境要求：**Docker**（Compose **2.24.1+**）和 **Node.js 22.12.0+**。本机控制台不依赖任何 npm 包。

从 [Releases](https://github.com/xinnie-live/desktop-commander-sandbox/releases) 下载项目 ZIP 并解压。macOS 双击 `start.command`，Windows 双击 `start.cmd`，Linux 运行 `sh start.sh`。启动器检查环境后打开控制台。

习惯命令行或需要自行构建时，也可以获取源码后运行控制台。

```sh
git clone https://github.com/xinnie-live/desktop-commander-sandbox.git
cd desktop-commander-sandbox
npm run remote-device:dashboard
```

在控制台中：

1. **准备镜像**：点击“准备镜像”，选择一种方式。下载当前发行版的预制镜像，内含 Desktop Commander `0.3.3`。开发版或需要自行构建时，点击“从源码构建”。
2. **使用默认工作区**：首次运行会准备两个示例目录，读写的 `work/` 和只读的 `reference/`。需要操作自己的文件时，再新建工作区。
3. **启动设备**：首次启动时打开官方授权页面，核对设备码后由你本人批准。不要把设备码贴进聊天。
4. **连接 AI 客户端**：在 ChatGPT 中启用 [Desktop Commander 应用](https://chatgpt.com/plugins/plugin_asdk_app_6a057d268ebc81919918d37eec718425)，在 Claude 的连接器中填写 `https://mcp.desktopcommander.app/mcp`，或在 [Gemini 中添加自定义连接器](docs/USAGE.zh-CN.md#连接-gemini)。在官方设备页确认设备在线后，试试：*“读取 /mnt/remote-device/reference/input.txt，把行数写入 /workspace/report.json。”*

全新配置的 `default` 把 `sandbox-workspace/default/work/` 以读写挂载到 `/workspace`，把同级的 `reference/` 以只读挂载到 `/mnt/remote-device/reference`。结果会写到宿主机的 `work/report.json`。

更习惯终端？依次运行 `npm run remote-device:build` 和 `npm run remote-device:start`。`node scripts/console.mjs --help` 可查看全部命令。

Windows 新手请看[逐步安装说明](docs/USAGE.zh-CN.md#windows-第一次安装)：无需另外安装 Ubuntu 或进入 Linux 终端。也可以把本仓库地址交给有本机操作权限的 Codex 等 Agent，使用[安装任务说明](docs/USAGE.zh-CN.md#让本机-agent-协助安装)协助准备和验证。

## 为什么用它

| | 直接在宿主机运行 DC Remote | 使用 Desktop Commander Sandbox |
|---|---|---|
| 宿主机文件访问范围 | 当前用户能访问的一切 | 只有你挂载的文件夹（1 个主目录 + 最多 8 个额外目录） |
| 写权限 | 当前用户能写的所有地方 | 按文件夹设置：只读或读写 |
| SSH 密钥、浏览器配置、云凭证 | 可读 | 未挂载，不可见 |
| 安装的依赖和工具链 | 改动宿主机 | 安装到 `/home/tool` 时保存在工具家目录卷 |
| 运行记录 | 终端滚动输出 | 本机运行日志（最多 7 份 × 10 MB） |

适合这些场景：

- **生成文档和报告**：读取指定资料，生成 Markdown 文档、摘要或报告，并保存到输出目录。
- **整理文件与资料**：按内容分类、重命名文件，汇总资料目录，执行前确认整理规则。
- **处理数据**：读取 CSV、JSON 等数据，清洗、统计并导出结果。
- **理解和修改代码**：追踪代码入口、解释接口、修改文件，改完查看 `git diff`。
- **运行脚本和测试**：在容器里安装所需的 Linux 依赖并执行任务。

## 工作原理

```mermaid
flowchart LR
  Client[ChatGPT / Claude / Gemini] <--> Relay[Desktop Commander Remote]
  Relay <--> Device[Linux 容器中的 Remote Device]
  Device <--> Files[你选择的文件夹 只读/读写]
  Console[本机控制台 127.0.0.1] -->|固定 Compose 操作| Device
```

文件夹在容器里的固定位置：

| 容器路径 | 内容 | 停止后 |
|---|---|---|
| `/workspace` | 主文件夹 | 读写挂载中的修改保留在宿主机上 |
| `/mnt/remote-device/<名称>` | 额外文件夹 | 读写挂载中的修改保留在宿主机上 |
| `/home/tool` | AI 工具主目录：配置、依赖、运行副本 | 保留（命名卷） |
| `/tmp` | 256 MB 临时空间，禁止直接执行 | 清空 |

工作区是一组保存好的“文件夹 + 权限”配置。切换工作区不会丢失登录状态和 `/home/tool`。

## 安全与数据

容器按文件夹限制宿主机访问，工具进程使用独立权限，本机控制台只监听 `127.0.0.1`。只读文件仍可被 AI 读取，工具读取的内容会经过模型服务商和 Remote 中继。容器允许外网出站访问。具体边界见[安全模型](docs/SECURITY_MODEL.zh-CN.md)。

## 平台支持

预制镜像为托管在 GHCR 上的多架构 Linux 容器镜像（`linux/arm64` 与 `linux/amd64`），Docker 会自动拉取匹配版本。开发版请从源码构建。

| 宿主环境 | 状态 |
|---|---|
| macOS + OrbStack（arm64） | ✅ 已验证（手动配对、云端读写、只读保护、界面改权限、升级重连及原生选择器） |
| macOS + Docker Desktop | ⚠️ 预期可用，欢迎反馈实测结果 |
| Linux x86_64（Docker Engine） | 🧪 宿主测试与合成容器检查通过；桌面选择器与云端配对未实测。所选目录需允许当前主组访问。 |
| Windows + Docker Desktop（WSL 2） | 🧪 宿主 CLI 测试已在 CI 通过；容器运行未实测 |

<details>
<summary>详细测试记录（Linux 与 Gemini）</summary>

- **macOS + OrbStack（arm64，0.1.0）**：离线与合成 Docker 检查、手动配对、云端合成读写、只读保护、界面权限修改及镜像替换重连通过；原生文件夹选择器已单独验收。
- **Linux x86_64（2026-11-15）**：Debian 13 宿主在 Node 22/24 上测试各 75/75 通过；独立 Alpine 3.24.4/QEMU x86_64 虚拟机（Docker 29.9.3 / Compose 5.6.1，测试网络代理使用临时 BuildKit CA secret 并保持 TLS 校验）中合成容器检查通过。浏览器端 Docker 不可用提示已验证；原生文件夹选择器（`zenity`/`kdialog`）、完整 UI 到容器流程、真实云端配对、rootless Docker、SELinux 与 Linux arm64 尚未验证。
- **Gemini 自定义连接器**：一次 macOS + OrbStack 试用完成了合成文件写入、读取并在 Gemini 返回结果；另一次默认实例试验中，设备日志显示调用已完成，但 Gemini 提示连接失败且后续响应挂起。

</details>

在其他环境试过？无论成功还是失败，都欢迎[提交 issue](https://github.com/xinnie-live/desktop-commander-sandbox/issues) 反馈结果。

## 文档

- [使用指南](docs/USAGE.zh-CN.md)：控制台、CLI、工作区、日志和代理
- [AI 工作流指南](docs/AI_WORKFLOW.zh-CN.md)：运行副本、依赖安装、证书，以及可复用的 AI 任务说明
- [安全模型](docs/SECURITY_MODEL.zh-CN.md)：资产、信任边界和已知不足
- [参与贡献](CONTRIBUTING.zh-CN.md)：开发环境、测试和 PR
- [安全策略](SECURITY.md)：如何私下报告漏洞
- [更新日志](CHANGELOG.md)

## 常见问题

**代码会留在本机吗？** 文件存放在本地磁盘上，AI 读取或执行的内容会经由 Desktop Commander 中继发给模型服务商（OpenAI、Anthropic 或 Google）。沙箱限制的是 AI 能访问的目录范围，模型仍在云端运行。

**需要 `npm install` 吗？** 不需要。控制台只使用 Node.js 内置模块；Desktop Commander 在 `build` 时安装到镜像里。

**停止设备后，装好的依赖还在吗？** `/home/tool` 下的内容保存在 Docker 卷中，`/tmp` 会被清空。

**能同时跑多个相互隔离的设备吗？** 可以。用 `--project <名称>` 为每个设备分配独立的设备状态。

## 许可证

[MIT](LICENSE)。Desktop Commander 及其他依赖保留各自的许可证，详见[第三方声明与源码材料](THIRD-PARTY-NOTICES.md)。

如果这个项目对你有用，点个 ⭐ 能帮更多人发现它。
