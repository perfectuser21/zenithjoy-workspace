#!/usr/bin/env bash
set -euo pipefail
# The caller owns the deadline. No host sources or network settings change.
regional=false
regional_peer=false
if [[ ${1:-} == --independent-regional ]]; then
  regional=true
  regional_peer=true
  shift
fi
runner_sources=false
if [[ ${1:-} == --runner-sources ]]; then
  runner_sources=true
  regional=true
  shift
fi
temp_root=$1 source_file=$2 mirror_file=$3
shift 3
stage() {
  local name=$1 started=$SECONDS
  shift
  echo "PREFLIGHT_APT_STAGE $name start elapsed_s=$SECONDS" >&2
  "$@" || return "$?"
  echo "PREFLIGHT_APT_STAGE $name done elapsed_s=$((SECONDS-started))" >&2
}
echo 'PREFLIGHT_APT_CONFIG original-public-sources'
/bin/cat "$source_file" "$mirror_file"
work=$(/usr/bin/mktemp -d "$temp_root/openclaw-apt.XXXXXX")
[[ "$work" == "$temp_root"/openclaw-apt.* ]] || exit 1
trap 'status=$?; sudo /bin/rm -rf -- "$work" || { echo APT_TEMP_CLEANUP_FAILED >&2; [ "$status" -ne 0 ] || status=1; }; exit "$status"' EXIT
/bin/mkdir -p "$work/lists/partial" "$work/original-lists/partial"
/bin/chmod 0755 "$work" "$work/lists" "$work/original-lists"
python3 - "$source_file" "$work/ubuntu.sources" "$work/original.sources" "$regional_peer" "$mirror_file" <<'PY'
import pathlib,re,sys
text=pathlib.Path(sys.argv[1]).read_text()
allowed={'mirror+file:/etc/apt/apt-mirrors.txt':'https://archive.ubuntu.com/ubuntu/',
 'http://azure.archive.ubuntu.com/ubuntu/':'https://archive.ubuntu.com/ubuntu/',
 'https://archive.ubuntu.com/ubuntu/':'https://archive.ubuntu.com/ubuntu/',
 'http://security.ubuntu.com/ubuntu/':'https://security.ubuntu.com/ubuntu/',
 'https://security.ubuntu.com/ubuntu/':'https://security.ubuntu.com/ubuntu/'}
# Ubuntu runner images use both forms of these exact official repository roots.
# Only add the slash-free aliases; do not normalize hosts, paths, ports or queries.
allowed.update({uri[:-1]:target for uri,target in tuple(allowed.items())
 if uri.startswith(('http://','https://')) and uri.endswith('/')})
# The original source retains its mirror list. Runners compare it with Ubuntu's
# canonical HTTPS archive. The explicit regional mode also supports a fixed peer.
# A mirror-list value can select a constant but never supply an install URI.
peers={'http://azure.archive.ubuntu.com/ubuntu/':'us-east-1',
       'http://us-east-1.ec2.archive.ubuntu.com/ubuntu/':'us-west-2',
       'http://us-west-2.ec2.archive.ubuntu.com/ubuntu/':'us-east-1'}
primary=[row[0] for line in pathlib.Path(sys.argv[5]).read_text().splitlines()
         if len(row:=line.split())==2 and row[1]=='priority:1']
peer=peers.get(primary[0]) if sys.argv[4]=='true' and len(primary)==1 else None
blocks=[]; original=[]
for block in re.split(r'\n\s*\n',text.strip()):
 fields={}
 for line in block.splitlines():
  if not line or line.startswith('#'):continue
  if line[0].isspace() or ':' not in line:raise SystemExit('APT_SOURCE_UNTRUSTED')
  key,value=line.split(':',1)
  if key in fields:raise SystemExit('APT_SOURCE_UNTRUSTED')
  fields[key]=value.strip()
 if not fields:continue
 if fields.get('Types')!='deb' or fields.get('Signed-By')!='/usr/share/keyrings/ubuntu-archive-keyring.gpg':raise SystemExit('APT_SOURCE_SIGNATURE_REQUIRED')
 if any(k.lower() in ('trusted','allow-insecure','allow-weak','allow-downgrade-to-insecure') for k in fields):raise SystemExit('APT_SOURCE_UNTRUSTED')
 uris=fields.get('URIs','').split()
 if not uris or any(u not in allowed for u in uris):raise SystemExit('APT_SOURCE_UNTRUSTED')
 if not fields.get('Suites') or any(s not in ('noble','noble-updates','noble-backports','noble-security') for s in fields['Suites'].split()):raise SystemExit('APT_SOURCE_UNTRUSTED')
 original.append(block)
 targets=[allowed[u] for u in uris]
 if peer:
  targets=['https://'+peer+'.ec2.archive.ubuntu.com/ubuntu/']
 blocks.append('\n'.join('URIs: '+' '.join(dict.fromkeys(targets)) if l.startswith('URIs:') else l for l in block.splitlines()))
if not blocks:raise SystemExit('APT_SOURCE_UNTRUSTED')
pathlib.Path(sys.argv[2]).write_text('\n\n'.join(blocks)+'\n')
pathlib.Path(sys.argv[3]).write_text('\n\n'.join(original)+'\n')
PY
/bin/chmod 0644 "$work/ubuntu.sources" "$work/original.sources"
opts=(-o DPkg::Lock::Timeout=20 -o Acquire::Retries=1 -o Acquire::http::Timeout=20 -o Acquire::https::Timeout=20)
isolated=(-o "Dir::Etc::sourcelist=$work/ubuntu.sources" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$work/lists")
original_isolated=(-o "Dir::Etc::sourcelist=$work/original.sources" -o Dir::Etc::sourceparts=- -o "Dir::State::lists=$work/original-lists")
# Compare signed metadata before downloading from the regional peer.
if "$regional"; then
  opts+=(-o Acquire::Languages=none -o Acquire::IndexTargets::deb::DEP-11::DefaultEnabled=false -o Acquire::IndexTargets::deb::CNF::DefaultEnabled=false)
fi
if "$runner_sources"; then
  if ! sudo -u _apt /usr/bin/test -x "$work/original-lists" || ! sudo -u _apt /usr/bin/test -r "$mirror_file"; then
    echo 'APT_SANDBOX_PATH_INACCESSIBLE' >&2
    exit 1
  fi
  opts+=(--no-install-recommends)
fi
echo 'PREFLIGHT_APT_CONFIG selected-official-sources'
/bin/cat "$work/ubuntu.sources"
# Keep the image cache as diagnosis, never compare it with a freshly fetched index.
stage cached-plan sudo env LC_ALL=C apt-get --simulate "${opts[@]}" install "$@" > "$work/cached.plan"
echo 'PREFLIGHT_APT_CACHED_PLAN_BEGIN'
/bin/cat "$work/cached.plan"
echo 'PREFLIGHT_APT_CACHED_PLAN_END'
# Two independent signed index sets, retaining original URIs and mirror preferences.
stage original-index sudo env LC_ALL=C apt-get "${original_isolated[@]}" "${opts[@]}" -o APT::Update::Error-Mode=any update
stage original-plan sudo env LC_ALL=C apt-get --simulate "${original_isolated[@]}" "${opts[@]}" install "$@" > "$work/original.plan"
stage official-index sudo env LC_ALL=C apt-get "${isolated[@]}" "${opts[@]}" -o APT::Update::Error-Mode=any update
stage official-plan sudo env LC_ALL=C apt-get --simulate "${isolated[@]}" "${opts[@]}" install "$@" > "$work/official.plan"
python3 - "$work/original.plan" "$work/official.plan" "$work/packages" <<'PY'
import json,pathlib,re,sys
def plan(path):
 result=[]
 for line in pathlib.Path(path).read_text().splitlines():
  if not line.startswith(('Inst','Remv')):continue
  m=re.fullmatch(r'Inst ([a-z0-9][a-z0-9+.:\-]*) (?:\[[^\]\r\n]+\] )?\(([^\s()]+) [^\r\n]*\)(?: \[\])?',line)
  if m:result.append(('Inst',*m.groups()));continue
  m=re.fullmatch(r'Remv ([a-z0-9][a-z0-9+.:\-]*)(?: \[([^\]\r\n]+)\])?',line)
  if m:result.append(('Remv',*m.groups()));continue
  print('APT_PLAN_REJECTED '+json.dumps({'plan':pathlib.Path(path).name,'line':line},ensure_ascii=True),file=sys.stderr)
  raise SystemExit('APT_PLAN_UNRECOGNIZED')
 return sorted(result,key=str)
a,b=plan(sys.argv[1]),plan(sys.argv[2])
if a!=b:
 print('APT_PLAN_CHANGED original='+repr(a)+' official='+repr(b),file=sys.stderr);raise SystemExit(1)
if any(row[0]=='Remv' for row in a):raise SystemExit('APT_PLAN_REMOVAL_REFUSED')
pathlib.Path(sys.argv[3]).write_text(''.join(name+'='+version+'\n' for _,name,version in a))
print('PREFLIGHT_APT_PLAN identical packages='+str(len(a)))
PY
if "$regional"; then
  specs=()
  while IFS= read -r spec; do specs+=("$spec"); done < "$work/packages"
  archive="$work/archives"
  /bin/mkdir -p "$archive/partial"
  archive_opts=(-o "Dir::Cache::archives=$archive")
  if [[ ${#specs[@]} -gt 0 ]]; then
    # Select the same exact package versions and digest in each signed index.
    helper="$(dirname "$0")/verify-apt-package-hashes.py"
    for source in original official; do
      source_opts=("${original_isolated[@]}")
      if [[ "$source" == official ]]; then source_opts=("${isolated[@]}"); fi
      sudo env LC_ALL=C apt-cache "${source_opts[@]}" -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= \
        show "${specs[@]}" > "$work/$source.packages"
    done
    python3 "$helper" "$work/packages" "$work/original.packages" "$work/official.packages"
    sudo chown _apt "$archive"
    sudo -u _apt /usr/bin/test -w "$archive"
    # Independent APT acquisitions avoid one serial connection holding the
    # entire archive. Each lane owns disjoint exact package versions.
    lanes=6
    pids=()
    for ((lane=0; lane<lanes && lane<${#specs[@]}; lane++)); do
      lane_specs=()
      for ((index=lane; index<${#specs[@]}; index+=lanes)); do
        lane_specs+=("${specs[index]}")
      done
      primary=("${isolated[@]}")
      fallback=("${original_isolated[@]}")
      if ((lane % 2)); then
        primary=("${original_isolated[@]}")
        fallback=("${isolated[@]}")
      fi
      (
        cd "$archive"
        download=(timeout -k 5s 90s sudo -u _apt env LC_ALL=C apt-get)
        args=(-o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= download "${lane_specs[@]}")
        if ! stage "archive-download-$lane" "${download[@]}" "${primary[@]}" "${opts[@]}" "${args[@]}"; then
          stage "archive-download-$lane-retry" "${download[@]}" "${fallback[@]}" "${opts[@]}" "${args[@]}"
        fi
      ) > "$work/download-$lane.log" 2>&1 &
      pids+=("$!")
    done
    failed=0
    for lane in "${!pids[@]}"; do
      wait "${pids[lane]}" || failed=1
      /bin/cat "$work/download-$lane.log"
    done
    sudo chown -R root "$archive"
    if ((failed)); then
      echo 'APT_ARCHIVE_DOWNLOAD_FAILED' >&2
      exit 1
    fi
    python3 "$helper" "$work/packages" "$work/original.packages" "$work/official.packages" "$archive"
  fi
  stage verified-peer-install sudo env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get "${isolated[@]}" "${opts[@]}" "${archive_opts[@]}" --no-download --no-remove install -y "$@"
else
  stage official-install sudo env DEBIAN_FRONTEND=noninteractive LC_ALL=C apt-get "${isolated[@]}" "${opts[@]}" install -y "$@"
fi
echo 'PREFLIGHT_APT_DONE'
