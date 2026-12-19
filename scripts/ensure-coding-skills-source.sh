#!/usr/bin/env bash
set -euo pipefail
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
workspace="$root/.claude/skills"
python_bin=python3
command -v python3 >/dev/null 2>&1 || python_bin=python
args=(--workspace "$workspace")
if [[ -n "${CODING_SKILLS_SOURCE_DIR:-}" ]]; then
    args+=(--source "$CODING_SKILLS_SOURCE_DIR")
fi
"$python_bin" "$root/scripts/skills-source.py" install "${args[@]}"
"$python_bin" "$root/scripts/skills-source.py" verify "${args[@]}"
