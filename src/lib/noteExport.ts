import type { ImportedNote } from './importer';

export function noteExportFilename(title: string, extension: 'md' | 'pdf'): string {
  const name = Array.from(title.normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]/g, '_').replace(/[. ]+$/g, '').replace(/\.(?:md|pdf)$/i, '').trim()).slice(0, 120).join('') || '未命名笔记';
  return `${/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) ? '_' : ''}${name}.${extension}`;
}

export function downloadNoteMarkdown(note: Pick<ImportedNote, 'title' | 'content'>): void {
  const url = URL.createObjectURL(new Blob([note.content], { type: 'text/markdown;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = noteExportFilename(note.title, 'md');
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const PRINT_STYLES = `
@page{size:A4;margin:17mm 15mm}
:root{color-scheme:light;--text-primary:#242424;--text-secondary:#52525b;--text-muted:#71717a;--accent:#7053b5;--surface:#fff;--surface-secondary:#f5f5f7;--reader-bg:#fff;--border:#dddde3;--reading-font-size:11pt}
html,body{margin:0!important;padding:0!important;min-height:0!important;height:auto!important;width:auto!important;overflow:visible!important;background:#fff!important;color:#242424!important}
body{font-family:Inter,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.note-print-document{width:100%;margin:0;padding:0}
.note-print-title{font-size:22pt;line-height:1.4;margin:0 0 10pt;overflow-wrap:anywhere;break-after:avoid}
.note-print-meta{font-size:9pt;line-height:1.6;color:#71717a;margin:0 0 22pt;overflow-wrap:anywhere}
.note-print-document .kr-markdown{font-size:11pt!important;line-height:1.8!important;overflow:visible!important;color:#242424;overflow-wrap:anywhere}
.note-print-document p,.note-print-document li{orphans:3;widows:3}
.note-print-document h1,.note-print-document h2,.note-print-document h3,.note-print-document h4,.note-print-document h5,.note-print-document h6{break-after:avoid;page-break-after:avoid}
.note-print-document pre,.note-print-document pre code.syntax-code{white-space:pre-wrap!important;overflow-wrap:anywhere!important;word-break:break-word!important}
.note-print-document pre{overflow:visible!important;font-size:9pt!important;break-inside:auto}
.note-print-document .kr-table-wrap{overflow:visible!important;max-width:100%}
.note-print-document table{width:100%!important;table-layout:fixed;font-size:9.5pt}
.note-print-document th,.note-print-document td{overflow-wrap:anywhere;word-break:normal}
.note-print-document thead{display:table-header-group}.note-print-document tr{break-inside:avoid}
.note-print-document img{max-width:100%!important;max-height:240mm;object-fit:contain;break-inside:avoid}
.note-print-document .katex-display{overflow:visible!important;break-inside:avoid}
.note-print-document .markdown-mermaid-canvas{padding:0;overflow:visible!important;break-inside:avoid}
.note-print-document .markdown-mermaid-canvas>svg{max-width:100%!important;max-height:240mm;height:auto;margin:12pt auto}
.note-print-document .markdown-mermaid-error details{display:block}.note-print-document .markdown-mermaid-error details pre{display:block}
.note-print-tags{font-size:9pt;color:#71717a;border-top:1px solid #dddde3;padding-top:10pt;margin-top:22pt}
`;

function waitFor<T>(promise: Promise<T>, signal: AbortSignal, message: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => finish(new DOMException('已取消导出', 'AbortError'));
    const timer = window.setTimeout(() => finish(new Error(message)), 30_000);
    const finish = (error?: unknown, value?: T) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (error) reject(error); else resolve(value as T);
    };
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    promise.then(value => finish(undefined, value), error => finish(error));
  });
}

/** Print an isolated copy so navigation, AI chats and private annotations stay out of the PDF. */
export async function printNotePdf(note: Pick<ImportedNote, 'title' | 'tags' | 'author' | 'updatedAt'>, article: HTMLElement, signal: AbortSignal): Promise<() => void> {
  const copy = article.cloneNode(true) as HTMLElement;
  // Diagrams below the viewport may not have rendered. Request a light version
  // from each diagram without changing the user's theme or scroll position.
  const diagrams = Array.from(article.querySelectorAll('.markdown-mermaid'));
  const copies = Array.from(copy.querySelectorAll('.markdown-mermaid'));
  await waitFor(Promise.all(diagrams.map(async (diagram, index) => {
    const detail: { render?: Promise<string> } = {};
    diagram.dispatchEvent(new CustomEvent('note-export-diagram', { detail }));
    try {
      if (!detail.render) return;
      const svg = await detail.render;
      const canvas = document.createElement('div');
      canvas.className = 'markdown-mermaid-canvas';
      canvas.innerHTML = svg;
      copies[index].replaceChildren(canvas);
    } catch {
      // Invalid Mermaid already has its source in the normal error display.
      copies[index].querySelectorAll('details').forEach(details => { details.open = true; });
      if (!copies[index].querySelector('.markdown-mermaid-error')) throw new Error('有图表暂时无法导出，请等待图表加载后重试。');
    }
  })), signal, '图表准备超时，请稍后重试。');
  signal.throwIfAborted();

  const frame = document.createElement('iframe');
  frame.className = 'note-print-frame';
  frame.title = '笔记 PDF 导出';
  frame.setAttribute('aria-hidden', 'true');
  frame.tabIndex = -1;
  frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:180mm;height:263mm;border:0;pointer-events:none;';
  document.body.append(frame);
  const target = frame.contentDocument;
  const printWindow = frame.contentWindow;
  if (!target || !printWindow) { frame.remove(); throw new Error('无法打开 PDF 导出，请检查浏览器设置后重试。'); }
  const originalTitle = document.title;
  const filename = noteExportFilename(note.title, 'pdf').slice(0, -4);
  let restoreTitle = false;
  let cleanupTimer: number | undefined;
  const cleanup = () => {
    window.clearTimeout(cleanupTimer);
    signal.removeEventListener('abort', cleanup);
    frame.remove();
    if (restoreTitle && document.title === filename) document.title = originalTitle;
    restoreTitle = false;
  };
  signal.addEventListener('abort', cleanup, { once: true });
  try {
    target.open();
    target.write('<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"></head><body></body></html>');
    target.close();
    target.title = filename;
    const base = target.createElement('base'); base.href = document.baseURI; target.head.append(base);
    const styles = Array.from(document.querySelectorAll<HTMLStyleElement | HTMLLinkElement>('style,link[rel="stylesheet"]')).map(source => {
      const clone = source.cloneNode(true) as HTMLStyleElement | HTMLLinkElement;
      const ready = clone instanceof HTMLLinkElement ? new Promise<void>((resolve, reject) => {
        clone.addEventListener('load', () => resolve(), { once: true });
        clone.addEventListener('error', () => reject(new Error('PDF 样式加载失败，请刷新后重试。')), { once: true });
      }) : Promise.resolve();
      target.head.append(clone);
      return ready;
    });
    const printStyles = target.createElement('style'); printStyles.textContent = PRINT_STYLES; target.head.append(printStyles);
    const main = target.createElement('main'); main.className = 'note-print-document';
    const title = target.createElement('h1'); title.className = 'note-print-title'; title.textContent = note.title;
    main.append(title);
    const meta = target.createElement('p'); meta.className = 'note-print-meta';
    const updated = new Date(note.updatedAt);
    meta.textContent = [note.author, Number.isNaN(updated.getTime()) ? '' : `更新于 ${updated.toLocaleDateString('zh-CN')}`].filter(Boolean).join(' · ');
    main.append(meta, copy);
    if (note.tags.length) {
      const tags = target.createElement('p'); tags.className = 'note-print-tags'; tags.textContent = note.tags.map(tag => `#${tag}`).join('  '); main.append(tags);
    }
    target.body.append(main);
    const images = Array.from(copy.querySelectorAll('img')).map(image => {
      image.loading = 'eager';
      if (image.complete) return Promise.resolve();
      return new Promise<void>(resolve => { image.addEventListener('load', () => resolve(), { once: true }); image.addEventListener('error', () => resolve(), { once: true }); });
    });
    // Font loading starts after the imported styles have laid out the copy.
    await waitFor(Promise.all([...styles, ...images]), signal, '图片或样式准备超时，请检查网络后重试。');
    await waitFor(target.fonts.ready, signal, '字体准备超时，请稍后重试。');
    signal.throwIfAborted();
    copy.querySelectorAll<HTMLImageElement>('img').forEach(image => {
      if (!image.naturalWidth) { const missing = target.createElement('p'); missing.textContent = `［图片未能加载：${image.alt || '图片'}］`; image.replaceWith(missing); }
    });
    copy.querySelectorAll<HTMLElement>('.katex-display').forEach(formula => {
      if (formula.scrollWidth > formula.clientWidth && formula.clientWidth > 0) formula.style.fontSize = `${11 * formula.clientWidth / formula.scrollWidth}pt`;
    });
    printWindow.addEventListener('afterprint', cleanup, { once: true });
    cleanupTimer = window.setTimeout(cleanup, 10 * 60_000);
    document.title = filename; restoreTitle = true;
    printWindow.focus();
    printWindow.print();
    return cleanup;
  } catch (error) { cleanup(); throw error; }
}
