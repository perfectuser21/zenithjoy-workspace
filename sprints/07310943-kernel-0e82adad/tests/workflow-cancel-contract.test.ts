import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('取消链 CI workflow 合同', () => {
  it('网页取消链在 Linux 连跑两次并保留对应证据', () => {
    const browser = readFileSync('.github/workflows/e2e-orphan-consolidation.yml', 'utf8');
    expect(browser).toContain('apps/api');
    for (const attempt of [1, 2]) {
      expect(browser).toContain('playwright test e2e/acquisition-cancel.spec.ts --reporter=list --trace=on --output=test-results/acquisition-cancel-repeat-' + attempt);
    }
    expect(browser).toContain('linux-cancel-evidence-');
    expect(browser).toContain('evidence/linux/run.json');
    expect(browser).toContain('if-no-files-found: error');
  });

  it('Android 真机证据通过远程 adb 标准输出回传到 US runner', () => {
    const smoke = readFileSync(
      '.github/workflows/scripts/smoke/line02-android-cancel-realmachine-smoke.sh',
      'utf8',
    );

    expect(smoke).toContain('exec-out uiautomator dump /dev/tty');
    expect(smoke).not.toContain('"$ADB" pull');
  });

  it('Android 默认心跳为三十秒送达合同预留网络抖动余量', () => {
    const heartbeat = readFileSync(
      'services/agent-android/app/src/main/kotlin/com/zenithjoy/agent/HttpHeartbeatLoop.kt',
      'utf8',
    );

    expect(heartbeat).toContain('private val intervalMs: Long = 20_000L');
    expect(heartbeat).not.toContain('private val intervalMs: Long = 30_000L');
  });
});
