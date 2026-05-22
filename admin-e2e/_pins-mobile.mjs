import { chromium, devices } from 'playwright';

const browser = await chromium.launch();
const iphone = devices['iPhone 13'];
const ctx = await browser.newContext({ ...iphone });
const page = await ctx.newPage();

await page.goto('https://pins.kr', { waitUntil: 'networkidle', timeout: 30000 });

// 1) 최상단 (햄버거 없는지)
await page.screenshot({ path: '/tmp/pins-mobile-shots/01-top.png' });

// 2) 각 섹션 스크롤 캡처
const sections = ['features', 'sports', 'howto', 'tiers', 'pricing', 'safety', 'ranking', 'cta'];
for (const id of sections) {
  const el = await page.$('#' + id);
  if (!el) { console.log('SKIP', id); continue; }
  await el.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  await page.screenshot({ path: `/tmp/pins-mobile-shots/02-${id}.png` });
}

// 3) 전체 페이지 (긴 풀샷)
await page.screenshot({ path: '/tmp/pins-mobile-shots/03-fullpage.png', fullPage: true });

// 검증: 햄버거가 실제로 안 보이는지
const hamburger = await page.$('.hamburger');
const visible = hamburger ? await hamburger.isVisible() : false;
console.log('hamburger visible:', visible);

// 콘솔 에러 수집
const errors = [];
page.on('pageerror', e => errors.push(e.message));
await page.waitForTimeout(500);
console.log('page errors:', errors);

await browser.close();
console.log('DONE');
