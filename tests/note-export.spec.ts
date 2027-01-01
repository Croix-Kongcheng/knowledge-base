import { readFile, writeFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/backend';

const title = '导出与离线阅读';
const noteId = 'note-export-example';
const reader = (page: Page) => page.getByRole('region', { name: '知识库阅读区', exact: true });

async function seed(page: Page, baseURL: string, content: string) {
  expect((await page.request.post(`${baseURL}/api/auth/register`, { data: { name: '导出验收', email: 'note-export@isolated.test', password: 'Export-isolated-2026!' } })).status()).toBe(201);
  expect((await page.request.post(`${baseURL}/api/notes`, { data: { note: { id: noteId, title, path: `阅读/${title}.md`, content, tags: ['离线阅读'] } } })).status()).toBe(201);
  await page.goto(`${baseURL}/#note/${noteId}`);
  await expect(reader(page).locator('.kr-title')).toHaveText(title);
}

test('Markdown downloads preserve Chinese source and export menus dismiss and support keyboard use', async ({ page, backend }) => {
  const content = `---\ntags: [离线阅读]\n---\n\n# ${title}\n\n保留**中文正文**、$x^2$ 和 [[关联笔记]]。\n\n\`\`\`python\nprint("你好")\n\`\`\`\n`;
  await seed(page, backend.baseURL, content);
  const button = reader(page).getByRole('button', { name: '导出笔记', exact: true });
  await button.click();
  await expect(page.getByRole('menu', { name: '导出格式' })).toBeVisible();
  await reader(page).locator('.kr-title').click();
  await expect(page.getByRole('menu', { name: '导出格式' })).toBeHidden();
  await button.focus(); await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: /Markdown/ })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: /PDF/ })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(button).toBeFocused();
  await button.click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Markdown/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`${title}.md`);
  expect(await readFile((await file.path())!, 'utf8')).toBe(content);
  const stored = (await (await page.request.get(`${backend.baseURL}/api/notes/${noteId}`)).json()).note;
  expect(stored.content).toBe(content);
});

test('PDF print copies paginate complete content, render offscreen diagrams, preserve math and images, and omit private UI', async ({ page, context, backend }, testInfo) => {
  await page.addInitScript(() => {
    window.print = () => { document.documentElement.dataset.printRequested = 'true'; };
    localStorage.setItem('zhiyu-theme-v1', 'obsidian');
  });
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/A8AAAAASUVORK5CYII=';
  const content = [`# ${title}`, '中文阅读重点。', '行内公式 $x^2$ 与完整分式：\n\n$$\\frac{1}{1+x_i^2}$$', `![导出图片](${image})`,
    '| 项目 | 结果 |\n| --- | --- |\n| 中文表格 | 保留排版 |', '```python\nprint("PDF 导出")\n```',
    ...Array.from({ length: 48 }, (_, index) => `第 ${index + 1} 段：长文导出应完整保留每一段内容，并自动分页。${'这是需要离线阅读的中文笔记。'.repeat(10)}${index === 23 ? '\n\n```mermaid\nflowchart TD\n  A[离屏图表] --> B[完整导出]\n```' : ''}`),
    '全文结束标记。'].join('\n\n');
  await seed(page, backend.baseURL, content);
  expect((await page.request.post(`${backend.baseURL}/api/notes/${noteId}/annotations`, { data: { kind: 'note', color: 'yellow', comment: '不应导出的个人批注', anchor: { quote: '中文阅读重点。', prefix: '', suffix: '', start: 0, end: 7 } } })).status()).toBe(201);
  await page.reload();
  await reader(page).getByRole('button', { name: /我的批注/ }).click();
  await expect(reader(page).locator('.annotation-card')).toContainText('不应导出的个人批注');
  const beforeTitle = await page.title();
  await reader(page).getByRole('button', { name: '导出笔记', exact: true }).click();
  await page.getByRole('menuitem', { name: /PDF/ }).click();
  const frame = page.frameLocator('.note-print-frame');
  await expect(frame.locator('html')).toHaveAttribute('data-print-requested', 'true', { timeout: 45_000 });
  await expect(frame.locator('.note-print-title')).toHaveText(title);
  await expect(frame.locator('.kr-markdown')).toContainText('全文结束标记。');
  await expect(frame.locator('.kr-markdown .katex')).toHaveCount(2);
  await expect(frame.locator('.markdown-mermaid svg')).toContainText('完整导出');
  await expect(frame.locator('pre code')).toContainText('print("PDF 导出")');
  await expect(frame.locator('body')).not.toContainText('不应导出的个人批注');
  await expect(frame.locator('.annotations,.kr-backlinks,.assistant-panel,.sidebar')).toHaveCount(0);
  expect(await frame.locator('img').evaluate((element: HTMLImageElement) => element.naturalWidth)).toBe(1);
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)');

  // Exercise Chromium's PDF renderer on the same prepared document, including
  // the browser's real font embedding and pagination rather than a screenshot.
  const printFrame = page.frames().find(candidate => candidate !== page.mainFrame())!;
  const exported = await printFrame.content();
  const preview = await context.newPage();
  await preview.goto(backend.baseURL);
  await preview.setContent(exported, { waitUntil: 'networkidle' });
  await preview.evaluate(() => document.fonts.ready);
  const pdf = await preview.pdf({ preferCSSPageSize: true, printBackground: true });
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(20_000);
  expect((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length).toBeGreaterThan(2);
  await writeFile(testInfo.outputPath('note-export-preview.pdf'), pdf);
  await preview.close();
  await page.locator<HTMLIFrameElement>('.note-print-frame').evaluate(element => element.contentWindow!.dispatchEvent(new Event('afterprint')));
  await expect(page.locator('.note-print-frame')).toHaveCount(0);
  await expect(page).toHaveTitle(beforeTitle);
});

test('each split pane exports its own note and read-only visitors can export on narrow screens', async ({ page, backend }) => {
  await seed(page, backend.baseURL, `# ${title}\n\n[[右侧导出笔记]]\n\n主笔记正文。`);
  expect((await page.request.post(`${backend.baseURL}/api/notes`, { data: { note: { id: 'export-related', title: '右侧导出笔记', path: '阅读/右侧导出笔记.md', content: '# 右侧导出笔记\n\n只导出右侧的内容。' } } })).status()).toBe(201);
  await page.reload();
  await reader(page).getByRole('link', { name: '右侧导出笔记', exact: true }).click({ button: 'right' });
  const related = page.getByRole('region', { name: '关联笔记阅读区', exact: true });
  await related.getByRole('button', { name: '导出笔记', exact: true }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('menuitem', { name: /Markdown/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('右侧导出笔记.md');
  expect(await readFile((await file.path())!, 'utf8')).toBe('# 右侧导出笔记\n\n只导出右侧的内容。');
  await page.request.post(`${backend.baseURL}/api/auth/logout`);
  await page.goto(`${backend.baseURL}/#note/${noteId}`);
  await page.getByRole('button', { name: '关闭账号窗口', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(reader(page).getByRole('button', { name: '编辑笔记', exact: true })).toHaveCount(0);
  await reader(page).getByRole('button', { name: '导出笔记', exact: true }).click();
  const menu = page.getByRole('menu', { name: '导出格式' });
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0); expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await expect(menu.getByRole('menuitem', { name: /Markdown/ })).toBeVisible();
});
