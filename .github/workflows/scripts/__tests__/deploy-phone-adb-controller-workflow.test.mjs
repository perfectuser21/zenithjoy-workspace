import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKFLOW_PATH = path.join(__dirname, "..", "..", "deploy-phone-adb-controller.yml");

// 注意：这份测试故意不依赖 `yaml` 包（不做结构化解析），抽取原始文本并离线执行 shell 片段。
// 原因：本文件由 ci-l3-code.yml 的 phone-workflow-test job 直接 node --test，
// 那个 job 的设计原则是"无需装依赖，几秒钟跑完"（不跑 npm ci）。引入 `import YAML from "yaml"`
// 会让这个 job 在 import 阶段就失败——修法是把测试改成不依赖 yaml，而不是给这个 job 加 npm ci。

test("workflow 文件存在", () => {
  assert.ok(fs.existsSync(WORKFLOW_PATH), `workflow 文件不存在: ${WORKFLOW_PATH}`);
});

test("发布由主线Pilot release verification完成触发，不抢在证据前裸push",()=>{
 const text=fs.readFileSync(WORKFLOW_PATH,'utf8');
 assert.match(text,/workflow_run:/);assert.match(text,/workflows: \[Pilot release verification\]/);assert.match(text,/types: \[completed\]/);assert.match(text,/branches: \[main\]/);
 assert.doesNotMatch(text,/^  push:/m);
});

test("回执恢复开关只经自动 Pilot 触发传入正式远程入口", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  const lines = yamlText.split("\n");
  const start = lines.findIndex(line => line.trim() === "AUTOMATIC_CANDIDATE=0");
  const end = lines.findIndex(line => line.includes('printf "AUTOMATIC_CANDIDATE='));
  assert.ok(start >= 0 && start < end);
  const select = lines.slice(start, end + 1).join("\n");
  for (const [event, enabled] of [["workflow_run", 1], ["workflow_dispatch", 0]]) {
    const shell = execFileSync("bash", ["-euc", select], {encoding: "utf8", env: {GITHUB_EVENT_NAME: event}});
    assert.equal(shell, "AUTOMATIC_CANDIDATE='" + enabled + "'\n");
  }
  assert.match(yamlText, /export WF_PHONE_AUTOMATIC_CANDIDATE="\$AUTOMATIC_CANDIDATE"\n\s+if ! DEPLOY_LOG=/);
});

test("含 workflow_dispatch 手动触发入口", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(yamlText, /workflow_dispatch:/, "缺少 workflow_dispatch，dev 阶段无法手动 dry-run");
});

test("使用 tailscale/github-action@v3 接入 tailnet，复用同名 secrets", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(yamlText, /uses:\s*tailscale\/github-action@v3/, "必须用 tailscale/github-action@v3（与 deploy-us-vps.yml 同版本）");
  assert.match(yamlText, /secrets\.TAILSCALE_AUTHKEY/, "必须复用已有的 TAILSCALE_AUTHKEY secret");
  assert.match(yamlText, /secrets\.US_MAC_TAILSCALE_IP/, "必须复用已有的 US_MAC_TAILSCALE_IP secret");
  assert.match(yamlText, /secrets\.US_MAC_SSH_KEY/, "必须复用已有的 US_MAC_SSH_KEY secret");
  assert.match(yamlText, /secrets\.US_MAC_USER/, "必须复用已有的 US_MAC_USER secret");
});

test("远程执行块调用 deploy.sh 和 drift-check.sh", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(yamlText, /services\/phone-adb-controller\/deployment-prepare\.mjs/);
  const wrapper=fs.readFileSync(path.join(__dirname,"../../../../services/phone-adb-controller/deployment-prepare.mjs"),"utf8");
  assert.match(wrapper, /spawn\('bash',\[join\(root,'services\/phone-adb-controller\/deploy\.sh'\)/, "wrapper必须调用现有deploy.sh");
  const backend=fs.readFileSync(path.join(__dirname,"../../../../services/phone-adb-controller/deployment-backend.mjs"),"utf8");
  assert.match(backend,/runDriftCheck\('bash',\[join\(HERE,'drift-check\.sh'\)\]/,"drift必须在事务提交前运行");
  assert.match(backend,/DRIFT_REF:sha,DRIFT_SKIP_FETCH:'1'/);
});

test("远程执行块 source 固定SHA lib并使用独立checkout，原仓不reset", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(yamlText, /deploy-phone-adb-remote-lib\.sh/, "必须 source Task 1 写的判定 lib，不能内联重复逻辑");
  assert.match(yamlText, /prepare_deployment_checkout "\$REPO" "\$DEPLOY_SHA"/);
  assert.match(yamlText, /cd "\$DEPLOY_CHECKOUT"/);
  assert.doesNotMatch(yamlText, /reset --hard|CURRENT_BRANCH=/);
  assert.ok(yamlText.indexOf('rev-parse origin/main')<yamlText.indexOf('source "$LIB_TMP"'));
});

for (const fallback of [false, true]) test(`Bark ${fallback ? "连接兜底" : "主流程"}只运行固定版本 CLI，通知失败不改变结果`, t => {
  const [deploy, rescue] = fs.readFileSync(WORKFLOW_PATH, "utf8").split("\n  notify-connect-failure:");
  const dir = fs.mkdtempSync(path.join(tmpdir(), "phone-bark-"));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const file = "services/phone-adb-controller/notify-bark.js";
  const env = {
    PATH: process.env.PATH, HOME: dir, TMPDIR: dir, REPO: dir,
    TOOL_SHA: "a".repeat(40), DEPLOY_SHA: "b".repeat(40), GITHUB_SHA: "c".repeat(40),
    GITHUB_REPOSITORY: "perfectuser21/zenithjoy-workspace", SOURCE: path.resolve(__dirname, "../../../..", file),
    SSH_USER: "tester", SSH_HOST: "offline", SSH_KEY: "fixture", GH_TOKEN: "local-only",
  };
  const script = fallback ? rescue.split("        run: |\n").at(-1).replace(/^          /gm, "")
    : deploy.slice(deploy.indexOf('REPO="$HOME/'), deploy.indexOf('echo "=== [0/4]')) + '\nnotify "成功" "完成" active';
  const mocks = `
    source_file() {
      if [[ $FAIL == source ]]; then echo private-detail >&2; return 1; fi
      cat "$SOURCE"
    }
    git() { [[ $* == "-C $REPO show $TOOL_SHA:${file}" ]] && source_file; }
    gh() { [[ $GH_TOKEN == local-only && $* == "api "*"repos/$GITHUB_REPOSITORY/contents/${file}?ref=$GITHUB_SHA" ]] && source_file; }
    ssh() {
      while [[ $# -gt 0 && $1 != tester@offline ]]; do shift; done; shift || return 1
      [[ -z "\${GH_TOKEN:-}" && $FAIL != ssh ]] || return 1
      bash -c "$*"
    }
  `;
  fs.writeFileSync(path.join(dir, "offline.cjs"), `
    const fs = require("node:fs"), read = fs.readFileSync;
    fs.readFileSync = (file, ...args) => String(file).endsWith("/.credentials/bark.env") ? "BARK_TOKEN=fixture" : read(file, ...args);
    global.fetch = async url => {
      if (process.env.FAIL === "send") return {ok:false, status:503};
      const u = new URL(url);
      fs.writeFileSync(process.env.HOME + "/sent", decodeURIComponent(u.pathname.split("/")[2]) + ":" + u.searchParams.get("level"));
      return {ok:true};
    };
  `);
  for (const FAIL of ["", "source", "send", ...(fallback ? ["ssh"] : [])]) {
    const result = spawnSync("bash", ["-euo", "pipefail", "-c", mocks + script], {
      env: {...env, FAIL, NODE_OPTIONS: "--require=" + path.join(dir, "offline.cjs")}, encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr + result.stdout, /private-detail|local-only/);
    if (FAIL) assert.match(result.stderr, /Bark/);
    else {
      assert.equal(fs.readFileSync(path.join(dir, "sent"), "utf8"), fallback ? "phone-adb自动部署workflow失败:timeSensitive" : "成功:active");
      fs.unlinkSync(path.join(dir, "sent"));
    }
    assert.deepEqual(fs.readdirSync(dir), ["offline.cjs"]);
  }
});

test("失败兜底 job 存在（if: failure()）", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(yamlText, /if:\s*failure\(\)/, "必须有一个 if: failure() 的兜底通知 job（主 job 内部的 bark 调用可能因为 SSH 连不上而根本没机会跑）");
});

test("deploy.sh 和 drift-check.sh 调用都重定向 stdin（防 heredoc 假绿回归，C1）", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(
    yamlText,
    /DEPLOY_ENTRY=\(node "\$TOOL_CHECKOUT\/services\/phone-adb-controller\/deployment-prepare\.mjs"\)/,
    "普通候选和晋级入口仍固定为 deployment-prepare.mjs",
  );
  assert.match(
    yamlText,
    /if \[\[ "\$DEPLOY_MODE" == maintenance-install \|\| "\$DEPLOY_MODE" == maintenance-recover \]\]; then\s+DEPLOY_ENTRY=\(python3 "\$TOOL_CHECKOUT\/services\/phone-adb-controller\/deployment-guard\.py" "\$\{DEPLOY_ENTRY\[@\]\}"\)/,
    "安全模式必须在同一正式入口外层继承部署租锁",
  );
  assert.match(
    yamlText,
    /DEPLOY_LOG=\$\("\$\{DEPLOY_ENTRY\[@\]\}"[^\n]*<\/dev\/null/,
    "正式入口调用必须加 </dev/null，否则会吃掉 heredoc 剩余内容导致假绿(C1)",
  );
  const helper=fs.readFileSync(path.join(__dirname,"../../../../services/phone-adb-controller/deployment-drift.mjs"),"utf8");
  assert.match(helper,/stdio:\['ignore','pipe','pipe'\]/,"事务内drift也不能消费外层stdin");
});

test("事务内drift保留真实退出码和成功回执行为回归",async()=>{
  const {runDriftCheck}=await import('../../../../services/phone-adb-controller/deployment-drift.mjs');
  assert.throws(()=>runDriftCheck(process.execPath,['-e',"console.log('copied')"],process.env),/真实成功回执/);
  assert.throws(()=>runDriftCheck(process.execPath,['-e',"console.log('DRIFT_CHECK OK');process.exit(1)"],process.env));
  assert.match(runDriftCheck(process.execPath,['-e',"console.log('DRIFT_CHECK OK')"],process.env),/DRIFT_CHECK OK/);
});

test("DEPLOY_FAIL_DETAIL赋值带 || true(防set -e下grep空匹配杀脚本回归)", () => {
  const yamlText = fs.readFileSync(WORKFLOW_PATH, "utf8");
  assert.match(
    yamlText,
    /grep '❌' \| head -3 \| tr '\\n' ';' \|\| true\)"/,
    "DEPLOY_FAIL_DETAIL赋值末尾必须有 || true，否则deploy.sh输出里没有❌时(最常见失败场景之一，比如某台机器连不上)set -e会直接杀死整个脚本，导致连专属Bark告警都发不出去",
  );
});

test('主线部署消费已成功的Pilot release verification同run证据且凭据不进artifact',()=>{
 const text=fs.readFileSync(WORKFLOW_PATH,'utf8');
 assert.match(text,/workflow_run:/);assert.match(text,/Pilot release verification/);assert.match(text,/implementation_run_id/);
 assert.match(text,/phone-deploy-evidence\.mjs/);assert.match(text,/deployment-prepare\.mjs/);
 assert.doesNotMatch(text,/secrets\.CECELIA_INTERNAL_TOKEN/,'Brain token必须留在mmv已有镜像');
 assert.ok(text.indexOf('phone-deploy-evidence.mjs')<text.indexOf('uses: tailscale/github-action'),'证据身份先于目标网络操作');
});

test('控制SSH运输绑定候选和门禁工具SHA，两者必须是已合并主线版本',()=>{
 const text=fs.readFileSync(WORKFLOW_PATH,'utf8');
 assert.match(text,/DEPLOY_SHA: \$\{\{ steps\.evidence\.outputs\.sha \}\}/);
 assert.match(text,/CI_BUNDLE_B64='%s'/);assert.match(text,/Buffer\.from\(fs\.readFileSync\(0,"utf8"\),"base64"\)/);
 assert.match(text,/merge-base --is-ancestor "\$DEPLOY_SHA" origin\/main/);
 assert.match(text,/merge-base --is-ancestor "\$TOOL_SHA" origin\/main/);
 assert.match(text,/show "\$TOOL_SHA:\.github\/workflows\/scripts\/deploy-phone-adb-remote-lib\.sh"/);
 assert.match(text,/bash -s -- "\$DEPLOY_SHA" "\$GITHUB_RUN_ID" "\$GITHUB_RUN_ATTEMPT" "\$DEPLOY_MODE" "\$\(git rev-parse HEAD\)" "\$IMPLEMENTATION_RUN_ID"/);
 assert.doesNotMatch(text,/upload-artifact|CECELIA_INTERNAL_TOKEN=/);
});

test('正式拓扑文案与通知只声明M4手机和MMV，不要求零手机M1',()=>{
 const text=fs.readFileSync(WORKFLOW_PATH,'utf8');
 assert.doesNotMatch(text,/xian-m1|推三机|部署三机|三台物理/);
 assert.match(text,/已部署到mmv\+xian-m4并通过drift-check/);
});

test('恢复模式 Pilot run ID 为空时，SSH 远端参数仍保留固定工具 SHA',()=>{
 const text=fs.readFileSync(WORKFLOW_PATH,'utf8');
 // OpenSSH 会把远端 argv 拼成命令文本；中间空参数在远端 shell 中消失。
 // 因此唯一可空的 implementation_run_id 必须放在末尾，并以 ${6:-} 读取。
 assert.match(text,/DEPLOY_ATTEMPT="github:\$\{6:-\}:\$2:\$3"/);
 assert.match(text,/DEPLOY_MODE="\$4"/);
 assert.match(text,/TOOL_SHA="\$5"/);
 assert.match(text,/bash -s -- "\$DEPLOY_SHA" "\$GITHUB_RUN_ID" "\$GITHUB_RUN_ATTEMPT" "\$DEPLOY_MODE" "\$\(git rev-parse HEAD\)" "\$IMPLEMENTATION_RUN_ID"/);
});

test('自动候选把触发它的 Pilot attempt 传给证据下载器',()=>{
 const text=fs.readFileSync(WORKFLOW_PATH,'utf8');
 assert.ok(text.includes('IMPLEMENTATION_RUN_ATTEMPT: ${{ github.event.workflow_run.run_attempt }}'));
 assert.match(text,/phone-deploy-evidence\.mjs.*"\$IMPLEMENTATION_RUN_ATTEMPT"/);
});

test("只有明确部署才接入 Tailnet、诊断或执行双机 SSH", () => {
  const steps = fs.readFileSync(WORKFLOW_PATH, "utf8").split("\n  notify-connect-failure:")[0].split(/^      - /m);
  for (const entry of ["uses: tailscale/github-action@", "sudo tailscale status", "| ssh -o"]) {
    const remote = steps.filter(step => step.includes(entry));
    assert.equal(remote.length, 1);
    assert.match(remote[0], /^        if: steps\.evidence\.outputs\.decision == 'deploy'$/m);
  }
});
