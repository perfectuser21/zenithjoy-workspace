# ZenithJoy Workspace

ZenithJoy 公司的核心工作空间，包含所有业务系统、产品开发和运营工具。

## 🏢 公司介绍

ZenithJoy 是一家专注于创新技术和产品开发的公司，致力于通过 AI 和自动化技术提升业务效率和用户体验。

## 📁 仓库结构

```
zenithjoy/
├── workspace/           # 主工作空间（前端界面）
├── workflows/          # 自动化工作流
├── creator/            # 内容创作工具
├── geoai/             # 地理 AI 分析系统
├── JNSY-Label/        # 标签管理系统
└── .claude/           # Claude Code 配置
```

## 🚀 快速开始

### 环境要求

- Node.js >= 18.x
- PostgreSQL >= 14
- Docker & Docker Compose
- Git

### 本地开发

```bash
# 克隆仓库
git clone https://github.com/ZenithJoycloud/zenithjoy-workspace.git
cd zenithjoy-workspace

# 安装依赖
npm install

# 启动开发环境
npm run dev
```

## 🔧 开发规范

### 分支管理

- `main` - 唯一合并目标
- `cp-*` - 与原 Brain 任务绑定的隔离开发分支

### 提交规范

遵循 [Conventional Commits](https://www.conventionalcommits.org/) 规范：

- `feat:` 新功能
- `fix:` Bug 修复
- `docs:` 文档更新
- `style:` 代码格式调整
- `refactor:` 代码重构
- `test:` 测试相关
- `chore:` 构建或辅助工具的变动

### 开发流程

1. 原 Brain 任务保存 Intent 和验收条款。
2. 在与原任务绑定的隔离 `cp-*` 分支开发，并提交面向 `main` 的 Pull Request。
3. Pull Request 运行真实 CI。
4. 已登记候选在 L3 通过后进行独立签名验收。
5. 从原 Brain 任务查询同一候选的独立签名回执。
6. 签名验收结果与当前 PR 基线核对一致后，合并到 `main`。
7. 读回原 Brain 任务，并清理远端分支收尾。

## 📚 文档

- [系统定义](./DEFINITION.md) - 详细的系统架构和定义
- [Claude 开发指南](./.claude/CLAUDE.md) - Claude Code 开发规范

## 🤝 贡献指南

Workspace 开发统一使用上方 P-Stack 开发流程，不另设 `feature/*` 入口。

## 📄 许可证

© 2026 ZenithJoy. All rights reserved.

## 📮 联系方式

- GitHub: [@ZenithJoycloud](https://github.com/ZenithJoycloud)
- 项目维护者: Perfect21

---

*本仓库使用 Claude Code 辅助开发*

## 视频工具访问与私人画布

Wan 视频生成、视频超分、Aidge 和创作画布使用员工权限，不要求超级管理员。
员工授权、模型服务配置和个人画布开通是三个独立条件；缺少配置不能算作账号无权限。
画布按真实登录身份分配独立实例、数据卷与服务凭据，不共享工作队列。
配置发布、验收和回退方式见[视频工具发布手册](scripts/deploy/VIDEO_TOOLS_RELEASE.md)。
