// One-time setup:
//   npm install
//   npx playwright install chromium
//
// First run:
//   npm run screenshots:login
//
// Every run after:
//   npm run screenshots

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const STATE_FILE = path.join(ROOT_DIR, 'auth_state.json');
const OUT_DIR = path.join(ROOT_DIR, 'screenshots');
const LOGIN_MODE = process.argv.includes('--login');
const HEADLESS = process.env.HEADLESS === 'true';
const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

const TARGETS = [
  {
    name: 'Fig_5.1.1_Admin_Dashboard',
    url: `${BASE_URL}/admin`,
    waitFor: 'h1, [data-testid="dashboard"]',
  },
  {
    name: 'Fig_5.2.1_Leads_Table',
    url: `${BASE_URL}/admin/leads`,
    waitFor: 'table, [data-testid="leads-table"]',
  },
  {
    name: 'Fig_5.2.2_Leads_Kanban',
    url: `${BASE_URL}/admin/leads`,
    waitFor: 'body',
    afterLoad: async (page) => {
      await page.getByRole('button', { name: /kanban/i }).click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(1500);
    },
  },
  {
    name: 'Fig_5.3.2_Live_Call_Transcript',
    url: `${BASE_URL}/admin/calls`,
    waitFor: 'table, body',
    afterLoad: async (page) => {
      await page.locator('table tbody tr').first().click({ timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(2000);
    },
  },
  {
    name: 'Fig_5.3.1_Vapi_Assistant_Console',
    url: 'https://dashboard.vapi.ai/assistants',
    waitFor: 'body',
  },
  {
    name: 'Fig_5.4.1_Function_App_Cron',
    url: 'https://portal.azure.com/#@/resource/subscriptions/918c8e21-55ca-4423-9f79-013169effbc8/resourceGroups/GharSoch-RG/providers/Microsoft.Web/sites/gharsoch-cron-followup-v2/functions',
    waitFor: 'body',
  },
  {
    name: 'Fig_6.3.1_Azure_V2_Resource_Group',
    url: 'https://portal.azure.com/#@/resource/subscriptions/918c8e21-55ca-4423-9f79-013169effbc8/resourceGroups/GharSoch-RG/overview',
    waitFor: 'body',
  },
];

async function waitForEnter() {
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once('data', resolve);
  });
}

async function runLogin() {
  console.log('\n=== LOGIN MODE ===');
  console.log('Browser will open. Sign in to:');
  console.log(` 1. ${BASE_URL} (Google OAuth)`);
  console.log(' 2. dashboard.vapi.ai');
  console.log(' 3. portal.azure.com');
  console.log('Use tabs in the same browser window. When finished, return here and press ENTER.\n');

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  await page.goto(`${BASE_URL}/auth/signin`, {
    waitUntil: 'domcontentloaded',
    timeout: 60000,
  });

  await waitForEnter();
  await context.storageState({ path: STATE_FILE });
  console.log(`\nSaved auth state to ${STATE_FILE}`);
  await browser.close();
}

async function captureTarget(context, target) {
  const page = await context.newPage();
  console.log(`-> ${target.name}`);

  try {
    await page.goto(target.url, { waitUntil: 'networkidle', timeout: 60000 });

    if (target.waitFor) {
      await page.waitForSelector(target.waitFor, { timeout: 15000 }).catch(() => {});
    }

    await page.waitForTimeout(2000);

    if (target.afterLoad) {
      await target.afterLoad(page);
    }

    const filePath = path.join(OUT_DIR, `${target.name}.png`);
    await page.screenshot({ path: filePath, fullPage: false });
    console.log(`   saved ${filePath}`);
  } catch (error) {
    console.error(`   failed: ${error.message}`);
  } finally {
    await page.close();
  }
}

async function runCapture() {
  if (!fs.existsSync(STATE_FILE)) {
    console.error(`\n${STATE_FILE} not found. Run login mode first:`);
    console.error('  npm run screenshots:login\n');
    process.exit(1);
  }

  fs.mkdirSync(OUT_DIR, { recursive: true });

  console.log('\n=== CAPTURE MODE ===');
  const browser = await chromium.launch({ headless: HEADLESS });
  const context = await browser.newContext({
    storageState: STATE_FILE,
    viewport: { width: 1440, height: 900 },
    deviceScaleFactor: 2,
  });

  for (const target of TARGETS) {
    await captureTarget(context, target);
  }

  await browser.close();
  console.log(`\nAll done. Screenshots saved in ${OUT_DIR}`);
}

(async () => {
  if (LOGIN_MODE) {
    await runLogin();
  } else {
    await runCapture();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
