import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures/backend';

const titles = ['图谱验收甲', '图谱验收乙', '图谱验收丙'];
const graph = (page: Page) => page.getByRole('region', { name: '知识库关系图谱', exact: true });
const surface = (page: Page) => graph(page).getByRole('img', { name: /^知识图谱，/ });

type PaintedLabel = { text: string; alpha: number; fontSize: number; x: number; y: number; time: number;
  frame: number; left: number; top: number; width: number; height: number };
type PaintedCircle = { x: number; y: number; radius: number; time: number };
type GraphProbe = { labels: PaintedLabel[]; circles: PaintedCircle[]; frame: number };

// Observe actual browser canvas output. The application has no testing API and
// these tests exercise the compiled frontend served by the isolated backend.
async function observeCanvas(page: Page) {
  await page.addInitScript(({ titles }) => {
    const probe: GraphProbe = { labels: [], circles: [], frame: 0 };
    (window as unknown as { graphPaintProbe: GraphProbe }).graphPaintProbe = probe;
    const originalClear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (x, y, width, height) {
      if (this.canvas.closest('.obsidian-graph-canvas')) probe.frame++;
      return originalClear.call(this, x, y, width, height);
    };
    const originalText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth?) {
      if (this.canvas.closest('.obsidian-graph-canvas') && (titles.includes(String(text)) || String(text).startsWith('图谱密度验收'))) {
        const transform = this.getTransform();
        const bounds = this.canvas.getBoundingClientRect();
        const ratio = bounds.width / this.canvas.width;
        const scale = Math.hypot(transform.a, transform.b) * ratio;
        const point = new DOMPoint(x, y).matrixTransform(transform);
        const metrics = this.measureText(String(text));
        probe.labels.push({ text: String(text), alpha: this.globalAlpha,
          fontSize: Number.parseFloat(this.font.match(/[\d.]+px/)?.[0] || '0') * scale,
          x: point.x * ratio + bounds.x, y: point.y * ratio + bounds.y, time: performance.now(), frame: probe.frame,
          left: point.x * ratio + bounds.x - metrics.actualBoundingBoxLeft * scale,
          top: point.y * ratio + bounds.y - metrics.actualBoundingBoxAscent * scale,
          width: (metrics.actualBoundingBoxLeft + metrics.actualBoundingBoxRight) * scale,
          height: (metrics.actualBoundingBoxAscent + metrics.actualBoundingBoxDescent) * scale });
        if (probe.labels.length > 4_000) probe.labels.splice(0, 2_000);
      }
      return maxWidth === undefined ? originalText.call(this, text, x, y) : originalText.call(this, text, x, y, maxWidth);
    };
    const originalArc = CanvasRenderingContext2D.prototype.arc;
    CanvasRenderingContext2D.prototype.arc = function (x, y, radius, startAngle, endAngle, counterclockwise?) {
      if (this.canvas.closest('.obsidian-graph-canvas')) {
        const transform = this.getTransform();
        const bounds = this.canvas.getBoundingClientRect();
        const ratio = bounds.width / this.canvas.width;
        const point = new DOMPoint(x, y).matrixTransform(transform);
        probe.circles.push({ x: point.x * ratio + bounds.x, y: point.y * ratio + bounds.y,
          radius: radius * Math.hypot(transform.a, transform.b) * ratio, time: performance.now() });
        if (probe.circles.length > 4_000) probe.circles.splice(0, 2_000);
      }
      return originalArc.call(this, x, y, radius, startAngle, endAngle, counterclockwise);
    };
  }, { titles });
}

async function painted(page: Page) {
  return page.evaluate(() => (window as unknown as { graphPaintProbe: GraphProbe }).graphPaintProbe);
}

async function clearPaint(page: Page) {
  await page.evaluate(() => {
    const probe = (window as unknown as { graphPaintProbe: GraphProbe }).graphPaintProbe;
    probe.labels.length = 0;
    probe.circles.length = 0;
  });
}

async function animationFrames(page: Page, duration = 250) {
  await page.evaluate(duration => new Promise<void>(resolve => {
    const start = performance.now();
    const tick = () => performance.now() - start >= duration ? resolve() : requestAnimationFrame(tick);
    requestAnimationFrame(tick);
  }), duration);
}

async function zoomPercent(page: Page) {
  return Number((await surface(page).getAttribute('aria-label'))?.match(/当前缩放\s*([\d,]+)%/)?.[1].replace(/,/g, ''));
}

async function seedGraph(page: Page, baseURL: string, count = 3) {
  await observeCanvas(page);
  const registration = await page.request.post(`${baseURL}/api/auth/register`, { data: {
    name: '图谱体验验收', email: 'graph-interaction@isolated-browser.test', password: 'Isolated-graph-interaction-2026!',
  } });
  expect(registration.status()).toBe(201);
  const names = count > titles.length ? Array.from({ length: count }, (_, index) => `图谱密度验收${String(index + 1).padStart(3, '0')}`) : titles.slice(0, count);
  const notes = names.map((title, index) => ({
    id: `graph-interaction-${index}`, title, path: `图谱验收/${title}.md`, category: '图谱验收', tags: [],
    content: `# ${title}\n\n仅供隔离测试。${count > titles.length
      ? [1, 7, 13].map(offset => `\n\n[[${names[(index + offset) % count]}]]`).join('')
      : index < count - 1 ? `\n\n[[${names[index + 1]}]]` : ''}`,
  }));
  const imported = await page.request.post(`${baseURL}/api/notes/import`, { data: { notes } });
  expect(imported.status()).toBe(201);
  await page.goto(baseURL);
  await page.getByRole('button', { name: '知识图谱', exact: true }).click();
  await expect(surface(page)).toBeVisible();
  await expect(surface(page)).toHaveAttribute('aria-label', new RegExp(`${count} 篇笔记、${count > titles.length ? count * 3 : count - 1} 条关联`));
  await expect.poll(() => zoomPercent(page)).toBe(100);
  await expect.poll(async () => (await painted(page)).circles.length).toBeGreaterThan(0);
}

async function graphBounds(page: Page) {
  const bounds = await surface(page).boundingBox();
  expect(bounds).not.toBeNull();
  return bounds!;
}

async function resetView(page: Page) {
  await graph(page).getByRole('button', { name: '图谱复位', exact: true }).click();
  await expect.poll(() => zoomPercent(page)).toBe(100);
  await animationFrames(page);
}

async function setCheckbox(checkbox: Locator, checked: boolean) {
  await checkbox.setChecked(checked);
  await animationFrames(checkbox.page());
}

test('wheel zoom works on empty canvas margins and captions while settings keep their own wheel input', async ({ page, backend }) => {
  await seedGraph(page, backend.baseURL);
  const bounds = await graphBounds(page);
  const blankPoints = [
    // The sidebar resize handle intentionally overlaps the first four pixels.
    { x: bounds.x + 9, y: bounds.y + bounds.height / 2 },
    { x: bounds.x + bounds.width - 3, y: bounds.y + bounds.height - 95 },
    // The noninteractive title overlay must not create a dead wheel zone.
    { x: bounds.x + 65, y: bounds.y + 27 },
  ];
  const initialScroll = await page.evaluate(() => window.scrollY);
  for (const point of blankPoints) {
    await resetView(page);
    expect(await page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.obsidian-graph-canvas')), point)).toBe(true);
    await page.mouse.move(point.x, point.y);
    await page.mouse.wheel(0, -120);
    await expect.poll(() => zoomPercent(page)).toBeGreaterThan(100);
    await page.mouse.wheel(0, 120);
    await expect.poll(() => zoomPercent(page)).toBe(100);
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(initialScroll);

  const settings = graph(page).getByRole('complementary', { name: '图谱设置', exact: true });
  const panel = await settings.boundingBox();
  expect(panel).not.toBeNull();
  const before = await zoomPercent(page);
  await page.mouse.move(panel!.x + panel!.width / 2, panel!.y + panel!.height - 30);
  await page.mouse.wheel(0, -240);
  await animationFrames(page);
  expect(await zoomPercent(page)).toBe(before);
  await graph(page).getByRole('button', { name: '收起图谱设置', exact: true }).click();
  await page.mouse.move(panel!.x + panel!.width / 2, panel!.y + panel!.height - 30);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => zoomPercent(page)).toBeGreaterThan(before);
});

test('graph labels fade and shrink with zoom, stay hidden in the overview and respect the title toggle', async ({ page, backend }) => {
  await seedGraph(page, backend.baseURL);
  await animationFrames(page);
  expect((await painted(page)).labels.filter(label => label.alpha > 0.001)).toEqual([]);

  let bounds = await graphBounds(page);
  await page.mouse.move(bounds.x + 9, bounds.y + bounds.height / 2);
  const enlarge = graph(page).getByRole('button', { name: '放大图谱', exact: true });
  for (let step = 0; step < 5; step++) await enlarge.click();
  await expect.poll(() => zoomPercent(page)).toBeGreaterThanOrEqual(300);
  await expect.poll(async () => (await painted(page)).labels.some(label => label.alpha >= 0.68 && label.fontSize >= 11.8)).toBe(true);

  await clearPaint(page);
  await page.setViewportSize({ width: 1320, height: 980 });
  await expect.poll(async () => (await painted(page)).labels.some(label => label.alpha >= 0.68 && label.fontSize >= 11.8)).toBe(true);
  await expect.poll(() => zoomPercent(page)).toBeGreaterThanOrEqual(300);
  await clearPaint(page);
  await page.getByRole('button', { name: '收起侧栏', exact: true }).click();
  await expect.poll(async () => (await painted(page)).labels.some(label => label.alpha >= 0.68 && label.fontSize >= 11.8)).toBe(true);
  await expect.poll(() => zoomPercent(page)).toBeGreaterThanOrEqual(300);
  bounds = await graphBounds(page);

  await clearPaint(page);
  await page.mouse.move(bounds.x + 9, bounds.y + bounds.height / 2);
  // Capture the real paint frames throughout several small wheel steps, rather
  // than asserting an internal easing function that could disagree with pixels.
  for (let step = 0; step < 18 && await zoomPercent(page) > 130; step++) {
    await page.mouse.wheel(0, 60);
    await animationFrames(page, 210);
  }
  expect(await zoomPercent(page)).toBeLessThanOrEqual(140);
  const transition = (await painted(page)).labels;
  expect(transition.some(label => label.alpha > 0.03 && label.alpha < 0.65 && label.fontSize > 0 && label.fontSize < 11.5)).toBe(true);

  await clearPaint(page);
  await page.mouse.wheel(0, 60);
  await animationFrames(page);
  expect((await painted(page)).labels.filter(label => label.alpha > 0.001)).toEqual([]);

  await graph(page).locator('summary').filter({ hasText: /^显示$/ }).click();
  const titleToggle = graph(page).getByRole('checkbox', { name: '文档标题', exact: true });
  await setCheckbox(titleToggle, false);
  await resetView(page);
  await clearPaint(page);
  for (let step = 0; step < 5; step++) await enlarge.click();
  await expect.poll(() => zoomPercent(page)).toBeGreaterThanOrEqual(300);
  await animationFrames(page);
  expect((await painted(page)).labels.filter(label => label.alpha > 0.001)).toEqual([]);
  await clearPaint(page);
  await setCheckbox(titleToggle, true);
  await expect.poll(async () => (await painted(page)).labels.some(label => label.alpha >= 0.68)).toBe(true);
  await graph(page).getByRole('button', { name: '恢复默认设置', exact: true }).click();
  await expect.poll(() => zoomPercent(page)).toBe(100);
});

test('wheel zoom keeps its pointer anchor and nodes remain clickable after zoom and reset', async ({ page, backend }) => {
  await seedGraph(page, backend.baseURL, 1);
  // Wait for force movement to settle before measuring a geometric invariant;
  // animation timing varies on the ARM device that also runs the tests.
  let previous: PaintedCircle | undefined;
  let stableFrames = 0;
  await expect.poll(async () => {
    const current = (await painted(page)).circles.at(-1)!;
    stableFrames = previous && Math.hypot(current.x - previous.x, current.y - previous.y) < 0.4 ? stableFrames + 1 : 0;
    previous = current;
    return stableFrames;
  }, { intervals: [100, 100, 150] }).toBeGreaterThanOrEqual(3);
  const bounds = await graphBounds(page);
  const origin = { x: bounds.x + 5, y: bounds.y + bounds.height / 2 };
  const before = (await painted(page)).circles.at(-1)!;
  await clearPaint(page);
  await page.mouse.move(before.x, before.y);
  await expect.poll(async () => (await painted(page)).labels.some(label => label.alpha >= 0.98 && Math.abs(label.fontSize - 12) < 0.3)).toBe(true);
  await clearPaint(page);
  await page.mouse.move(origin.x, origin.y);
  await animationFrames(page, 350);
  const unhovered = await painted(page);
  expect(unhovered.labels.filter(label => label.frame === unhovered.frame && label.alpha > 0.001)).toEqual([]);
  await clearPaint(page);
  await page.mouse.move(origin.x, origin.y);
  await page.mouse.wheel(0, -120);
  await expect.poll(() => zoomPercent(page)).toBeGreaterThan(100);
  await expect.poll(async () => (await painted(page)).circles.length).toBeGreaterThan(0);
  await animationFrames(page);
  const after = (await painted(page)).circles.at(-1)!;
  const ratio = await zoomPercent(page) / 100;
  expect(Math.abs(after.x - (origin.x + (before.x - origin.x) * ratio))).toBeLessThan(10);
  expect(Math.abs(after.y - (origin.y + (before.y - origin.y) * ratio))).toBeLessThan(10);

  await resetView(page);
  const node = (await painted(page)).circles.at(-1)!;
  await page.mouse.click(node.x, node.y);
  const reader = page.getByRole('region', { name: '知识库阅读区', exact: true });
  await expect(reader.getByRole('heading', { level: 1, name: titles[0], exact: true })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#note/graph-interaction-0');
});

test('a dense two-hundred-note graph hides overview titles and keeps revealed labels from overlapping', async ({ page, backend }, testInfo) => {
  await seedGraph(page, backend.baseURL, 200);
  await animationFrames(page);
  expect((await painted(page)).labels.filter(label => label.alpha > 0.001)).toEqual([]);
  await graph(page).getByRole('button', { name: '收起图谱设置', exact: true }).click();
  const bounds = await graphBounds(page);
  const overview = (await painted(page)).circles.slice(-200);
  const inView = overview.filter(circle => circle.x > bounds.x + 50 && circle.x < bounds.x + bounds.width - 50
    && circle.y > bounds.y + 50 && circle.y < bounds.y + bounds.height - 50);
  expect(inView.length).toBeGreaterThan(5);
  // A uniform force graph can form a ring. Zoom into an actual dense cluster,
  // as a reader does, rather than magnifying the empty centre of that ring.
  const neighbours = (circle: PaintedCircle) => overview.filter(other => Math.hypot(other.x - circle.x, other.y - circle.y) < 150).length;
  const origin = inView.reduce((best, circle) => neighbours(circle) > neighbours(best) ? circle : best);
  await page.mouse.move(origin.x, origin.y);
  for (let step = 0; step < 20 && await zoomPercent(page) < 300; step++) {
    await page.mouse.wheel(0, -480);
    await animationFrames(page, 200);
  }
  await expect.poll(() => zoomPercent(page)).toBeGreaterThanOrEqual(300);
  await page.mouse.move(bounds.x + 9, bounds.y + 27);
  await animationFrames(page, 700);

  const snapshot = await painted(page);
  const lastFrame = Math.max(...snapshot.labels.map(label => label.frame));
  const visible = snapshot.labels.filter(label => label.frame === lastFrame && label.alpha > 0.65
    && label.left >= bounds.x && label.left + label.width <= bounds.x + bounds.width
    && label.top >= bounds.y + 45 && label.top + label.height <= bounds.y + bounds.height - 45);
  await testInfo.attach('dense-paint-probe.json', { body: JSON.stringify({ bounds, origin, overview, lastFrame, visible,
    circles: snapshot.circles.slice(-200), labels: snapshot.labels.slice(-500) }), contentType: 'application/json' });
  await graph(page).screenshot({ path: testInfo.outputPath('dense-graph.png') });
  expect(visible.length).toBeGreaterThan(5);
  const overlaps: Array<[string, string]> = [];
  for (let first = 0; first < visible.length; first++) {
    for (let second = first + 1; second < visible.length; second++) {
      const a = visible[first];
      const b = visible[second];
      const width = Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left);
      const height = Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top);
      if (width > 2 && height > 2) overlaps.push([a.text, b.text]);
    }
  }
  expect(overlaps).toEqual([]);
});
