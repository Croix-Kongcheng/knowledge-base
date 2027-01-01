import { useEffect, useRef, useState } from 'react';
import './MermaidDiagram.css';

interface MermaidDiagramProps {
  source: string;
  className?: string;
  onRender?: () => void;
}

type Mermaid = (typeof import('mermaid'))['default'];
let mermaidModule: Promise<Mermaid> | undefined;
let renderQueue: Promise<unknown> = Promise.resolve();
let diagramSequence = 0;

function loadMermaid() {
  // Loading diagrams must not add the parser and layout engines to the initial
  // workspace bundle. Retry a failed chunk request when another diagram opens.
  mermaidModule ??= import('mermaid').then(module => module.default).catch(error => {
    mermaidModule = undefined;
    throw error;
  });
  return mermaidModule;
}

function currentTheme() {
  return document.documentElement.dataset.theme === 'obsidian';
}

function renderDiagram(source: string, dark: boolean) {
  // Mermaid configuration is global. Keep initialization and its asynchronous
  // render together so simultaneous diagrams cannot exchange theme settings.
  const render = renderQueue.then(async () => {
    const mermaid = await loadMermaid();
    mermaid.initialize({
      startOnLoad: false,
      securityLevel: 'strict',
      suppressErrorRendering: true,
      htmlLabels: false,
      maxTextSize: 100_000,
      maxEdges: 2_000,
      theme: 'base',
      fontFamily: 'Inter, "PingFang SC", "Microsoft YaHei", sans-serif',
      secure: ['secure', 'securityLevel', 'startOnLoad', 'suppressErrorRendering', 'htmlLabels', 'maxTextSize', 'maxEdges', 'theme', 'themeVariables', 'fontFamily'],
      themeVariables: dark ? {
        darkMode: true,
        background: '#1e1e1e',
        primaryColor: '#3b324e', primaryTextColor: '#dadada', primaryBorderColor: '#ad93ed',
        secondaryColor: '#293a32', secondaryTextColor: '#dadada', secondaryBorderColor: '#82bca3',
        tertiaryColor: '#293342', tertiaryTextColor: '#dadada', tertiaryBorderColor: '#8eace0',
        lineColor: '#a6a0b0', textColor: '#dadada',
        mainBkg: '#3b324e', nodeBorder: '#ad93ed',
        clusterBkg: '#242424', clusterBorder: '#59545f',
        titleColor: '#dadada', edgeLabelBackground: '#242424',
        actorBkg: '#3b324e', actorBorder: '#ad93ed', actorTextColor: '#dadada', actorLineColor: '#858585',
        signalColor: '#dadada', signalTextColor: '#dadada', labelBoxBkgColor: '#2b2b2b', labelTextColor: '#dadada',
        noteBkgColor: '#293342', noteTextColor: '#dadada', noteBorderColor: '#8eace0',
        fontSize: '14px',
      } : {
        darkMode: false,
        background: '#ffffff',
        primaryColor: '#ece6f7', primaryTextColor: '#343438', primaryBorderColor: '#8064d4',
        secondaryColor: '#e7f3ed', secondaryTextColor: '#343438', secondaryBorderColor: '#4f9d82',
        tertiaryColor: '#eaf0fa', tertiaryTextColor: '#343438', tertiaryBorderColor: '#7295cb',
        lineColor: '#777080', textColor: '#343438',
        mainBkg: '#ece6f7', nodeBorder: '#8064d4',
        clusterBkg: '#f5f5f7', clusterBorder: '#d0cadb',
        titleColor: '#343438', edgeLabelBackground: '#ffffff',
        actorBkg: '#ece6f7', actorBorder: '#8064d4', actorTextColor: '#343438', actorLineColor: '#8a8a93',
        signalColor: '#343438', signalTextColor: '#343438', labelBoxBkgColor: '#f5f5f7', labelTextColor: '#343438',
        noteBkgColor: '#eaf0fa', noteTextColor: '#343438', noteBorderColor: '#7295cb',
        fontSize: '14px',
      },
    });
    const id = `zhiyu-mermaid-${++diagramSequence}`;
    try {
      const { svg } = await mermaid.render(id, source);
      // Strict mode sanitizes labels. Do not bind Mermaid click callbacks or
      // follow links embedded in shared Markdown diagrams.
      const parsed = new DOMParser().parseFromString(svg, 'image/svg+xml');
      if (parsed.querySelector('parsererror') || parsed.documentElement.localName !== 'svg') throw new Error('图表输出无效');
      parsed.querySelectorAll('script, iframe, object, embed').forEach(element => element.remove());
      parsed.querySelectorAll('*').forEach(element => {
        for (const attribute of Array.from(element.attributes)) {
          if (/^on/i.test(attribute.name)) element.removeAttribute(attribute.name);
          if (/^(?:href|xlink:href)$/i.test(attribute.name) && !attribute.value.startsWith('#')) element.removeAttribute(attribute.name);
        }
      });
      parsed.querySelectorAll('a').forEach(link => link.replaceWith(...Array.from(link.childNodes)));
      const bounds = parsed.documentElement.getAttribute('viewBox')?.split(/[\s,]+/).map(Number);
      if (bounds?.length === 4 && bounds.every(Number.isFinite) && bounds[2] > 0 && bounds[3] > 0) {
        // Mermaid normally scales to 100% of the article. Keep its natural
        // layout width so long labels stay readable and wide diagrams scroll.
        parsed.documentElement.setAttribute('width', String(bounds[2]));
        parsed.documentElement.setAttribute('height', String(bounds[3]));
      }
      parsed.documentElement.setAttribute('role', 'img');
      parsed.documentElement.setAttribute('aria-label', 'Mermaid 图表');
      return new XMLSerializer().serializeToString(parsed.documentElement);
    } finally {
      // A failed render may leave Mermaid's temporary measuring container.
      document.getElementById(`d${id}`)?.remove();
    }
  });
  renderQueue = render.catch(() => undefined);
  return render;
}

export default function MermaidDiagram({ source, className = '', onRender }: MermaidDiagramProps) {
  const root = useRef<HTMLDivElement>(null);
  const onRenderRef = useRef(onRender);
  onRenderRef.current = onRender;
  const [visible, setVisible] = useState(false);
  const [dark, setDark] = useState(currentTheme);
  const [result, setResult] = useState<{ svg?: string; error?: string }>({});

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const exportDiagram = (event: Event) => {
      const detail = (event as CustomEvent<{ render?: Promise<string> }>).detail;
      detail.render = source.length > 100_000 ? Promise.reject(new Error('图表内容过长')) : renderDiagram(source, false);
    };
    element.addEventListener('note-export-diagram', exportDiagram);
    return () => element.removeEventListener('note-export-diagram', exportDiagram);
  }, [source]);

  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '300px' });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const observer = new MutationObserver(() => setDark(currentTheme()));
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    setResult({});
    const definition = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
    const rendering = definition.length > 100_000
      ? Promise.reject(new Error('图表内容超过 100,000 个字符，请拆分为多个图表。'))
      : renderDiagram(definition, dark);
    rendering.then(svg => {
      if (!cancelled) setResult({ svg });
    }).catch(error => {
      if (!cancelled) setResult({ error: error instanceof Error ? error.message.split('\n')[0].slice(0, 240) : '请检查 Mermaid 语法。' });
    });
    return () => { cancelled = true; };
  }, [source, dark, visible]);

  useEffect(() => {
    onRenderRef.current?.();
  }, [result]);

  return <div ref={root} className={`markdown-mermaid ${className}`.trim()} data-mermaid-theme={dark ? 'dark' : 'light'}>
    {result.svg ? <div className="markdown-mermaid-canvas" dangerouslySetInnerHTML={{ __html: result.svg }} /> : result.error ? <div className="markdown-mermaid-error" role="status">
      <strong>图表暂时无法渲染</strong>
      <span>请检查 Mermaid 语法；原始内容已保留。</span>
      <small>{result.error}</small>
      <details><summary>查看 Mermaid 源码</summary><pre><code>{source}</code></pre></details>
    </div> : <div className="markdown-mermaid-loading" role="status">正在绘制图表…</div>}
  </div>;
}
