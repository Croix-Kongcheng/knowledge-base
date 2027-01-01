import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/backend';

const reader = (page: Page) => page.getByRole('region', { name: '知识库阅读区', exact: true });
const samples = {
  javascript: 'function render(items = [{ value: 7 }]) {\n  const text = "([{}])";\n  // Brackets here are text: ([{}])\n  return items.map(({ value }) => [value + 1]);\n}',
  typescript: 'interface Point { x: number; label: string }\nconst point: Point = { x: 12, label: "origin" };\nfunction move(value: Point): number { return value.x + 1; }',
  python: 'def greet(name: str):\n    # Keep the message readable\n    total = 42\n    return f"Hello {name}: {total}"',
  bash: '#!/bin/bash\n# Check files safely\nfor file in *.md; do\n  echo "Reading ${file}"\n  test -f "$file" && exit 0\ndone',
  json: '{\n  "name": "knowledge",\n  "enabled": true,\n  "items": [1, 2, null]\n}',
  cpp: '#include <string>\n// A tiny example\nint main() {\n  const std::string text = "hello";\n  return 42;\n}',
  yaml: '# Workspace settings\nname: "knowledge"\nenabled: true\nretries: 3\nusers:\n  - reader',
};
const unsafeHtml = '<img src="invalid" onerror="window.__codeExecuted = true">\n<script>window.__codeExecuted = true</script>';
const unknownCode = 'custom-language([value]) <literal> & "text"';
const plainCode = 'plain([brackets]) <b>still literal</b>';
const content = [
  '# 代码高亮验收',
  ...Object.entries(samples).map(([language, source]) => `\`\`\`${language}\n${source}\n\`\`\``),
  `\`\`\`html\n${unsafeHtml}\n\`\`\``,
  `\`\`\`isolated-unknown-language\n${unknownCode}\n\`\`\``,
  `\`\`\`text\n${plainCode}\n\`\`\``,
  '```\n    unlabelled = ["keep these spaces"]\n\n```',
  '行内示例：`const inline = ["literal"];`。',
  '```mermaid\nflowchart LR\n  A[代码仍可阅读] --> B[图表仍能渲染]\n```',
].join('\n\n');

async function openFixture(page: Page, baseURL: string, noteContent = content) {
  const registered = await page.request.post(`${baseURL}/api/auth/register`, {
    data: { name: '代码排版验收作者', email: 'code-highlight@isolated.test', password: 'Code-isolated-2026!' },
  });
  expect(registered.status()).toBe(201);
  const created = await page.request.post(`${baseURL}/api/notes`, { data: { note: {
    id: 'code-highlighting-fixture', title: '代码高亮验收', path: '验收/代码高亮验收.md', content: noteContent,
  } } });
  expect(created.status()).toBe(201);
  await page.goto(`${baseURL}/#note/code-highlighting-fixture`);
  await expect(reader(page).getByRole('heading', { name: '代码高亮验收', level: 1, exact: true })).toBeVisible();
}

async function tokenColors(code: Locator) {
  return code.locator('.token').evaluateAll(elements => Array.from(new Set(elements
    .filter(element => element.textContent?.trim())
    .map(element => getComputedStyle(element).color))));
}

async function expectHighlighted(code: Locator, source: string, minimumColors = 3) {
  await expect(code).toHaveJSProperty('textContent', `${source}\n`);
  await expect.poll(async () => (await tokenColors(code)).length).toBeGreaterThanOrEqual(minimumColors);
}

test('reading distinguishes real syntax in common languages, retains exact source and leaves literal code safe', async ({ page, backend }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openFixture(page, backend.baseURL);
  const markdown = reader(page).locator('.kr-markdown');
  for (const [language, source] of Object.entries(samples)) {
    await test.step(`${language} renders distinguishable syntax`, async () => {
      const code = markdown.locator(`pre code.language-${language}`);
      await expectHighlighted(code, source);
      await code.scrollIntoViewIfNeeded();
    });
  }
  const html = markdown.locator('pre code.language-html');
  await expectHighlighted(html, unsafeHtml);
  await expect(html.locator('img,script')).toHaveCount(0);
  expect(await page.evaluate(() => '__codeExecuted' in window)).toBe(false);
  for (const [language, source] of [['isolated-unknown-language', unknownCode], ['text', plainCode]]) {
    const code = markdown.locator(`pre code.language-${language}`);
    await expect(code).toHaveJSProperty('textContent', `${source}\n`);
    await expect(code.locator('.token')).toHaveCount(0);
  }
  const unlabelled = markdown.locator('pre code:not([class*="language-"])');
  await expect(unlabelled).toHaveJSProperty('textContent', '    unlabelled = ["keep these spaces"]\n\n');
  await expect(unlabelled.locator('.token')).toHaveCount(0);
  const inline = markdown.locator('p > code').filter({ hasText: 'const inline' });
  await expect(inline).toHaveText('const inline = ["literal"];');
  await expect(inline.locator('span')).toHaveCount(0);
  const diagram = markdown.locator('.markdown-mermaid');
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram.locator('svg')).toBeVisible();
  await expect(diagram).toContainText('图表仍能渲染');
  const stored = await (await page.request.get(`${backend.baseURL}/api/notes/code-highlighting-fixture`)).json();
  expect(stored.note.content).toBe(content);
  expect(errors).toEqual([]);
});

test('nested brackets have separate colors, strings and comments stay literal, and light theme/editor preview share highlighting', async ({ page, backend }) => {
  await openFixture(page, backend.baseURL);
  const code = reader(page).locator('pre code.language-javascript');
  await expectHighlighted(code, samples.javascript);
  const brackets = code.locator('.syntax-bracket');
  await expect.poll(() => brackets.count()).toBeGreaterThan(10);
  const bracketColors = await brackets.evaluateAll(elements => elements.map(element => ({
    text: element.textContent, color: getComputedStyle(element).color,
  })));
  // The parameter list, array and object in the first line nest three levels.
  expect(bracketColors.slice(0, 3).map(bracket => bracket.text)).toEqual(['(', '[', '{']);
  expect(new Set(bracketColors.slice(0, 3).map(bracket => bracket.color)).size).toBe(3);
  const stack: typeof bracketColors = [];
  const matching: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  for (const bracket of bracketColors) {
    if (bracket.text && '([{'.includes(bracket.text)) stack.push(bracket);
    else {
      const opened = stack.pop();
      expect(opened?.text).toBe(matching[bracket.text || '']);
      expect(bracket.color).toBe(opened?.color);
    }
  }
  expect(stack).toHaveLength(0);
  await expect(code.locator('.token.string')).toContainText(['"([{}])"']);
  await expect(code.locator('.token.comment')).toContainText(['([{}])']);
  await expect(code.locator('.token.string .syntax-bracket, .token.comment .syntax-bracket')).toHaveCount(0);
  const darkKeyword = await code.locator('.token.keyword').first().evaluate(element => getComputedStyle(element).color);
  const darkBracket = bracketColors[0].color;
  await page.screenshot({ path: '/tmp/zhiyu-code-highlighting-dark.png', fullPage: false });

  await page.getByRole('button', { name: '切换主题', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /Obsidian 浅色/ }).click();
  await expectHighlighted(code, samples.javascript);
  await expect.poll(() => code.locator('.token.keyword').first().evaluate(element => getComputedStyle(element).color)).not.toBe(darkKeyword);
  await expect.poll(() => brackets.first().evaluate(element => getComputedStyle(element).color)).not.toBe(darkBracket);
  const lightColors = await tokenColors(code);
  const lightBrackets = await brackets.evaluateAll(elements => elements.map(element => getComputedStyle(element).color));
  await page.screenshot({ path: '/tmp/zhiyu-code-highlighting-light.png', fullPage: false });

  await reader(page).getByRole('button', { name: '编辑笔记', exact: true }).click();
  const editor = page.getByRole('region', { name: '编辑笔记', exact: true });
  await editor.getByRole('tab', { name: '预览', exact: true }).click();
  const preview = editor.locator('.ne-preview code.language-javascript');
  await expectHighlighted(preview, samples.javascript);
  expect(await tokenColors(preview)).toEqual(lightColors);
  expect(await preview.locator('.syntax-bracket').evaluateAll(elements => elements.map(element => getComputedStyle(element).color))).toEqual(lightBrackets);
  const diagram = editor.locator('.ne-preview .markdown-mermaid');
  await diagram.scrollIntoViewIfNeeded();
  await expect(diagram.locator('svg')).toBeVisible();
  await editor.getByRole('tab', { name: '源码', exact: true }).click();
  await expect(editor.getByLabel('笔记内容', { exact: true })).toHaveValue(content);
});

test('live editing highlights C++ and JavaScript with themed syntax and nested brackets while keeping unknown code and HTML literal', async ({ page, backend }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const body = [
    '# 代码高亮验收',
    `\`\`\`cpp\n${samples.cpp}\n\`\`\``,
    `\`\`\`javascript\n${samples.javascript}\n\`\`\``,
    `\`\`\`isolated-unknown-language\n${unknownCode}\n\`\`\``,
    `\`\`\`html\n${unsafeHtml}\n\`\`\``,
    '> ```cpp\n> /* quoted first line\n> quoted second line ([{}]) */\n> const int quoted = 17;\n> ```',
    '- 列表内代码\n\n  ```javascript title=example.js\n  const listed = [{ value: 19 }];\n  ```',
    '```c++\n// An unfinished fence is still editable\nconst int unfinished = 23;',
  ].join('\n\n');
  await openFixture(page, backend.baseURL, body);
  await reader(page).getByRole('button', { name: '编辑笔记', exact: true }).click();
  const editor = page.getByRole('region', { name: '编辑笔记', exact: true });
  const live = editor.locator('.cm-content[aria-label="笔记内容"]');
  await expect(editor.getByRole('tab', { name: '编辑', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(live).toBeVisible();
  const cpp = live.locator('.cm-source-code-line').filter({ hasText: 'const std::string text = "hello";' });
  const javascript = live.locator('.cm-source-code-line').filter({ hasText: 'function render(items = [{ value: 7 }]) {' });
  for (const line of [cpp, javascript]) {
    await expect.poll(async () => (await tokenColors(line)).length).toBeGreaterThanOrEqual(3);
  }
  await expect(cpp.locator('.token.keyword')).toContainText(['const']);
  await expect(cpp.locator('.token.string')).toHaveText('"hello"');
  await expect(javascript.locator('.token.keyword')).toHaveText('function');
  await expect(javascript.locator('.token.number')).toHaveText('7');
  const openingBrackets = javascript.locator('.syntax-bracket');
  const darkBrackets = await openingBrackets.evaluateAll(elements => elements.slice(0, 3).map(element => ({ text: element.textContent, color: getComputedStyle(element).color })));
  expect(darkBrackets.map(bracket => bracket.text)).toEqual(['(', '[', '{']);
  expect(new Set(darkBrackets.map(bracket => bracket.color)).size).toBe(3);
  const string = live.locator('.cm-source-code-line').filter({ hasText: 'const text = "([{}])";' });
  const comment = live.locator('.cm-source-code-line').filter({ hasText: '// Brackets here are text: ([{}])' });
  await expect(string.locator('.token.string')).toHaveText('"([{}])"');
  await expect(comment.locator('.token.comment')).toHaveText('// Brackets here are text: ([{}])');
  await expect(string.locator('.token.string .syntax-bracket')).toHaveCount(0);
  await expect(comment.locator('.token.comment .syntax-bracket')).toHaveCount(0);
  const darkKeyword = await javascript.locator('.token.keyword').evaluate(element => getComputedStyle(element).color);
  await page.screenshot({ path: '/tmp/zhiyu-live-code-highlighting-dark.png', fullPage: false });

  await page.getByRole('button', { name: '切换主题', exact: true }).click();
  await page.getByRole('menuitemradio', { name: /Obsidian 浅色/ }).click();
  await expect.poll(() => javascript.locator('.token.keyword').evaluate(element => getComputedStyle(element).color)).not.toBe(darkKeyword);
  await expect.poll(() => openingBrackets.first().evaluate(element => getComputedStyle(element).color)).not.toBe(darkBrackets[0].color);
  await expect.poll(async () => (await tokenColors(cpp)).length).toBeGreaterThanOrEqual(3);
  await page.screenshot({ path: '/tmp/zhiyu-live-code-highlighting-light.png', fullPage: false });
  // Move to the latter part of the document so CodeMirror also renders its
  // nested and unfinished blocks when viewport virtualization is active.
  await live.focus();
  await page.keyboard.press('Control+End');
  const unknown = live.locator('.cm-source-code-line').filter({ hasText: unknownCode });
  await expect(unknown).toHaveJSProperty('textContent', unknownCode);
  await expect(unknown.locator('.token')).toHaveCount(0);
  for (const line of unsafeHtml.split('\n')) {
    await expect(live.locator('.cm-source-code-line').filter({ hasText: line })).toHaveJSProperty('textContent', line);
  }
  // CodeMirror uses empty, aria-hidden <img> buffers around hidden markup;
  // these are caret helpers, while user-supplied HTML must remain plain text.
  await expect(live.locator('img:not(.cm-widgetBuffer),script')).toHaveCount(0);
  expect(await page.evaluate(() => '__codeExecuted' in window)).toBe(false);
  const quotedComment = live.locator('.cm-source-code-line').filter({ hasText: 'quoted second line ([{}]) */' });
  await expect(quotedComment.locator('.token.comment')).toHaveText('quoted second line ([{}]) */');
  await expect(quotedComment.locator('.syntax-bracket')).toHaveCount(0);
  const quoted = live.locator('.cm-source-code-line').filter({ hasText: 'const int quoted = 17;' });
  await expect(quoted.locator('.token.number')).toHaveText('17');
  const listed = live.locator('.cm-source-code-line').filter({ hasText: 'const listed = [{ value: 19 }];' });
  await expect(listed.locator('.token.keyword')).toHaveText('const');
  await expect(listed.locator('.token.number')).toHaveText('19');
  const unfinished = live.locator('.cm-source-code-line').filter({ hasText: 'const int unfinished = 23;' });
  await expect(unfinished.locator('.token.number')).toHaveText('23');
  await editor.getByRole('tab', { name: '源码', exact: true }).click();
  await expect(editor.getByLabel('笔记内容', { exact: true })).toHaveValue(body);
  const stored = await (await page.request.get(`${backend.baseURL}/api/notes/code-highlighting-fixture`)).json();
  expect(stored.note.content).toBe(body);
  expect(errors).toEqual([]);
});

test('focused live code recolors edits, undo and redo without changing source, then persists the exact edited Markdown', async ({ page, backend }) => {
  const original = '# 代码高亮验收\n\n```javascript\nconst original = 7;\n```';
  const replacement = 'const message = "([{}])"; // [literal]';
  const expected = original.replace('const original = 7;', replacement);
  await openFixture(page, backend.baseURL, original);
  await reader(page).getByRole('button', { name: '编辑笔记', exact: true }).click();
  const editor = page.getByRole('region', { name: '编辑笔记', exact: true });
  const live = editor.locator('.cm-content[aria-label="笔记内容"]');
  const originalLine = live.locator('.cm-source-code-line').filter({ hasText: 'const original = 7;' });
  await expect(originalLine.locator('.token.number')).toHaveText('7');
  await originalLine.click();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+End');
  await page.keyboard.insertText(replacement);
  const changed = live.locator('.cm-source-code-line').filter({ hasText: replacement });
  await expect(changed).toHaveJSProperty('textContent', replacement);
  await expect(changed.locator('.token.keyword')).toHaveText('const');
  await expect(changed.locator('.token.string')).toHaveText('"([{}])"');
  await expect(changed.locator('.token.comment')).toHaveText('// [literal]');
  await expect(changed.locator('.token.number')).toHaveCount(0);
  await expect.poll(async () => (await tokenColors(changed)).length).toBeGreaterThanOrEqual(3);
  await expect(live).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(originalLine).toHaveJSProperty('textContent', 'const original = 7;');
  await expect(originalLine.locator('.token.number')).toHaveText('7');
  await expect(originalLine.locator('.token.string, .token.comment')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(changed.locator('.token.string')).toHaveText('"([{}])"');
  await expect(changed.locator('.token.comment')).toHaveText('// [literal]');
  await editor.getByRole('tab', { name: '源码', exact: true }).click();
  await expect(editor.getByLabel('笔记内容', { exact: true })).toHaveValue(expected);
  await editor.getByRole('button', { name: '保存修改', exact: true }).click();
  await expect(editor).toHaveCount(0);
  const stored = await (await page.request.get(`${backend.baseURL}/api/notes/code-highlighting-fixture`)).json();
  expect(stored.note.content).toBe(expected);
  await page.reload();
  await expectHighlighted(reader(page).locator('pre code.language-javascript'), replacement);
  await reader(page).getByRole('button', { name: '编辑笔记', exact: true }).click();
  await expect(changed.locator('.token.comment')).toHaveText('// [literal]');
  await editor.getByRole('tab', { name: '源码', exact: true }).click();
  await expect(editor.getByLabel('笔记内容', { exact: true })).toHaveValue(expected);
});
