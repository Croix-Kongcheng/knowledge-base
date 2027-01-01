import { test, expect } from './fixtures/backend';
import type { Page } from '@playwright/test';

async function seed(page: Page, baseURL: string) {
  expect((await page.request.post(`${baseURL}/api/auth/register`, { data: { name: '批注验收', email: 'annotations@isolated.test', password: 'Annotations-browser-2026!' } })).status()).toBe(201);
  expect((await page.request.post(`${baseURL}/api/notes`, { data: { note: { id: 'annotation-browser', title: '阅读与批注', path: '阅读/阅读与批注.md', content: '# 阅读与批注\n\n前言。这是一段**值得保留的观点**，也可以变成实践笔记。\n\n## 第二节\n\n第二段文字，用来测试彩色下划线和便签。', tags: [] } } })).status()).toBe(201);
  await page.goto(`${baseURL}/#note/annotation-browser`);
  await expect(page.locator('.kr-markdown')).toContainText('值得保留的观点');
}
async function select(page: Page, quote: string) {
  await page.locator('.kr-markdown').evaluate((root, text) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); let node;
    while ((node = walker.nextNode())) {
      const at = node.textContent?.indexOf(text) ?? -1;
      if (at >= 0) { const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + text.length); window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range); root.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); return; }
    }
    throw new Error(`No selectable text: ${text}`);
  }, quote);
  await expect(page.getByRole('dialog', { name: '添加批注' })).toBeVisible();
}

test('annotation popups dismiss on outside clicks, keep controls usable and allow a fresh selection', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  await select(page, '第二段文字');
  let popup = page.getByRole('dialog', { name: '添加批注' });
  await popup.getByRole('button', { name: '紫色', exact: true }).click();
  await popup.getByLabel('便签内容').fill('未保存的阅读心得');
  await expect(popup).toBeVisible();
  await page.locator('.kr-markdown p').first().click();
  await expect(popup).toBeHidden();
  expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('');

  const selectionBox = await page.locator('.kr-markdown p').last().evaluate(element => {
    const range = document.createRange(); range.setStart(element.firstChild!, 0); range.setEnd(element.firstChild!, 5);
    const rect = range.getBoundingClientRect();
    return { left: rect.left, right: rect.right, y: rect.y + rect.height / 2 };
  });
  await page.mouse.move(selectionBox.left + 1, selectionBox.y);
  await page.mouse.down();
  await page.mouse.move(selectionBox.right - 1, selectionBox.y, { steps: 8 });
  await page.mouse.up();
  popup = page.getByRole('dialog', { name: '添加批注' });
  await expect(popup).toBeVisible();
  await popup.getByLabel('便签内容').fill('保存后的阅读心得');
  await popup.getByRole('button', { name: '保存批注', exact: true }).click();
  await page.getByRole('button', { name: /我的批注/ }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(1);
  await page.locator('.annotation-card').click();
  const edit = page.getByRole('dialog', { name: '编辑批注' });
  await edit.getByLabel('便签内容').fill('不应自动保存');
  await page.locator('.kr-markdown p').first().click();
  await expect(edit).toBeHidden();
  await expect(page.locator('.annotation-card')).toContainText('保存后的阅读心得');

  await select(page, '第二段文字');
  await page.getByRole('button', { name: 'AI 知识库管理员', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '添加批注' })).toBeHidden();
  await expect(page.getByRole('complementary', { name: 'AI 知识库管理员' })).toBeVisible();
});

test('AI panel width follows dragging, persists and adapts to smaller screens', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  const toggle = page.getByRole('button', { name: 'AI 知识库管理员', exact: true });
  await toggle.click();
  const panel = page.getByRole('complementary', { name: 'AI 知识库管理员' });
  const handle = panel.getByRole('separator', { name: '调整 AI 对话宽度' });
  await expect(panel).toHaveCSS('width', '380px');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 170, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(panel).toHaveCSS('width', '550px');
  await expect(page.locator('.workspace-main')).toHaveCSS('margin-right', '550px');
  await expect(page.locator('body')).not.toHaveClass(/resizing-assistant/);
  await panel.getByRole('button', { name: '关闭 AI 对话' }).click();
  await toggle.click();
  await expect(panel).toHaveCSS('width', '550px');
  await page.reload();
  await toggle.click();
  await expect(panel).toHaveCSS('width', '550px');

  await page.setViewportSize({ width: 1150, height: 900 });
  await expect(panel).toHaveCSS('width', '502px');
  await page.setViewportSize({ width: 1200, height: 900 });
  await expect(panel).toHaveCSS('width', '550px');
  await handle.focus();
  await page.keyboard.press('End');
  await expect(handle).toHaveAttribute('aria-valuenow', '552');
  await page.keyboard.press('Home');
  await expect(panel).toHaveCSS('width', '320px');
  await page.keyboard.press('ArrowLeft');
  await expect(panel).toHaveCSS('width', '336px');
  await handle.dblclick();
  await expect(panel).toHaveCSS('width', '380px');
  await handle.focus();
  await page.keyboard.press('End');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(panel).toHaveCSS('width', '390px');
  await expect(handle).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1100 });
  await expect(panel).toHaveCSS('width', '552px');
});

test('highlights, underlines and sticky notes persist, reanchor after edits, support deletion and stay private', async ({ page, browser, backend }) => {
  await seed(page, backend.baseURL);
  await select(page, '值得保留的观点');
  let popup = page.getByRole('dialog', { name: '添加批注' });
  await popup.getByRole('button', { name: '绿色', exact: true }).click();
  await popup.getByLabel('便签内容').fill('可以在研究中实践');
  await popup.getByRole('button', { name: '保存批注', exact: true }).click();
  await expect(popup).toBeHidden();
  await page.getByRole('button', { name: /我的批注/ }).click();
  await expect(page.locator('.annotation-card')).toContainText('可以在研究中实践');
  await expect.poll(() => page.evaluate(() => [...(CSS as unknown as { highlights: Map<string, unknown> }).highlights.keys()].filter(key => key.includes('highlight-green')).length)).toBe(1);
  await select(page, '第二段文字');
  popup = page.getByRole('dialog', { name: '添加批注' });
  await popup.getByRole('button', { name: '下划线', exact: true }).click();
  await popup.getByRole('button', { name: '蓝色', exact: true }).click();
  await popup.getByRole('button', { name: '保存批注', exact: true }).click();
  await select(page, '实践笔记');
  popup = page.getByRole('dialog', { name: '添加批注' });
  await popup.getByRole('button', { name: '便签', exact: true }).click();
  await popup.getByLabel('便签内容').fill('便签：安排一次实验');
  await popup.getByRole('button', { name: '保存批注', exact: true }).click();
  await page.reload();
  await page.getByRole('button', { name: /我的批注/ }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(3);
  const getNote = await page.request.get(`${backend.baseURL}/api/notes/annotation-browser`); const { note } = await getNote.json();
  expect((await page.request.patch(`${backend.baseURL}/api/notes/annotation-browser`, { data: { note: { content: `新增的引言\n\n${note.content}` }, revision: note.revision } })).status()).toBe(200);
  await page.reload();
  await page.getByRole('button', { name: /我的批注/ }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(3);
  await expect(page.locator('.annotation-list')).not.toContainText('暂未定位');
  await expect.poll(() => page.evaluate(() => [...(CSS as unknown as { highlights: Map<string, unknown> }).highlights.keys()].filter(key => key.includes('underline-blue')).length)).toBe(1);
  await page.locator('.annotation-card').filter({ hasText: '可以在研究中实践' }).click();
  popup = page.getByRole('dialog', { name: '编辑批注' });
  await popup.getByLabel('便签内容').fill('更新后的阅读心得');
  await popup.getByRole('button', { name: '保存批注', exact: true }).click();
  await expect(page.locator('.annotation-list')).toContainText('更新后的阅读心得');
  await page.locator('.annotation-card').filter({ hasText: '更新后的阅读心得' }).click();
  await page.getByRole('dialog', { name: '编辑批注' }).getByRole('button', { name: '删除', exact: true }).click();
  await expect(page.locator('.annotation-card')).toHaveCount(2);
  const context = await browser.newContext(); const other = await context.newPage();
  await other.request.post(`${backend.baseURL}/api/auth/register`, { data: { name: '另一个读者', email: 'other-annotations@isolated.test', password: 'Other-annotations-2026!' } });
  await other.goto(`${backend.baseURL}/#note/annotation-browser`);
  await other.getByRole('button', { name: /我的批注/ }).click();
  await expect(other.locator('.annotation-card')).toHaveCount(0);
  await context.close();
});

test('text anchoring handles markup, duplicates, changed text and independent split ranges', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  const result = await page.evaluate(async () => {
    const module = await import('http://127.0.0.1:5174/src/lib/annotations.ts');
    const root = document.createElement('div'); root.innerHTML = '<p>前缀<strong>核心</strong>观点后缀</p><p>不同前缀核心观点其他后缀</p>'; document.body.append(root);
    const range = document.createRange(); range.setStart(root.querySelector('strong')!.firstChild!, 0); range.setEnd(root.querySelector('p')!.lastChild!, 2);
    const anchor = module.captureAnchor(root, range)!;
    const before = module.resolveAnchor(root, anchor)?.toString();
    root.prepend(document.createTextNode('新插入引言'));
    const after = module.resolveAnchor(root, anchor)?.toString();
    root.querySelector('strong')!.textContent = '完全改写';
    // The remaining identical quote has conflicting context and must not be
    // mistaken for the removed original selection.
    const missing = module.resolveAnchor(root, { ...anchor, quote: '不存在的原文' });
    root.remove(); return { quote: anchor.quote, before, after, missing: missing === null };
  });
  expect(result).toEqual({ quote: '核心观点', before: '核心观点', after: '核心观点', missing: true });
});

test('right-side AI chat streams, exposes memory and undo, preserves memory on new chats and fits mobile', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  const state = { configured: true, model: 'deepseek-flash', busy: false, messages: [] as { id: string; role: string; content: string; createdAt: string }[], memory: [{ key: '标题偏好', content: '简洁中文', updatedAt: '2026-10-29' }], actions: [] as { id: string; label: string; createdAt: string; undoneAt: string | null }[] };
  await page.route('**/api/assistant**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/chat')) {
      const message = route.request().postDataJSON();
      expect(message.noteId).toBe('annotation-browser');
      const user = { id: 'chat-user', role: 'user', content: message.message, createdAt: new Date().toISOString() };
      const assistant = { id: 'chat-assistant', role: 'assistant', content: String.raw`已查看当前笔记，可以先按研究主题整理。采样点 $q_{\mathrm{rand}}$，步长 $\eta$。`, createdAt: new Date().toISOString() };
      const action = { id: 'chat-action', label: '修改笔记：阅读与批注', createdAt: new Date().toISOString(), undoneAt: null };
      state.messages = [user, assistant]; state.actions = [action];
      const events = [['user', user], ['delta', { content: assistant.content }], ['action', action], ['message', assistant], ['done', { changed: true, memory: state.memory, actions: state.actions }]];
      return route.fulfill({ status: 200, contentType: 'text/event-stream', body: events.map(([kind, value]) => `event: ${kind}\ndata: ${JSON.stringify(value)}\n\n`).join('') });
    }
    if (url.pathname.endsWith('/undo')) state.actions[0].undoneAt = new Date().toISOString();
    if (url.pathname.endsWith('/messages')) state.messages = [];
    if (url.pathname.endsWith('/memory') && route.request().method() === 'DELETE') state.memory = [];
    return route.fulfill({ json: state });
  });
  await page.getByRole('button', { name: 'AI 知识库管理员', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'AI 知识库管理员' });
  await expect(panel).toBeVisible();
  await panel.getByLabel('给 AI 管理员发送消息').fill('整理这篇笔记');
  await panel.getByRole('button', { name: '发送', exact: true }).click();
  await expect(panel.getByLabel('AI 对话记录')).toContainText('已查看当前笔记');
  await expect(panel.locator('.assistant-message.assistant .katex')).toHaveCount(2);
  await panel.getByRole('button', { name: '操作记录', exact: true }).click();
  await panel.getByRole('button', { name: '撤销', exact: true }).click();
  await expect(panel.getByRole('button', { name: '已撤销' })).toBeDisabled();
  await panel.getByRole('button', { name: /记忆/ }).click();
  await expect(panel).toContainText('简洁中文');
  await panel.getByRole('button', { name: '对话', exact: true }).click();
  await panel.getByRole('button', { name: '新对话', exact: true }).click();
  await expect(panel).toContainText('你好，我是知知');
  await panel.getByRole('button', { name: /记忆/ }).click();
  await expect(panel).toContainText('简洁中文');
  await panel.getByRole('button', { name: '忘记 标题偏好' }).click();
  await expect(panel).toContainText('还没有长期记忆');
  await page.setViewportSize({ width: 390, height: 844 });
  const box = await panel.boundingBox(); expect(box!.width).toBeLessThanOrEqual(390); expect(box!.x).toBeGreaterThanOrEqual(0);
  await panel.getByRole('button', { name: '关闭 AI 对话' }).click();
  await expect(panel).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('split readers keep separate highlights and detached quotes remain readable after removal', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  const first = (await (await page.request.get(`${backend.baseURL}/api/notes/annotation-browser`)).json()).note;
  await page.request.post(`${backend.baseURL}/api/notes`, { data: { note: { id: 'annotation-related', title: '批注关联笔记', path: '阅读/批注关联笔记.md', content: '# 批注关联笔记\n\n关联页面的重要结论。', tags: [] } } });
  await page.request.patch(`${backend.baseURL}/api/notes/annotation-browser`, { data: { note: { content: `${first.content}\n\n[[批注关联笔记]]` }, revision: first.revision } });
  await page.reload();
  await select(page, '值得保留的观点');
  await page.getByRole('dialog', { name: '添加批注' }).getByRole('button', { name: '保存批注', exact: true }).click();
  await page.getByRole('link', { name: '批注关联笔记', exact: true }).click({ button: 'right' });
  const related = page.getByRole('region', { name: '关联笔记阅读区', exact: true });
  await expect(related.locator('.kr-markdown')).toContainText('关联页面的重要结论');
  await related.locator('.kr-markdown').evaluate(root => {
    const node = root.querySelector('p')!.firstChild!; const range = document.createRange(); range.selectNodeContents(node);
    window.getSelection()?.removeAllRanges(); window.getSelection()?.addRange(range); root.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
  });
  const popup = page.getByRole('dialog', { name: '添加批注' });
  await expect(popup).toBeVisible();
  await popup.getByRole('button', { name: '紫色', exact: true }).click();
  await popup.getByRole('button', { name: '保存批注', exact: true }).click();
  await expect.poll(() => page.evaluate(() => [...(CSS as unknown as { highlights: Map<string, unknown> }).highlights.keys()].length)).toBe(2);
  await page.getByRole('button', { name: '关闭右侧阅读', exact: true }).click();
  await expect.poll(() => page.evaluate(() => [...(CSS as unknown as { highlights: Map<string, unknown> }).highlights.keys()].length)).toBe(1);
  const current = (await (await page.request.get(`${backend.baseURL}/api/notes/annotation-browser`)).json()).note;
  await page.request.patch(`${backend.baseURL}/api/notes/annotation-browser`, { data: { note: { content: current.content.replace('值得保留的观点', '已经彻底改写') }, revision: current.revision } });
  await page.reload();
  await page.getByRole('button', { name: /我的批注/ }).click();
  await expect(page.locator('.annotation-card')).toContainText('值得保留的观点');
  await expect(page.locator('.annotation-card')).toContainText('暂未定位');
  await expect.poll(() => page.evaluate(() => [...(CSS as unknown as { highlights: Map<string, unknown> }).highlights.keys()].length)).toBe(0);
});


test('AI history renders inline and display math, preserves code and contains long formulas on mobile', async ({ page, backend }) => {
  await seed(page, backend.baseURL);
  const content = [
    String.raw`采样 $q_{\mathrm{rand}}$，找近点 $q_{\mathrm{near}}$，步长 $\eta$。`,
    '$$',
    String.raw`\frac{1}{2}+\sum_{i=1}^{n}x_i+\underbrace{a+b+c+d+e+f+g+h+i+j+k+l+m+n+o+p}_{\text{一段较长的公式}}`,
    '$$',
    '源码示例：`' + String.raw`$q_{\mathrm{rand}}$` + '`',
    '```latex\n' + String.raw`$q_{\mathrm{near}}\to q_{\mathrm{new}}$` + '\n```',
  ].join('\n\n');
  await page.route('**/api/assistant', route => route.fulfill({ json: {
    configured: true, model: 'deepseek-flash', busy: false,
    messages: [{ id: 'math-history', role: 'assistant', content, createdAt: new Date().toISOString() }], memory: [], actions: [],
  } }));
  await page.getByRole('button', { name: 'AI 知识库管理员', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'AI 知识库管理员' });
  await expect(panel.locator('.katex')).toHaveCount(4);
  await expect(panel.locator('.katex-display')).toHaveCount(1);
  await expect(panel.locator('.katex-error')).toHaveCount(0);
  await expect(panel.locator('code').first()).toHaveText(String.raw`$q_{\mathrm{rand}}$`);
  await expect(panel.locator('pre code')).toContainText(String.raw`$q_{\mathrm{near}}\to q_{\mathrm{new}}$`);
  await expect(panel.locator('.katex annotation').first()).toHaveText(String.raw`q_{\mathrm{rand}}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect.poll(() => panel.locator('.katex-display').evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await panel.locator('.assistant-conversation').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});
