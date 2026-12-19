# Contract — CI ffmpeg 获取

任务 ff44567b-bf06-41d0-a8f2-500cc7c64bce。target_environment: local_api。journey_type: dev_pipeline。

## 批准范围

沿用 #2726 的准备入口与签名安装流程。原草稿重复的独立安装器已移除。保留 420 秒准备上限和全量 Smoke 25 分钟上限。FFmpeg 软件包只在缺少 ffmpeg 或 ffprobe 时加入安装计划，两个命令都要实际执行成功。保留其他依赖安装、签名、校验与重试逻辑。

## E2E 验收（target_environment: local_api）

```bash
set -euo pipefail
bash -n .github/workflows/scripts/prepare-smoke-os-packages.sh
bash .github/workflows/scripts/smoke/ci-ffmpeg-fetch-smoke.sh
```

通过标准：官方源下载由真实 timeout 触发一次已验证镜像重试，双源失败不安装；缺ffprobe和不可运行工具失败；已有两工具不下载；实际ffmpeg产16x16视频，ffprobe验证stream。正式native/完整CI全量/获客source批次分别留痕，不以此本地测试冒充全部验收。

## Test Contract

| Workstream | Test File | BEHAVIOR 覆盖 | 预期 Red 证据 |
|---|---|---|---|
| 原生入口 | `sprints/10020110-smoke-ffmpeg-fetch/tests/ffmpeg-fetch.test.mjs` | `native entry verifies bounded signed ffmpeg acquisition and real tools` | 最终永久fixture对d782旧工作流公平RED：9项4pass5fail；日志 /tmp/ffmpeg-ci-permanent-red-final.log。b55初RED夹具误差已纠正留痕，不主张旧双源失败仍安装 |
