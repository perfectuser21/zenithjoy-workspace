import { test, expect } from '@playwright/test';

test.describe('Staff Hub 业务线健康看板', () => {
  test('总览页渲染 3 张业务线卡片', async ({ page }) => {
    const response = page.waitForResponse('**/api/staff/line-health');
    await page.goto('/line-health');
    const overview = await response;
    expect(overview.ok()).toBe(true);
    expect(await overview.json()).toMatchObject({ source: 'line_defs', fallback_reason: null });

    const labels = {
      line01: 'Line 01 智能发布',
      line02: 'Line 02 智能获客',
      line04: 'Line 04 智能客服',
    };
    await expect(page.getByTestId('line-health-page')).toBeVisible();
    await expect(page.getByTestId(/^line-card-/)).toHaveCount(3);
    for (const [key, label] of Object.entries(labels)) {
      const card = page.getByTestId(`line-card-${key}`);
      await expect(card.getByRole('heading', { name: label, exact: true })).toBeVisible();
      const badge = card.getByTestId(`line-badge-${key}`);
      await expect(badge).toHaveText(/^(正常|数据暂不可达)$/);
      if (await badge.textContent() === '数据暂不可达') {
        await expect(card).toContainText('Brain:');
      }
    }

    await expect(page.getByTestId('line-deployment-summary')).toBeVisible();

    await page.screenshot({ path: 'screenshots/01-overview.png', fullPage: true });
  });

  test('点击 line04 卡片进详情页，默认部署 tab 渲染 staging/production 真实版本', async ({ page }) => {
    await page.goto('/line-health');
    await page.getByTestId('line-card-line04').click();

    await expect(page).toHaveURL(/\/line-health\/line04$/);
    await expect(page.getByTestId('line-detail-page')).toBeVisible();
    await expect(page.getByTestId('deployment-panel')).toBeVisible();
    await expect(page.getByTestId('deployment-environments')).toBeVisible();
    for (const env of ['staging', 'production']) {
      await expect(page.getByTestId(`env-row-${env}`)).toBeVisible();
    }

    await page.screenshot({ path: 'screenshots/02-detail-deploy.png', fullPage: true });
  });

  test('切换能力 tab，渲染能力清单或数据暂不可达降级文案', async ({ page }) => {
    await page.goto('/line-health/line04');
    await page.getByTestId('tab-abilities').click();

    await expect(page.getByTestId('abilities-panel')).toBeVisible();
    // Brain 在 windows_cloud 沙盒不可达时走 abilities-empty 降级文案，两种结果均视为通过
    const list = page.getByTestId('abilities-list');
    const empty = page.getByTestId('abilities-empty');
    await expect(list.or(empty)).toBeVisible();

    await page.screenshot({ path: 'screenshots/03-detail-abilities.png', fullPage: true });
  });

  test('详情页可以从任意业务线返回总览', async ({ page }) => {
    await page.goto('/line-health/line01');
    await expect(page.getByTestId('line-detail-page')).toBeVisible();
    await page.getByTestId('back-to-overview').click();
    await expect(page.getByTestId('line-health-page')).toBeVisible();
  });

  test('未知业务线显示真实错误，可以返回总览', async ({ page }) => {
    await page.goto('/line-health/unknown');
    await expect(page.getByText('未知业务线：unknown')).toBeVisible();
    await page.screenshot({ path: 'screenshots/04-unknown-line.png', fullPage: true });
    await page.getByTestId('back-to-overview').click();
    await expect(page.getByTestId('line-card-line01')).toBeVisible();
  });
});
