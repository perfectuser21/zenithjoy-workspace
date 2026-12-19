# 千川网页采集

在已经登录的专用浏览器宿主上使用 Node 22.13+。运行目录下应有浏览器自己的 browser/DevToolsActivePort。复用已打开的计划地址，在临时后台页核对近七天（含今天）的素材。不会复用其他页面的列表或关闭用户页面。

```sh
node --test services/web-observer/*.test.mjs
# 在专用浏览器工作目录执行
umask 077
node /path/to/services/web-observer/index.mjs < scope.json > rows.tmp && mv rows.tmp rows.json
```

输入 JSON 的 account、plan、product 都是字符串 ID。可选的 focusId 指定优先核对的素材。输出为完整的二维单元格数组，包含业务数据，仅交给原采集方。失败时不发布部分结果。

- session.mjs 用浏览器目录上的 SQLite 排他事务协调同一工具的执行者，进程退出时释放。该锁不限制人工操作和其他浏览器工具。
- capture.mjs 只允许素材页签、日期、页大小及翻页。每次重新检查身份，读回日期、表头、页数、商品和唯一素材 ID。拒绝重复目标、弹窗和残页。
- observe.mjs 在操作和审核列识别候选。每页抽一行用局部无障碍树复核，优先选择 focusId。候选出现歧义或树不可用时标记 review，在安全可见时仅对局部单元格截图。截图不授予操作权限。
- web-evidence 下每次单独存放 receipt.json。先看 ok 和 stage，再看各页 review。局部图可能含业务信息，仅限本机复核。禁止将原始行或图提交仓库。
- 采集失败时保留上轮快照和失败时间。核对专用浏览器登录、活动弹窗、计划、表头及网络，下一轮从第一页重读。已取得完整列表但 review 为真时仅可看数据，暂停相应控件操作。

本工具没有广告写入、自动修复、自动点击视觉坐标或模型调用入口。
