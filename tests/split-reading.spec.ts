import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/backend';

test.use({ viewport: { width: 1680, height: 1000 } });

const password = 'Isolated-split-reading-2026!';
const left = (page: Page) => page.getByRole('region', { name: '知识库阅读区', exact: true });
const right = (page: Page) => page.getByRole('region', { name: '关联笔记阅读区', exact: true });
const paragraphs = (prefix: string, count: number) => Array.from({ length: count }, (_, index) => `${prefix}第 ${index + 1} 段：这是用来验证独立阅读滚动位置的实验说明，包含清晰的段落内容和研究记录。`);
const documents = [
  { id: 'split-alpha', title: '01.研究入口', path: '双栏验收/01.研究入口.md', content: [
    '# 01.研究入口',
    '[[02.方法说明|打开方法说明]]',
    '[[#共同章节|定位左栏章节]]',
    '[实验官网](https://split-external.invalid/research)',
    '[下载实验附件](data:application/pdf;base64,JVBERi0xLjQKJSVFT0YK)',
    ...paragraphs('入口', 45),
    '## 共同章节',
    '左栏独有的章节结尾。',
    ...paragraphs('入口后续', 8),
  ].join('\n\n') },
  { id: 'split-beta', title: '02.方法说明', path: '双栏验收/02.方法说明.md', content: [
    '# 02.方法说明',
    '[[03.实验结果|继续查看实验结果]]',
    '[[#共同章节|定位右栏章节]]',
    ...paragraphs('方法', 45),
    '## 共同章节',
    '右栏独有的章节结尾。',
    ...paragraphs('方法后续', 8),
  ].join('\n\n') },
  { id: 'split-gamma', title: '03.实验结果', path: '双栏验收/03.实验结果.md', content: [
    '# 03.实验结果', '第三篇笔记的独立实验结果。', ...paragraphs('实验', 30),
  ].join('\n\n') },
];

async function seed(page: Page, baseURL: string) {
  const registered = await page.request.post(`${baseURL}/api/auth/register`, { data: {
    name: '双栏阅读验收成员', email: 'split-reading@isolated.test', password,
  } });
  expect(registered.status()).toBe(201);
  const imported = await page.request.post(`${baseURL}/api/notes/import`, { data: {
    notes: documents.map(note => ({ ...note, category: '双栏验收', tags: [] })),
  } });
  expect(imported.status()).toBe(201);
  await page.goto(`${baseURL}/#note/${documents[0].id}`);
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toBeVisible();
}

// Locate the actual scroll ancestor rather than assuming the document or page
// owns scrolling. Single and split modes deliberately have different parents.
async function scrollState(region: Locator, top?: number) {
  return region.locator('.kr-document').evaluate((article, requestedTop) => {
    let scroll: HTMLElement | null = article as HTMLElement;
    while (scroll && !(scroll.scrollHeight > scroll.clientHeight + 2 && /auto|scroll/.test(getComputedStyle(scroll).overflowY))) scroll = scroll.parentElement;
    if (!scroll) {
      if (requestedTop !== undefined) window.scrollTo(0, requestedTop);
      return { top: window.scrollY, height: innerHeight, total: document.documentElement.scrollHeight, className: 'window' };
    }
    if (requestedTop !== undefined) scroll.scrollTop = requestedTop;
    return { top: scroll.scrollTop, height: scroll.clientHeight, total: scroll.scrollHeight, className: scroll.className };
  }, top);
}

async function settledScrollTop(region: Locator) {
  let lastTop = -1;
  let settled = 0;
  await expect.poll(async () => {
    const top = (await scrollState(region)).top;
    settled = Math.abs(top - lastTop) < 1 ? settled + 1 : 0;
    lastTop = top;
    return settled;
  }, { intervals: [100], timeout: 5_000 }).toBeGreaterThanOrEqual(2);
  return lastTop;
}

async function activateAdmin(request: APIRequestContext, baseURL: string, dataDir: string) {
  const setup = JSON.parse(await readFile(path.join(dataDir, 'admin-setup.json'), 'utf8'));
  const response = await request.post(`${baseURL}/api/auth/activate-admin`, { data: { token: setup.token, password } });
  expect(response.status()).toBe(200);
}

async function readingStats(request: APIRequestContext, baseURL: string) {
  const response = await request.get(`${baseURL}/api/admin/reading`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function observeContextMenu(page: Page) {
  await page.evaluate(() => {
    const state = window as typeof window & { splitContextMenuPrevented?: boolean[] };
    state.splitContextMenuPrevented = [];
    document.addEventListener('contextmenu', event => state.splitContextMenuPrevented?.push(event.defaultPrevented));
  });
}

async function lastContextMenuPrevented(page: Page) {
  return page.evaluate(() => (window as typeof window & { splitContextMenuPrevented?: boolean[] }).splitContextMenuPrevented?.at(-1));
}

test('left click navigates normally; right click opens two independently scrolling columns with refresh/history and close restoration', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  await left(page).getByRole('link', { name: '打开方法说明', exact: true }).click();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[1].title, exact: true })).toBeVisible();
  await expect(right(page)).toHaveCount(0);
  await expect(page).toHaveURL(`${backend.baseURL}/#note/${documents[1].id}`);
  await page.goBack();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toBeVisible();
  await observeContextMenu(page);
  await left(page).getByRole('link', { name: '打开方法说明', exact: true }).click({ button: 'right' });
  await expect.poll(() => lastContextMenuPrevented(page)).toBe(true);
  await expect(right(page).getByRole('heading', { level: 1, name: documents[1].title, exact: true })).toBeVisible();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toHaveCount(1);
  await expect(page).toHaveURL(`${backend.baseURL}/#note/${documents[0].id}?related=${documents[1].id}`);
  await page.reload();
  await expect(right(page).getByRole('heading', { level: 1, name: documents[1].title, exact: true })).toBeVisible();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toBeVisible();
  await page.goBack();
  await expect(right(page)).toHaveCount(0);
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toBeVisible();
  await left(page).getByRole('link', { name: '打开方法说明', exact: true }).click({ button: 'right' });
  await expect(right(page).getByRole('heading', { level: 1, name: documents[1].title, exact: true })).toBeVisible();
  const leftBounds = (await left(page).boundingBox())!;
  const rightBounds = (await right(page).boundingBox())!;
  expect(leftBounds.width).toBeGreaterThan(350);
  expect(rightBounds.width).toBeGreaterThan(350);
  expect(rightBounds.x).toBeGreaterThanOrEqual(leftBounds.x + leftBounds.width - 1);
  expect(Math.abs(leftBounds.y - rightBounds.y)).toBeLessThan(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: '/tmp/zhiyu-split-reading-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(left(page)).toBeVisible();
  await expect(right(page)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: '/tmp/zhiyu-split-reading-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1680, height: 1000 });

  // A second link changes the related column, while A stays mounted on the left.
  await right(page).getByRole('link', { name: '继续查看实验结果', exact: true }).click({ button: 'right' });
  await expect(right(page).getByRole('heading', { level: 1, name: documents[2].title, exact: true })).toBeVisible();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toHaveCount(1);
  await expect(page.getByRole('region', { name: /阅读区$/, exact: false })).toHaveCount(2);

  await scrollState(left(page), 780);
  const leftBefore = await scrollState(left(page));
  const rightBefore = await scrollState(right(page));
  const canvas = (await page.locator('.reader-pane-related').boundingBox())!;
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.mouse.wheel(0, 420);
  await expect.poll(async () => (await scrollState(right(page))).top).toBeGreaterThan(rightBefore.top + 200);
  expect(Math.abs((await scrollState(left(page))).top - leftBefore.top)).toBeLessThan(3);
  await right(page).getByRole('button', { name: '关闭右侧阅读', exact: true }).click();
  await expect(right(page)).toHaveCount(0);
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toHaveCount(1);
  expect(Math.abs((await scrollState(left(page))).top - leftBefore.top)).toBeLessThan(3);
  await page.screenshot({ path: '/tmp/zhiyu-split-reading-restored.png', fullPage: true });
  const stored = await (await page.request.get(`${backend.baseURL}/api/notes/${documents[0].id}`)).json();
  expect(stored.note.content).toBe(documents[0].content);
});

test('same-note headings stay inside their own column, while external links and attachments do not open another reader', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  await observeContextMenu(page);
  await page.context().route('https://split-external.invalid/**', route => route.fulfill({ contentType: 'text/html', body: '<p>Isolated external page</p>' }));
  await left(page).getByRole('link', { name: '实验官网', exact: true }).click({ button: 'right' });
  await expect.poll(() => lastContextMenuPrevented(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(right(page)).toHaveCount(0);
  const popupPromise = page.waitForEvent('popup');
  await left(page).getByRole('link', { name: '实验官网', exact: true }).click();
  const popup = await popupPromise;
  await expect(popup).toHaveURL('https://split-external.invalid/research');
  await popup.close();
  await page.bringToFront();
  await expect(right(page)).toHaveCount(0);
  await left(page).getByRole('link', { name: '下载实验附件', exact: true }).click({ button: 'right' });
  await expect.poll(() => lastContextMenuPrevented(page)).toBe(false);
  await page.keyboard.press('Escape');
  await expect(right(page)).toHaveCount(0);
  const downloaded = page.waitForEvent('download');
  await left(page).getByRole('link', { name: '下载实验附件', exact: true }).click();
  await downloaded;
  await expect(right(page)).toHaveCount(0);

  await left(page).getByRole('link', { name: '打开方法说明', exact: true }).click({ button: 'right' });
  await expect(right(page)).toBeVisible();
  const untouchedLeft = (await scrollState(left(page))).top;
  await right(page).getByRole('link', { name: '定位右栏章节', exact: true }).click();
  const rightHeading = right(page).getByRole('heading', { name: '共同章节', exact: true });
  await expect(rightHeading).toBeInViewport();
  await expect.poll(async () => (await scrollState(right(page))).top).toBeGreaterThan(1000);
  expect(Math.abs((await scrollState(left(page))).top - untouchedLeft)).toBeLessThan(3);
  // The same heading title and source slug exist in both notes. Document-wide
  // getElementById would incorrectly scroll the left note in this situation.
  const untouchedRight = await settledScrollTop(right(page));
  await left(page).getByRole('link', { name: '定位左栏章节', exact: true }).click();
  await expect(left(page).getByRole('heading', { name: '共同章节', exact: true })).toBeInViewport();
  await expect.poll(async () => (await scrollState(left(page))).top).toBeGreaterThan(1000);
  expect(Math.abs((await scrollState(right(page))).top - untouchedRight)).toBeLessThan(3);
  expect(await page.locator('[id]').evaluateAll(elements => {
    const ids = elements.map(element => element.id).filter(id => id.startsWith('kr-'));
    return ids.length === new Set(ids).size;
  })).toBe(true);
  await page.screenshot({ path: '/tmp/zhiyu-split-reading-headings.png', fullPage: true });

  // An ordinary click replaces its own column even after a split exists.
  await right(page).getByRole('link', { name: '继续查看实验结果', exact: true }).click();
  await expect(right(page).getByRole('heading', { level: 1, name: documents[2].title, exact: true })).toBeVisible();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true })).toHaveCount(1);
  await left(page).getByRole('link', { name: '打开方法说明', exact: true }).click();
  await expect(left(page).getByRole('heading', { level: 1, name: documents[1].title, exact: true })).toBeVisible();
  await expect(right(page).getByRole('heading', { level: 1, name: documents[2].title, exact: true })).toHaveCount(1);
  await expect(page.getByRole('region', { name: /阅读区$/, exact: false })).toHaveCount(2);
});

test('only the active column qualifies for reading time and pointer or keyboard changes stop the previous note without duplicate sessions', async ({ page, browser, backend }) => {
  test.setTimeout(120_000);
  const admin = await browser.newContext();
  const starts: { sessionId: string; noteId: string }[] = [];
  const stops: { sessionId: string; elapsedMs: number }[] = [];
  page.on('request', request => {
    const pathname = new URL(request.url()).pathname;
    if (pathname === '/api/reading/start') starts.push(request.postDataJSON());
    if (pathname === '/api/reading/stop') stops.push(request.postDataJSON());
  });
  try {
    await seed(page, backend.baseURL);
    await activateAdmin(admin.request, backend.baseURL, backend.dataDir);
    await page.bringToFront();
    await expect.poll(() => starts.some(session => session.noteId === documents[0].id)).toBe(true);
    await page.waitForTimeout(6_000);
    expect((await readingStats(admin.request, backend.baseURL)).summary.totalMs).toBe(0);
    await left(page).getByRole('link', { name: '打开方法说明', exact: true }).click({ button: 'right' });
    await expect(right(page)).toBeVisible();
    await expect.poll(() => starts.at(-1)?.noteId).toBe(documents[1].id);
    const betaSession = starts.at(-1)!;
    await expect.poll(async () => {
      const stats = await readingStats(admin.request, backend.baseURL);
      return stats.records.find((record: { noteId: string }) => record.noteId === documents[1].id)?.totalMs || 0;
    }, { timeout: 25_000 }).toBeGreaterThan(0);
    const activeStats = await readingStats(admin.request, backend.baseURL);
    expect(activeStats.records).toHaveLength(1);
    expect(activeStats.records[0].noteId).toBe(documents[1].id);

    await left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true }).click();
    await expect.poll(() => starts.at(-1)?.noteId).toBe(documents[0].id);
    await expect.poll(() => stops.some(session => session.sessionId === betaSession.sessionId)).toBe(true);
    const countOnLeft = starts.length;
    await left(page).getByRole('heading', { level: 1, name: documents[0].title, exact: true }).click();
    await page.waitForTimeout(500);
    expect(starts.length).toBe(countOnLeft);

    // Programmatic focus exercises the same focusin path as keyboard tabbing,
    // without depending on the number of sidebar controls in the tab order.
    await right(page).getByRole('link', { name: '定位右栏章节', exact: true }).focus();
    await expect.poll(() => starts.at(-1)?.noteId).toBe(documents[1].id);
    const renewedBeta = starts.at(-1)!;
    expect(renewedBeta.sessionId).not.toBe(betaSession.sessionId);
    const countOnRight = starts.length;
    await right(page).getByRole('link', { name: '继续查看实验结果', exact: true }).focus();
    await page.waitForTimeout(500);
    expect(starts.length).toBe(countOnRight);
    await right(page).getByRole('button', { name: '关闭右侧阅读', exact: true }).click();
    await expect.poll(() => starts.at(-1)?.noteId).toBe(documents[0].id);
    await expect.poll(() => stops.some(session => session.sessionId === renewedBeta.sessionId)).toBe(true);
    const finalStats = await readingStats(admin.request, backend.baseURL);
    expect(finalStats.records).toHaveLength(1);
    expect(finalStats.records[0].noteId).toBe(documents[1].id);
    expect(stops.filter(session => starts.some(start => start.sessionId === session.sessionId && start.noteId === documents[0].id)).every(session => session.elapsedMs < 10_000)).toBe(true);
  } finally { await admin.close(); }
});
