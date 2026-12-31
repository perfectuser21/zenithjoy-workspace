# 悦升云端公众号回调本地演练

在服务目录运行以下命令。测试使用随机临时令牌、虚构的微信账号和本机临时端口，无需生产凭证。

```sh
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

## 上线前的边界

此服务只演练明文验签和固定回复。没有接入百炼、持久化或真实微信账号。请勿将演练服务接入公网。正式服务须按公众号实际加密模式实现消息校验、重试去重和超时处理，验证百炼凭证、客服知识和人工接管流程，再经授权配置 DNS 与远程 Tunnel 路由。验收时通过公众号后台完成 URL 校验，再用测试账号核对一条消息只收到一次预期回复。
