# 悦升云端公众号回调服务

在服务目录运行以下命令。测试使用随机临时令牌、虚构的微信账号和本机临时端口，无需生产凭证。

```sh
python3 -m venv .venv
. .venv/bin/activate
python3 -m pip install -r requirements.txt
python3 -m unittest -v
cloudflared tunnel --config "$PWD/ingress.example.yml" ingress validate
cloudflared tunnel --config "$PWD/ingress.example.yml" ingress rule 'https://wechat.zenjoymedia.media/wechat?echostr=test'
cloudflared tunnel --config "$PWD/ingress.example.yml" ingress rule 'https://wechat.zenjoymedia.media/healthz'
```

本地演练使用 Python 3.11 或更高版本。手动检查时在一个终端启动，在另一个终端运行 `curl -fsS http://127.0.0.1:18765/healthz`，完成后用 Ctrl+C 停止。

```sh
WECHAT_TOKEN="$(python3 -c 'import secrets; print(secrets.token_hex(16))')" python3 server.py --port 18765
```

示例规则只将指定域名的精确路径 `/wechat` 转至回环地址。健康检查、其他域名和尾部多出的斜杠都应命中 404。示例末尾的 404 是单独演练用的兜底规则，不可用整份文件替换共享 Tunnel 配置。

## 运行方式

服务只监听回环地址。启动时从凭据管理器向进程注入 WECHAT_TOKEN，禁止把令牌写入命令参数、日志或仓库。默认模式仅用于本地自测。

| --mode | 行为 |
| --- | --- |
| rehearsal | 本地模拟固定回复 |
| verify | 只接受签名 GET 验证，POST 返回 405 |
| live | 微信明文 XML 文本消息调用百炼 qwen-plus，需要 DASHSCOPE_API_KEY |

正式接入前用虚构消息验证 live 模式，再由公众号管理员保存 HTTPS 地址和新令牌。该版本只支持明文模式，无法处理加密消息。每次仅向百炼发送本条消息正文，不附带微信账号或历史对话。请确认公众号的隐私告知和模型使用范围。请勿向客服发送敏感信息。

同一消息重试时复用原始回复，避免重复生成。限流和去重保存在单进程内存中，重启会清空。最多同时处理 4 个模型请求，每分钟最多 60 次。生成超时或失败会提示稍后再试。非文本消息只确认接收。当前没有订单、知识库查询或人工转接功能。若需停用，先在公众号后台停用该回调，再停止本服务并撤回独立路由。
