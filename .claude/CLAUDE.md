# ZenithJoy 开发指南

## 编程入口

收到编程请求时，按 [AGENTS.md](../AGENTS.md) 的「P-Stack 编程入口」加载团队 `/dev` 和固定剧本。产品规则用于确定验收条件，PR 按同一文件的「P-Stack 候选交付」核验。

## 产品分类 SSOT

**产品 App / Line / Golden Path 的分类事实存放在 `product-map/product-map.yaml`，不在本文件中。**

查阅当前分类：
```
product-map/generated/product-map.md
```

校验分类是否漂移：
```bash
npm run product-map:check
```

如需更新分类，修改 `product-map/product-map.yaml` 后运行 `npm run product-map:generate`。

---

## 第零纪律：Walking Skeleton 优先（CRITICAL）

**产品的颗粒度是"用户路径（Journey）"，不是 feature 列表**。所有开发对照 Path 作战图推进。

- Path 作战图见 Notion（链接在 `product-map/generated/product-map.md`）
- 所有 Path 的步骤定义和状态以生成投影为准

### 产品验收

- 产品 PR 用 `GP-Anchor` 声明产品地图中的路径和步骤（`<line_id>/<gp_id>#stepN`），仅保持全绿时用 `<line_id>/<gp_id> keep-green`。
- 对应的 `golden-path-N-smoke.sh` 必须至少多过一关或保持全绿。验收证据应反映实际测试的角色、设备、操作系统、界面和 smoke 通过的步骤。
- 新功能默认 thin。升级到 medium 或 thick 时，按所选剧本验证目标并保留验收证据。
- 真机 bug 修复 PR 必须回流 smoke。

---

## RPA / 真机问题（死规则）

动任何东西之前——**包括只改设备设置**——先拿到现场：**前台包名 + agent 诊断行 + 截图**。
缺一件 = 你在猜；猜着改设备或改代码，一律停下先去抓。

> 0821 私信排查实证：据"同源"猜着禁了两个荣耀 ROM 组件、白改三轮，读到 logcat 才发现
> `searchBtnFound=true`、真凶是点完之后前台被抢走——先前的判断被现场直接推翻。
> 完整依据与机械闸见 invariant `93ed0761`（CI: `lint-rpa-failure-scene`）。

---

## 开发原则

### 代码质量
- 所有代码必须通过 ESLint 和 TypeScript 检查
- 保持代码简洁、可读、可维护
- 遵循 DRY（Don't Repeat Yourself）原则

### 安全第一
- 永远不要在代码中硬编码敏感信息
- 使用环境变量管理配置
- 所有 API 端点必须有适当的认证和授权

### 性能优化
- 避免不必要的重新渲染
- 优化数据库查询
- 实施适当的缓存策略

---

## API 规范

### RESTful 设计
```
GET    /api/resources
POST   /api/resources
PUT    /api/resources/:id
DELETE /api/resources/:id
```

### 响应格式
```json
{
  "success": true,
  "data": {},
  "message": "操作成功"
}
```

---

## 测试要求

- 目标覆盖率: 80%
- 关键业务逻辑: 100%
- 新功能先写 E2E smoke 测试，确认缺少目标行为时测试报红，再写实现让测试通过。

---

最后更新: 2026-12-16
版本: 2.0.0（thin bootstrap — 分类事实已迁移至 product-map/product-map.yaml）
