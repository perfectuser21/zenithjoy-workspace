# 单人任务与审批演示

使用 Node 22 或更高版本执行 `node server.mjs` 并访问 http://127.0.0.1:8790/fde 。仅用模拟数据。未配置 FDE_QWEN_KEY 时只匹配关键词。配置后，任务文本和提交材料会发送到百炼 qwen-flash。运行 `node --test *.test.mjs` 验证状态和鉴权。显式运行 `node live-check.mjs` 使用测试密钥发起五次模型请求，不会下发待办。

企业内测由宿主调用 createWorkbench。注入 DING_APP_KEY、DING_APP_SECRET、DING_CORP_ID 和 DING_USER_ID 以限制单个测试身份。非单条验证环境需显式同时配置 DING_TASK_URL 与 DING_TODO_MODE=personal，确认下达后会向本人创建真实待办。验收通过才尝试关闭，失败或状态未知需人工核对。主管与员工由同一人演示。该模式不能直接用于多人生产审批。

可选的第五个参数为 pilotTable({binary,base,table,corp,user,name})。binary 为 DWS 可执行文件绝对路径，要求预先登录同一组织的本人账号。表格仅限一个 OWNER 且 PRIVATE。字段按 table.mjs 中的中文名建成文本列。仅适合最多 100 行的隔离试点。工作台按操作记录中的 FDE1 快照恢复，其他列用于展示。禁止在表格并行修改快照，手工改展示列不会改变验收状态。DWS 凭据失效时停止表格读写。未注入表格时为本地 JSON 预览。旧版任务与新工作台分开。

正式上线前需切换企业应用授权，验证多用户隔离、角色分离、容量、重放和人工复核。审批制度为演示样例，未接入原生审批、ERP 或客户知识库。

设置 DING_PILOT_CHECK_ID 时仅旧版专用测试按钮的固定请求可创建一条本人待办，其他新建任务仅保存。已有测试编号在磁盘中用于重复请求去重。内测配置下不向模拟负责人派发。预览会话在服务重启后失效。
