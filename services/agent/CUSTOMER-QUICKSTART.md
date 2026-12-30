# ZenithJoy Agent 本地开发

在 `services/agent` 目录使用 Node.js 20 或更高版本。启动前设置 `ZENITHJOY_LICENSE`，并用 `ZENITHJOY_API_URL` 或 `ZENITHJOY_API_BASE` 指定获准连接的中台地址。

```bash
npm ci --workspaces=false
npm run build
node dist/index.js
```

macOS 上的 `scripts/customer-start.sh` 会启动 Chrome 调试模式，默认连接生产环境并启用真实发布。仅在获准后使用。
