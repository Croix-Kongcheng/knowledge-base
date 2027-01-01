import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { Check, Highlighter, LoaderCircle, MessageSquareText, StickyNote, Trash2, Underline, X } from 'lucide-react';
import { ANNOTATION_COLORS, annotationsApi, captureAnchor, resolveAnchor, textMap, type Annotation, type AnnotationColor, type AnnotationDraft, type AnnotationKind } from '../lib/annotations';
import './annotations.css';

type HighlightRegistry = { set: (name: string, highlight: unknown) => void; delete: (name: string) => void };
const labels: Record<AnnotationColor, string> = { yellow: '黄色', green: '绿色', blue: '蓝色', pink: '粉色', purple: '紫色' };

export default function NoteAnnotations({ noteId, revision, userId, articleRef, contentKey }: { noteId: string; revision?: number; userId?: string; articleRef: RefObject<HTMLElement>; contentKey: string }) {
  const [items, setItems] = useState<Annotation[]>([]);
  const [ready, setReady] = useState(false);
  const [listOpen, setListOpen] = useState(false);
  const [draft, setDraft] = useState<AnnotationDraft | null>(null);
  const [existing, setExisting] = useState<Annotation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const [detached, setDetached] = useState<string[]>([]);
  const [fallbackRects, setFallbackRects] = useState<{ id: string; color: string; kind: string; top: number; left: number; width: number; height: number }[]>([]);
  const ranges = useRef(new Map<string, Range>());
  const popupRef = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const identity = useRef(`${userId}:${noteId}`); identity.current = `${userId}:${noteId}`;
  const prefix = `annotation${useId().replace(/[^a-z0-9]/gi, '')}`;
  const close = useCallback(() => { setDraft(null); setExisting(undefined); }, []);
  const load = useCallback(async () => {
    const current = ++generation.current;
    if (!userId) { setItems([]); setReady(true); return; }
    try { const result = await annotationsApi.list(noteId); if (current === generation.current) { setItems(result.annotations); setReady(true); setError(''); } }
    catch (cause) { if (current === generation.current) { setReady(true); setError(cause instanceof Error ? cause.message : '批注读取失败'); } }
  }, [noteId, userId]);
  useEffect(() => { setItems([]); setReady(false); setListOpen(false); close(); void load(); return () => { generation.current++; }; }, [load, close]);
  useEffect(() => {
    const refresh = (event: Event) => { if ((event as CustomEvent).detail?.noteId === noteId) void load(); };
    window.addEventListener('annotations-changed', refresh);
    const focus = () => { void load(); };
    window.addEventListener('focus', focus);
    return () => { window.removeEventListener('annotations-changed', refresh); window.removeEventListener('focus', focus); };
  }, [noteId, load]);

  useEffect(() => {
    const root = articleRef.current;
    if (!root) return;
    const registry = (CSS as unknown as { highlights?: HighlightRegistry }).highlights;
    const Highlight = (window as unknown as { Highlight?: new (...ranges: Range[]) => unknown }).Highlight;
    const names: string[] = [];
    let frame = 0;
    const draw = () => {
      names.forEach(name => registry?.delete(name)); names.length = 0;
      const next = new Map<string, Range>(), lost: string[] = [];
      const mapping = textMap(root);
      const groups = new Map<string, Range[]>();
      const rects: typeof fallbackRects = [];
      for (const item of items) {
        const range = resolveAnchor(root, item.anchor, mapping);
        if (!range) { lost.push(item.id); continue; }
        next.set(item.id, range);
        const name = `${prefix}-${item.kind === 'underline' ? 'underline' : 'highlight'}-${item.color}`;
        groups.set(name, [...(groups.get(name) || []), range]);
        if (!registry || !Highlight) for (const rect of range.getClientRects()) rects.push({ id: item.id, color: ANNOTATION_COLORS[item.color], kind: item.kind, top: rect.top, left: rect.left, width: rect.width, height: rect.height });
      }
      ranges.current = next; setDetached(lost); setFallbackRects(rects);
      if (registry && Highlight) for (const [name, group] of groups) { registry.set(name, new Highlight(...group)); names.push(name); }
    };
    const schedule = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(draw); };
    draw();
    const observer = new MutationObserver(schedule); observer.observe(root, { subtree: true, childList: true, characterData: true });
    const resize = new ResizeObserver(schedule); resize.observe(root);
    root.addEventListener('load', schedule, true);
    if (!registry || !Highlight) { window.addEventListener('scroll', schedule, true); window.addEventListener('resize', schedule); }
    return () => { cancelAnimationFrame(frame); observer.disconnect(); resize.disconnect(); root.removeEventListener('load', schedule, true); window.removeEventListener('scroll', schedule, true); window.removeEventListener('resize', schedule); names.forEach(name => registry?.delete(name)); ranges.current.clear(); };
  }, [items, articleRef, contentKey, revision, prefix]);

  const place = useCallback((rect?: DOMRect) => {
    const width = Math.min(340, window.innerWidth - 24);
    setPosition({ left: Math.max(12, Math.min(rect?.left || window.innerWidth / 2 - width / 2, window.innerWidth - width - 12)), top: Math.max(12, Math.min((rect?.bottom || 80) + 9, window.innerHeight - 320)) });
  }, []);
  const openItem = useCallback((item: Annotation, jump = false) => {
    const range = ranges.current.get(item.id);
    if (jump && range) { const parent = range.startContainer.parentElement; parent?.scrollIntoView({ block: 'center', behavior: 'instant' }); }
    setExisting(item); setDraft({ kind: item.kind, color: item.color, comment: item.comment, anchor: item.anchor }); setError(''); place(range?.getBoundingClientRect());
  }, [place]);
  useEffect(() => {
    const root = articleRef.current;
    if (!root || !userId) return;
    let timer: ReturnType<typeof setTimeout>;
    const select = (event?: Event) => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const selection = window.getSelection();
        if (selection && !selection.isCollapsed && selection.rangeCount) {
          const range = selection.getRangeAt(0), anchor = captureAnchor(root, range);
          if (!anchor) return;
          setExisting(undefined); setDraft({ kind: 'highlight', color: 'yellow', comment: '', anchor }); setError(''); place(range.getBoundingClientRect());
        } else if (event instanceof PointerEvent) {
          for (const item of items) {
            const range = ranges.current.get(item.id);
            if (range && [...range.getClientRects()].some(rect => event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom)) { openItem(item); break; }
          }
        }
      }, 20);
    };
    root.addEventListener('pointerup', select); root.addEventListener('keyup', select); root.addEventListener('touchend', select);
    return () => { clearTimeout(timer); root.removeEventListener('pointerup', select); root.removeEventListener('keyup', select); root.removeEventListener('touchend', select); };
  }, [articleRef, userId, items, place, openItem]);
  useEffect(() => {
    if (!draft) return;
    const dismiss = (event: PointerEvent) => {
      if (popupRef.current?.contains(event.target as Node)) return;
      close();
      // Drop the previous selection before pointerup can open that draft again.
      window.getSelection()?.removeAllRanges();
    };
    const keyboard = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    document.addEventListener('pointerdown', dismiss, true); document.addEventListener('keydown', keyboard);
    return () => { document.removeEventListener('pointerdown', dismiss, true); document.removeEventListener('keydown', keyboard); };
  }, [draft, close]);

  const save = async () => {
    if (!draft || busy) return;
    const targetIdentity = identity.current;
    setBusy(true); setError('');
    try {
      const { annotation } = await annotationsApi.save(noteId, draft, existing);
      if (identity.current !== targetIdentity) return;
      setItems(previous => [...previous.filter(item => item.id !== annotation.id), annotation]); close(); window.getSelection()?.removeAllRanges();
      window.dispatchEvent(new CustomEvent('annotations-changed', { detail: { noteId } }));
    } catch (cause) { if (identity.current === targetIdentity) setError(cause instanceof Error ? cause.message : '批注保存失败'); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!existing || busy) return;
    const targetIdentity = identity.current;
    setBusy(true);
    try { await annotationsApi.remove(existing); if (identity.current !== targetIdentity) return; setItems(previous => previous.filter(item => item.id !== existing.id)); close(); window.dispatchEvent(new CustomEvent('annotations-changed', { detail: { noteId } })); }
    catch (cause) { if (identity.current === targetIdentity) setError(cause instanceof Error ? cause.message : '批注删除失败'); }
    finally { setBusy(false); }
  };
  return <section className="annotations" aria-label="我的阅读批注">
    <style>{Object.entries(ANNOTATION_COLORS).map(([color, hex]) => `::highlight(${prefix}-highlight-${color}){background-color:${hex}55;color:inherit}::highlight(${prefix}-underline-${color}){text-decoration:underline;text-decoration-color:${hex};text-decoration-thickness:3px;text-underline-offset:4px}`).join('\n')}</style>
    <button className="annotation-list-toggle" onClick={() => setListOpen(value => !value)} aria-expanded={listOpen}><MessageSquareText size={15}/>我的批注 <span>{items.length}</span><small>{userId ? '划选正文即可标注' : '登录后可划选标注'}</small></button>
    {listOpen && <div className="annotation-list">{!ready ? <p role="status">正在读取批注…</p> : !items.length ? <p>还没有批注。划选喜欢的文字，添加高亮、下划线或便签。</p> : items.map(item => <button key={item.id} className="annotation-card" style={{ '--annotation-color': ANNOTATION_COLORS[item.color] } as CSSProperties} onClick={() => openItem(item, true)}><blockquote>{item.anchor.quote}</blockquote>{item.comment && <p>{item.comment}</p>}<small>{item.kind === 'underline' ? '下划线' : item.kind === 'note' ? '便签' : '高亮'}{detached.includes(item.id) ? ' · 原文已变化，暂未定位' : ' · 点击定位与编辑'}</small></button>)}</div>}
    {error && !draft && <p className="annotation-error" role="alert">{error}<button onClick={() => { void load(); }}>重试</button></p>}
    {fallbackRects.length > 0 && createPortal(<div aria-hidden="true" className="annotation-fallback">{fallbackRects.map((rect, index) => <i key={`${rect.id}-${index}`} style={{ position: 'fixed', top: rect.top, left: rect.left, width: rect.width, height: rect.height, background: rect.kind === 'underline' ? 'transparent' : `${rect.color}44`, borderBottom: rect.kind === 'underline' ? `3px solid ${rect.color}` : undefined }}/>)}</div>, document.body)}
    {draft && createPortal(<div ref={popupRef} role="dialog" aria-label={existing ? '编辑批注' : '添加批注'} className="annotation-popup" style={position}>
      <header><strong>{existing ? '编辑批注' : '标记这段内容'}</strong><button aria-label="关闭批注工具" onClick={close}><X size={16}/></button></header>
      <div className="annotation-kinds">{([['highlight', '高亮', Highlighter], ['underline', '下划线', Underline], ['note', '便签', StickyNote]] as const).map(([kind, label, Icon]) => <button key={kind} aria-pressed={draft.kind === kind} onClick={() => setDraft({ ...draft, kind: kind as AnnotationKind })}><Icon size={15}/>{label}</button>)}</div>
      <div className="annotation-colors" aria-label="批注颜色">{(Object.entries(ANNOTATION_COLORS) as [AnnotationColor, string][]).map(([color, hex]) => <button key={color} aria-label={labels[color]} aria-pressed={draft.color === color} style={{ background: hex }} onClick={() => setDraft({ ...draft, color })}>{draft.color === color && <Check size={15}/>}</button>)}</div>
      <blockquote>{draft.anchor.quote.slice(0, 130)}{draft.anchor.quote.length > 130 ? '…' : ''}</blockquote>
      <textarea aria-label="便签内容" placeholder="写下你的想法（选填）…" value={draft.comment} maxLength={20000} onChange={event => setDraft({ ...draft, comment: event.target.value })}/>
      {error && <p className="annotation-error" role="alert">{error}</p>}
      <footer>{existing && <button className="annotation-delete" disabled={busy} onClick={() => { void remove(); }}><Trash2 size={14}/>删除</button>}<button className="annotation-save" disabled={busy} onClick={() => { void save(); }}>{busy ? <LoaderCircle size={14} className="spin"/> : <Check size={14}/>}保存批注</button></footer>
    </div>, document.body)}
  </section>;
}
