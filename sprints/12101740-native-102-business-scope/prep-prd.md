# 原生采集的受管本机业务入口

开发单 da611f6f-af55-4b0d-9a53-512593f402db。目标是在 Mac Studio 上运行现有获客业务模块，同一张冻结任务限定可操作的租户、设备绑定、视频来源与评论数量。每项 Activity 仍由 Codex 按 Skill 执行。

## 运行身份

宿主 supervisor 建立私有 Unix socketpair，将一个端点交给 Worker、另一端交给业务服务。控制面的 NDJSON 使用 foundation-agent-root/v1，注册消息包含 request_id、task_id、run_id、tenant_id、machine_id、native_host_pid、native_host_birth、root_pid 和 root_birth。服务核验注册的两级活进程，回执带随机 generation。撤销按 run_id 与 generation 定位，控制通道关闭后全部注销。机器上的普通客户端只能访问业务 socket。

业务服务从 macOS 的 socket audit token 核对客户端进程代际及其存活祖先、注册根的启动时刻，再从 Brain 本单复核运行与商业范围。该边界用于受管宿主上的正确归属，可免密取得宿主管理员的程序超出此身份保证。

## 业务调用

Agent 使用单一 Unix socket 的 HTTP POST /business，JSON 只有 operation 和 input。宿主从固定摘要的受管绑定中选定对应公司，在宿主内调用已安装的 queueRequest、公司策略冻结与认证回读。业务库连接仅交给业务服务。

- inspect_videos、claim_videos、release_video、certify_collected_comment_readback 接受 video_id。
- collect_partial 接受 video_id 与一条现有原生评论结构 comment。服务端复核范围、总量及原生身份证据。
- 认领重试返回同一运行当前归属。评论重试核对已入库行。收尾以后，宿主用独立只读事务扫描本 run 的条目并逐条认证。
- 核验区分已匹配来源与新资格判定。仅凭模型给出的音频、转写及政策摘要无法给待判定视频填入通过状态。

## 隔离验收

真实启动两条无关的无头 Codex，每条由主 Agent 和子 Agent 各访问本机服务。验证不同运行、根退出、错误出生时刻、控制连接断开。另用独立 PostgreSQL 合成订单及公司设置，执行实际认领、评论事务、回读和清理。
