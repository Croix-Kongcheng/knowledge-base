import type { Page } from '@playwright/test';
import { test, expect } from './fixtures/backend';

const reader = (page: Page) => page.getByRole('region', { name: '知识库阅读区', exact: true });

async function register(page: Page, baseURL: string) {
  const response = await page.request.post(`${baseURL}/api/auth/register`, {
    data: { name: '排版验收作者', email: 'markdown-rendering@isolated.test', password: 'Markdown-isolated-2026!' },
  });
  expect(response.status()).toBe(201);
}

async function createNote(page: Page, baseURL: string, note: { id: string; title: string; path: string; content: string }) {
  const response = await page.request.post(`${baseURL}/api/notes`, { data: { note } });
  expect(response.status()).toBe(201);
}

test('existing Obsidian links navigate to notes and headings, survive refresh and browser history, and leave saved Markdown intact', async ({ page, backend }) => {
  await register(page, backend.baseURL);
  const current = { id: 'render-links-entry', title: '阅读入口', path: '专题/01.入口.md', content: [
    '# 阅读入口',
    '[[科研/论文精读/02.方法 (修订)#目标章节|巡检频次与路径连接]]',
    '[相对路径](../科研/论文精读/02.方法%20(修订).md)',
    '[[#本节标题|回到本节]]',
    '[[未导入的笔记|未导入的内容]]',
    '`[[代码示例]]`',
    '## 本节标题',
    '本节正文。',
  ].join('\n\n') };
  const target = { id: 'render-links-target', title: '方法与约束', path: '科研/论文精读/02.方法 (修订).md', content: [
    '# 方法与约束',
    ...Array.from({ length: 36 }, (_, index) => `这是第 ${index + 1} 段说明，用于验证跨笔记标题定位。`),
    '#### 目标章节',
    '定位到这里。',
  ].join('\n\n') };
  await createNote(page, backend.baseURL, current);
  await createNote(page, backend.baseURL, target);
  await page.goto(`${backend.baseURL}/#note/${current.id}`);
  const document = reader(page).locator('.kr-markdown');
  const linked = document.getByRole('link', { name: '巡检频次与路径连接', exact: true });
  await expect(linked).toHaveAttribute('href', `#note/${target.id}#${encodeURIComponent('目标章节')}`);
  await expect(document.getByRole('link', { name: '未导入的内容', exact: true })).toHaveCount(0);
  await expect(document).toContainText('未导入的内容');
  await expect(document.locator('code')).toHaveText('[[代码示例]]');
  await linked.click();
  const heading = reader(page).getByRole('heading', { name: '目标章节', level: 4, exact: true });
  await expect(heading).toBeVisible();
  await expect(page.getByRole('region', { name: '关联笔记阅读区', exact: true })).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`#note/${target.id}#`));
  await expect.poll(async () => (await heading.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(0);
  await expect.poll(async () => (await heading.boundingBox())?.y ?? Infinity).toBeLessThan(900);
  await page.reload();
  await expect(heading).toBeVisible();
  await expect.poll(async () => (await heading.boundingBox())?.y ?? Infinity).toBeLessThan(900);
  await page.goBack();
  await expect(linked).toBeVisible();
  await document.getByRole('link', { name: '回到本节', exact: true }).click();
  await expect(reader(page).getByRole('heading', { name: '本节标题', exact: true })).toBeVisible();
  await document.getByRole('link', { name: '相对路径', exact: true }).click();
  await expect(reader(page).getByRole('heading', { name: target.title, level: 1, exact: true })).toBeVisible();
  await expect(page).toHaveURL(`${backend.baseURL}/#note/${target.id}`);
  const stored = await (await page.request.get(`${backend.baseURL}/api/notes/${current.id}`)).json();
  expect(stored.note.content).toBe(current.content);
});

test('Mermaid renders flowcharts and sequences in reading and editor preview, follows themes and preserves invalid source', async ({ page, backend }) => {
  await register(page, backend.baseURL);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const content = [
    '# 图表验收',
    '```mermaid\nflowchart TD\n  A[导入笔记] --> B{关联是否存在}\n  B -->|是| C[打开目标笔记]\n```',
    '```mermaid\nsequenceDiagram\n  participant U as 读者\n  participant K as 知识库\n  U->>K: 打开笔记\n  K-->>U: 显示内容\n```',
    '```javascript\nconst mermaid = "ordinary code";\n```',
    '```mermaid\nflowchart TD\n  A[缺少闭合括号\n```',
  ].join('\n\n');
  const note = { id: 'render-mermaid-note', title: '图表验收', path: '验收/图表验收.md', content };
  await createNote(page, backend.baseURL, note);
  await page.goto(`${backend.baseURL}/#note/${note.id}`);
  const diagrams = reader(page).locator('.markdown-mermaid');
  await expect(diagrams).toHaveCount(3);
  for (let index = 0; index < 2; index++) {
    await diagrams.nth(index).scrollIntoViewIfNeeded();
    await expect(diagrams.nth(index).locator('svg')).toBeVisible();
  }
  await expect(diagrams.first().locator('svg')).toContainText('导入笔记');
  await expect(diagrams.nth(1).locator('svg')).toContainText('显示内容');
  await expect(reader(page).locator('pre code.language-javascript')).toHaveText('const mermaid = "ordinary code";\n');
  await diagrams.nth(2).scrollIntoViewIfNeeded();
  await expect(diagrams.nth(2)).toContainText('图表暂时无法渲染');
  await diagrams.nth(2).getByText('查看 Mermaid 源码', { exact: true }).click();
  await expect(diagrams.nth(2).locator('pre code')).toHaveText('flowchart TD\n  A[缺少闭合括号');
  await expect(page.locator('body>div[id^="dzhiyu-mermaid-"]')).toHaveCount(0);

  await page.getByRole('button', { name: '切换主题', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /Obsidian 浅色/ }).click();
  await expect(diagrams.first()).toHaveAttribute('data-mermaid-theme', 'light');
  await diagrams.first().scrollIntoViewIfNeeded();
  await expect(diagrams.first().locator('svg')).toBeVisible();
  await expect(diagrams.first().locator('svg text').first()).toHaveCSS('fill', 'rgb(52, 52, 56)');
  await page.screenshot({ path: '/tmp/zhiyu-markdown-diagrams.png', fullPage: true });

  await reader(page).getByRole('button', { name: '编辑笔记', exact: true }).click();
  const editor = page.getByRole('region', { name: '编辑笔记', exact: true });
  await editor.getByRole('tab', { name: '预览', exact: true }).click();
  const preview = editor.locator('.ne-preview .markdown-mermaid');
  await expect(preview).toHaveCount(3);
  for (let index = 0; index < 2; index++) {
    await preview.nth(index).scrollIntoViewIfNeeded();
    await expect(preview.nth(index).locator('svg')).toBeVisible();
  }
  await editor.getByRole('tab', { name: '源码', exact: true }).click();
  await expect(editor.getByLabel('笔记内容', { exact: true })).toHaveValue(content);
  expect(errors).toEqual([]);
  const stored = await (await page.request.get(`${backend.baseURL}/api/notes/${note.id}`)).json();
  expect(stored.note.content).toBe(content);
});
