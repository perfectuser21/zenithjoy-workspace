# 工作流合同

`contracts/` 保存工作流的活动、依赖和执行约束。`workflow-skill-sources.json` 固定执行技能的来源和版本。修改工作流时，从仓库根目录还原技能并校验合同。

```bash
bash scripts/ensure-skills-source.sh "$PWD"
node scripts/product-map/cli.mjs validate
node scripts/product-map/cli.mjs generate
node scripts/product-map/cli.mjs check
```

生成命令仅写入 `generated/contracts.json`。提交前检查该文件的差异。CI 直接校验已提交的摘要，另行核对执行计划、步骤和技能版本。运行同一组合同回归可使用以下命令。

```bash
node --test scripts/product-map/__tests__/*.test.js .github/workflows/scripts/__tests__/product-map-drift.test.mjs
```

开发、独立验收和交付遵循 [P-Stack 原单流程](../AGENTS.md)。合同测试只验证工作流定义，实际业务结果仍须按原单取证。
