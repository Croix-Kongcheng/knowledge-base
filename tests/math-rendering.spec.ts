import katex from 'katex';
import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/backend';

const noteId = 'math-proportions-note';
const title = '公式排版验收';
const content = String.raw`# 公式排版

二元变量 $y_{id}=1$，以及上标 $x^{2}$。

$$
\sum_{d=1}^{H}y_{id}=f_i,\quad i\in\mathcal{V}.
$$

$$
\frac{1}{1+x_i^2}=\sqrt{a^2+b^2}
$$

$$
\begin{pmatrix}a_{11}&a_{12}\\a_{21}&a_{22}\end{pmatrix}
$$

` + '\n代码中的美元符号应原样保留：`$y_{id}$`。\n';

const reader = (page: Page) => page.getByRole('region', { name: '知识库阅读区', exact: true });
const editor = (page: Page) => page.getByRole('region', { name: '编辑笔记', exact: true });

async function measurements(root: Locator) {
  return root.evaluate(element => {
    const first = element.querySelector('.katex')!;
    const base = first.querySelector('.katex-html .mord.mathnormal')!;
    const sub = first.querySelector('.msupsub .mathnormal')!;
    const second = element.querySelectorAll('.katex')[1];
    const sup = second.querySelector('.msupsub .mord')!;
    const version = document.createElement('span');
    version.className = 'katex-version';
    first.append(version);
    const cssVersion = getComputedStyle(version, '::after').content.replaceAll('"', '');
    version.remove();
    const size = (node: Element) => Number.parseFloat(getComputedStyle(node).fontSize);
    return {
      cssVersion,
      baseSize: size(base),
      subSize: size(sub),
      supSize: size(sup),
      baseTop: base.getBoundingClientRect().top,
      subTop: sub.getBoundingClientRect().top,
      rootSize: size(first),
      bodySize: size(element),
      fontFamily: getComputedStyle(base).fontFamily,
      fractionWidth: element.querySelector('.frac-line')!.getBoundingClientRect().width,
      matrixHeight: element.querySelector('.mtable')!.getBoundingClientRect().height,
      sumHeight: element.querySelector('.op-symbol')!.getBoundingClientRect().height,
    };
  });
}

async function expectTypesetMath(root: Locator) {
  await expect(root.locator('.katex')).toHaveCount(5);
  await expect(root.locator('.katex-display')).toHaveCount(3);
  await expect(root.locator('.katex-error')).toHaveCount(0);
  await expect(root.locator('code')).toContainText('$y_{id}$');
  const metrics = await measurements(root);
  // rehype-katex's generated HTML must use the same release as the loaded CSS.
  // Mixing 0.16 HTML with 0.19 CSS previously made every script full-size and
  // also broke the layout classes used by sums, fractions and matrices.
  expect(metrics.cssVersion).toBe(katex.version);
  expect(metrics.subSize / metrics.baseSize).toBeCloseTo(0.7, 2);
  expect(metrics.supSize / metrics.baseSize).toBeCloseTo(0.7, 2);
  expect(metrics.subTop).toBeGreaterThan(metrics.baseTop);
  expect(metrics.rootSize / metrics.bodySize).toBeCloseTo(1.1, 2);
  expect(metrics.fontFamily).toContain('KaTeX_Math');
  expect(metrics.fractionWidth).toBeGreaterThan(metrics.rootSize);
  expect(metrics.matrixHeight).toBeGreaterThan(metrics.rootSize);
  expect(metrics.sumHeight).toBeGreaterThan(metrics.rootSize);
  return metrics;
}

test('math scripts, sums, fractions and matrices keep the correct proportions in reading and editor preview at different text sizes', async ({ page, backend }) => {
  const failedFonts: string[] = [];
  page.on('response', response => {
    if (/KaTeX_.*\.(?:woff2?|ttf)(?:\?|$)/.test(response.url()) && !response.ok()) failedFonts.push(response.url());
  });
  const account = await page.request.post(`${backend.baseURL}/api/auth/register`, {
    data: { name: '公式验收作者', email: 'math-rendering@isolated.test', password: 'Math-rendering-isolated-2026!' },
  });
  expect(account.status()).toBe(201);
  const created = await page.request.post(`${backend.baseURL}/api/notes`, { data: { note: {
    id: noteId, title, path: `数学/${title}.md`, content,
  } } });
  expect(created.status()).toBe(201);
  await page.goto(`${backend.baseURL}/#note/${noteId}`);
  const markdown = reader(page).locator('.kr-markdown');
  await expect(markdown.locator('.katex')).toHaveCount(5);
  await page.evaluate(() => document.fonts.ready);
  const initial = await expectTypesetMath(markdown);

  await page.getByRole('button', { name: '阅读设置', exact: true }).click();
  const settings = page.getByRole('dialog', { name: '阅读设置', exact: true });
  const fontSize = settings.getByRole('slider', { name: '正文大小', exact: true });
  await fontSize.focus();
  await fontSize.press('End');
  await page.keyboard.press('Escape');
  const enlarged = await expectTypesetMath(markdown);
  expect(enlarged.baseSize).toBeGreaterThan(initial.baseSize);
  expect(enlarged.bodySize).toBe(24);

  await reader(page).getByRole('button', { name: '编辑笔记', exact: true }).click();
  await editor(page).getByRole('tab', { name: '预览', exact: true }).click();
  const preview = editor(page).locator('.ne-preview');
  await expect(preview.locator('.katex')).toHaveCount(5);
  await page.evaluate(() => document.fonts.ready);
  const editing = await expectTypesetMath(preview);
  expect(editing.rootSize).toBeCloseTo(enlarged.rootSize, 1);
  expect(failedFonts).toEqual([]);

  await editor(page).getByRole('tab', { name: '源码', exact: true }).click();
  await expect(editor(page).getByLabel('笔记内容', { exact: true })).toHaveValue(content);
  await editor(page).getByRole('button', { name: '取消', exact: true }).click();
  const saved = await page.request.get(`${backend.baseURL}/api/notes/${noteId}`);
  expect((await saved.json()).note.content).toBe(content);
});
