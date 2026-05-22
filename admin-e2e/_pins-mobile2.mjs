import { chromium, devices } from 'playwright';
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPhone 13'] });
const page = await ctx.newPage();
await page.goto('https://pins.kr', { waitUntil: 'networkidle', timeout: 30000 });
await page.waitForTimeout(2000); // hero fadeInUp(0.6+0.9s) 완료 대기
await page.screenshot({ path: '/tmp/pins-mobile-shots/04-top-settled.png' });

// howto 강제 reveal: scroll 후 충분 대기
await page.evaluate(() => document.getElementById('howto').scrollIntoView());
await page.waitForTimeout(1500);
await page.screenshot({ path: '/tmp/pins-mobile-shots/04-howto-settled.png' });

await page.evaluate(() => document.getElementById('tiers').scrollIntoView());
await page.waitForTimeout(1000);
await page.screenshot({ path: '/tmp/pins-mobile-shots/04-tiers-settled.png' });

await browser.close();
console.log('OK');
