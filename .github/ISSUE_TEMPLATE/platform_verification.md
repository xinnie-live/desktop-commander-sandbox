---
name: Platform verification / 平台验证反馈
about: Report test or trial results on a host OS and Docker runtime / 反馈宿主机系统与 Docker 环境的实测结果
title: "[Platform] "
labels: ""
assignees: ""
---

<!-- Use synthetic folders only. Never paste device codes, authorization links, tokens, emails, or real run logs. -->
<!-- 请仅使用合成测试目录，切勿贴入设备码、授权链接、令牌、邮箱或真实运行日志。 -->

## Environment / 环境

- Version (`package.json` or release tag) / 版本：
- OS and CPU architecture / 系统与架构：
- Docker Desktop / Engine / OrbStack：
- Docker Compose：
- Node.js：

## Checks run / 验证项

- [ ] Launcher (`start.command` / `start.cmd` / `start.sh`) / 启动器检查与打开控制台
- [ ] Image pull (`remote-device:pull`) or source build (`remote-device:build`) / 镜像拉取或源码构建
- [ ] Device start and stop (`remote-device:start` / `stop`) / 设备启动与停止
- [ ] Native folder picker / 原生文件夹选择器
- [ ] Read-only mount enforcement / 只读挂载写入拒绝
- [ ] Manual device pairing / 手动完成首次设备配对
- [ ] Cloud client synthetic read/write (ChatGPT / Claude / Gemini) / 云端客户端合成文件读写

## Result and notes / 结果与说明

Describe what passed, what failed, and what was not tested. / 说明通过项、失败现象与未测试项。
