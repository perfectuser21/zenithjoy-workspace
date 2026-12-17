#!/bin/zsh
set -eu
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "${0:A:h}"
for tool in python3 ffmpeg ffprobe; do
  if ! command -v "$tool" >/dev/null; then
    echo "请先安装 $tool"
    exit 1
  fi
done
root="$HOME/混剪项目"
echo '请输入商品名，直接回车打开消毒片'
read -r product
product=${product:-消毒片}
if [[ "$product" == .* || "$product" == */* ]]; then
  echo '商品名不能含斜杠或以点开头'
  exit 1
fi
dir="$root/$product"
mkdir -p "$dir/素材"/{01-开头,02-卖点,03-结尾} "$dir/成片"
open "$dir/素材"
echo '放入分组后点击扫描，关闭服务请按 Control+C。'
mix_args=()
model="$HOME/.cache/whisper/small.pt"
if command -v whisper >/dev/null && [[ -f "$model" ]] && [[ "$(shasum -a 256 < "$model")" == 9ecf779972d90ba49c06d968637d720dd632c55bbf19d441fb42bf17a411e794* ]]; then
  mix_args+=(--model "$model")
  echo '已启用本机 Whisper 中文转写'
fi
exec python3 -B server.py --product "$product" --source "$dir/素材" --work "$dir/工作" --delivery "$dir/成片" --port 0 --open "${mix_args[@]}"
