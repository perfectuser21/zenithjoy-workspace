# DoD — CI ffmpeg 获取

- [ ] [BEHAVIOR] 官方源下载超时或失败后仅重试一次已验证镜像；双源失败不安装；已有检测与两工具实际运行。
  Test: manual:bash .github/workflows/scripts/smoke/ci-ffmpeg-fetch-smoke.sh
- [ ] [BEHAVIOR] 下载完成后以 --no-download 安装，分片超时仅覆盖下载；不改/etc/sources、全量门禁与25m。
  Test: manual:node --test .github/workflows/scripts/tests/ci-ffmpeg-fetch.test.mjs
