# SourcePet 合并 P0：源码基线与许可记录

核对日期：2026-12-15。

## 固定的三方源码版本

| 项目 | 工作区 | 固定版本 | 时间 | 说明 |
| --- | --- | --- | --- | --- |
| SourcePet（s0） | 父目录仓库 | `87dafdea2c611fd4f609fea14b05334372db2291` (`87dafde`)，版本 `0.5.7` | 2026-11-25 | 迁移来源与回归基线；保持可运行。 |
| Happier fork | `happier/`，分支 `codex/s0-integration` | `6db54ade4dddae5d064a3239f95e30b75ecc73a7` (`6db54ade4`)，`@happier-dev/app 0.2.28`、`@happier-dev/cli 0.2.27` | 2026-12-15 | 实际整合落点。`origin` 为个人 fork，`upstream` 为 Happier 上游。 |
| Konvoy | 仅作设计参考 | 上游 `main`（`src/core/prelude.ts`、`src/core/facts.ts`，见 `plan.md` 参考链接） | 未在本轮检出 | 当前未复制或引入 Konvoy 代码；若后续引入需固定具体 commit 并复核许可。 |

固定依据：

- 根仓库 `git rev-parse HEAD`、`git show -s --format='%cd'` 与 `package.json`。
- `happier/` 内 `git rev-parse HEAD`、`git status --short --branch`、`apps/ui/package.json`、`apps/cli/package.json`。
- 两个仓库保持独立历史，不直接合并 Git 历史；整合改动只进入 `happier/` 的 `codex/s0-integration` 分支。

## 许可与署名

### Happier

- 仓库根 `LICENCE` 为 MIT License，版权行 `Copyright (c) 2026 Happy Coder Contributors`。
- `apps/cli/package.json` 与 `apps/ui/LICENSE` 声明 MIT；根包未声明其它许可。
- 继续保留 `LICENCE` 与上游版权声明；从 Happier 上游复用的代码和依赖不改写其署名。

### SourcePet（s0）

- 根仓库当前已跟踪文件中没有 `LICENSE`/`LICENCE`，根 `package.json` 为 `"private": true` 且没有 `license` 字段。
- 本轮只移植本仓库内原创的桌宠领域逻辑、桥接适配器、界面与测试；未引入来自其它项目的第三方源码（`adapters/` 下的插件与 Hook 生成器为本项目实现，运行时依赖通过各自依赖包引入）。
- 合入 Happier fork 后，新增/组合代码按 Happier 的 MIT 许可保留 `LICENCE` 原文。SourcePet 父仓库自身是否单独声明许可，需要由仓库所有者决定；本轮不擅自给父仓库新增或变更许可文件。
- 不向仓库提交用户素材、宠物原图、凭据、账号信息或聊天正文。

## 工作区约束

- 父目录 `desktop/`、`native/`、`adapters/`、`packages/`、`tests/` 保留为迁移来源和回归基线。
- `happier/` 的运行时不得依赖父目录源码或构建产物；迁移代码、测试和素材读取逻辑必须落在 Happier 包内。
- 遵循根 `agent.md`：不提交凭据/账号资料；未经本次明确授权不推送分支/标签、不创建或发布 Release；自动化测试窗口保持隐藏。
- 本轮授权范围包含本地按模块提交；未包含 Git push 或 GitHub Release。
