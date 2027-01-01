import { expect, test } from '@playwright/test';

test.use({ baseURL: 'http://127.0.0.1:5174' });

test.beforeEach(async ({ page }) => {
  // Exercise the Markdown modules without contacting the real service.
  await page.route('**/api/**', route => {
    const fixtures: Record<string, unknown> = {
      '/api/session': { user: null, needsAdminSetup: false },
      '/api/notes/index': { notes: [], folders: [], totals: { notes: 0, attachments: 0, contentBytes: 0, attachmentBytes: 0 } },
      '/api/notes': { notes: [] }, '/api/members': { members: [] },
    };
    const key = new URL(route.request().url()).pathname;
    return route.fulfill({ status: key in fixtures ? 200 : 503, contentType: 'application/json', body: JSON.stringify(fixtures[key] || { error: 'Isolated renderer test' }) });
  });
  await page.goto('/');
});

test('rendering resolves existing Obsidian notes, aliases, relative paths, spaces, headings and attachment aliases without changing stored content', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const modulePath = '/src/lib/renderLinks.ts';
    const { prepareNoteMarkdown } = await import(modulePath);
    const note = (id: string, path: string) => ({ id, path, title: 'Heading differs from filename', content: '', category: '', tags: [], updatedAt: '', author: '', avatar: '', color: '' });
    const current = { ...note('入口', '专题/01.入口.md'), attachments: {
      '附件/图 (1).png': 'asset:existing-picture', '图 (1).png': 'asset:existing-picture',
      '附件/报告.pdf': 'asset:existing-report',
    } };
    const notes = [current, note('method/id', '专题/02.方法.md'), note('supplement', '资料/03.实验 (修订).md'), note('paper', '科研/论文精读/04.原文.md')];
    const original = [
      '[[02.方法|方法说明]]',
      '[[专题/02.方法.md#巡检频次|巡检频次与路径连接]]',
      '[[../资料/03.实验 (修订)]]',
      '[带空格](../资料/03.实验%20(修订).md)',
      '[带空格原文](../资料/03.实验 (修订).md)',
      '[[论文精读/04.原文|部分目录]]',
      '[[#本节 标题|当前章节]]', '[当前标题](#本节%20标题)',
      '[引用式链接][方法]\n\n[方法]: <02.方法.md> "标题不能丢"',
      '![[图 (1).png|300]]', '[附件](../附件/报告.pdf)',
      '[已转换](#note/method%2Fid#%E5%B7%A1%E6%A3%80)',
    ].join('\n\n');
    const prepared = prepareNoteMarkdown(original, current, notes);
    return { original, prepared, currentContent: current.content, unchangedInput: original === original.slice() };
  });
  expect(result.prepared).toContain('[方法说明](#note/method%2Fid)');
  expect(result.prepared).toContain('[巡检频次与路径连接](#note/method%2Fid#%E5%B7%A1%E6%A3%80%E9%A2%91%E6%AC%A1)');
  expect(result.prepared).toContain('[../资料/03.实验 (修订)](#note/supplement)');
  expect(result.prepared).toContain('[带空格](#note/supplement)');
  expect(result.prepared).toContain('[带空格原文](#note/supplement)');
  expect(result.prepared).toContain('[部分目录](#note/paper)');
  expect(result.prepared).toContain('[当前章节](#note/%E5%85%A5%E5%8F%A3#%E6%9C%AC%E8%8A%82%20%E6%A0%87%E9%A2%98)');
  expect(result.prepared).toContain('[当前标题](#note/%E5%85%A5%E5%8F%A3#%E6%9C%AC%E8%8A%82%20%E6%A0%87%E9%A2%98)');
  expect(result.prepared).toContain('[方法]: <#note/method%2Fid> "标题不能丢"');
  expect(result.prepared).toContain('![图 (1).png](asset:existing-picture)');
  expect(result.prepared).toContain('[附件](asset:existing-report)');
  expect(result.prepared).toContain('[已转换](#note/method%2Fid#%E5%B7%A1%E6%A3%80)');
  expect(result.original).toContain('[[02.方法|方法说明]]');
  expect(result.currentContent).toBe('');
});

test('links inside math, code, comments and escaped examples are preserved; missing and ambiguous notes never guess a target', async ({ page }) => {
  const result = await page.evaluate(async () => {
    const modulePath = '/src/lib/renderLinks.ts';
    const { prepareNoteMarkdown } = await import(modulePath);
    const { collectImportLinks } = await import('/src/lib/importLinks.ts');
    const note = (id: string, path: string) => ({ id, path, title: path, content: '', category: '', tags: [], updatedAt: '', author: '', avatar: '', color: '' });
    const current = note('current', '专题/入口.md');
    const notes = [current, note('a', '甲/同名.md'), note('b', '乙/同名.md'), note('method', '专题/方法.md')];
    const tick = String.fromCharCode(96);
    const protectedText = [
      '$y_{id} = [[方法]] + [公式](方法.md)$',
      '$$\n\\sum_d [[方法]]\n[公式](方法.md)\n$$',
      tick + '[[方法]]' + tick,
      tick.repeat(3) + 'mermaid\nflowchart LR\n  A["[[方法]]"]\n' + tick.repeat(3),
      '<!-- [[方法]] -->', '%% [[方法]] %%', '\\[[方法]]',
    ].join('\n\n');
    const ordinary = [
      '[[同名|歧义别名]]', '[[不存在|缺失别名]]', '[[错误目录/方法|错误路径]]',
      '[[方法#^block|块引用]]', '[官网](https://example.com/方法.md)',
      '[[甲/同名|明确甲]]', '[[乙/同名|明确乙]]', '[[方法|正确链接]]',
    ].join('\n\n');
    return { protectedText, preserved: prepareNoteMarkdown(protectedText, current, notes),
      protectedLinks: collectImportLinks(protectedText), rendered: prepareNoteMarkdown(ordinary, current, notes) };
  });
  expect(result.preserved).toBe(result.protectedText);
  expect(result.protectedLinks).toEqual([]);
  expect(result.rendered).toContain('歧义别名');
  expect(result.rendered).toContain('缺失别名');
  expect(result.rendered).toContain('错误路径');
  expect(result.rendered).not.toContain('[[同名');
  expect(result.rendered).not.toContain('错误路径](#note/');
  expect(result.rendered).not.toContain('歧义别名](#note/');
  expect(result.rendered).toContain('块引用');
  expect(result.rendered).not.toContain('#%5Eblock');
  expect(result.rendered).toContain('[官网](https://example.com/方法.md)');
  expect(result.rendered).toContain('[明确甲](#note/a)');
  expect(result.rendered).toContain('[明确乙](#note/b)');
  expect(result.rendered).toContain('[正确链接](#note/method)');
});
