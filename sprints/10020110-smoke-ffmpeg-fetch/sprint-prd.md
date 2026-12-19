# PRD — CI ffmpeg 获取

任务 ff44567b-bf06-41d0-a8f2-500cc7c64bce，父 fa58ae89-c080-40a3-acf0-2e25f47f5d47。修复 hosted Ubuntu 默认APT获取19分钟导致全量Smoke 25分钟超时。仅CI依赖获取；保全量棘轮、真实抽帧与ffprobe、证书和签名、25分钟上限，不改生产机配置或producer来源语义。

GP-Anchor: line02/keyword_acquisition keep-green

现行主线的签名安装器先比较两份签名索引，再下载并核对包摘要。官方源失败可重试一次已核实的镜像。保持无网络安装策略，补齐 ffprobe 的预装检测与运行检查。
