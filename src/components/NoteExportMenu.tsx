import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown, Download, FileText, LoaderCircle, Printer, X } from 'lucide-react';
import type { ImportedNote } from '../lib/importer';
import { downloadNoteMarkdown, printNotePdf } from '../lib/noteExport';
import './note-export.css';

export default function NoteExportMenu({ note, articleRef }: { note: ImportedNote; articleRef: RefObject<HTMLElement> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const id = useId();
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const controller = useRef<AbortController>();
  const cleanupPrint = useRef<() => void>();
  useEffect(() => () => { controller.current?.abort(); cleanupPrint.current?.(); }, []);
  useEffect(() => {
    if (!open) return;
    menuRef.current?.querySelector('button')?.focus();
    const outside = (event: Event) => {
      if (!menuRef.current?.contains(event.target as Node) && !buttonRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const close = () => setOpen(false);
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('focusin', outside);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true); document.removeEventListener('focusin', outside);
      window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true);
    };
  }, [open]);
  const toggle = () => {
    const box = buttonRef.current?.getBoundingClientRect();
    if (box) setPosition({ top: Math.min(box.bottom + 7, Math.max(12, innerHeight - 150)), left: Math.max(12, Math.min(box.right - 224, innerWidth - 236)) });
    setOpen(previous => !previous);
  };
  const markdown = () => {
    setOpen(false); setError(''); buttonRef.current?.focus();
    try { downloadNoteMarkdown(note); } catch { setError('Markdown 下载失败，请重试。'); }
  };
  const pdf = async () => {
    if (pending.current || !articleRef.current) return;
    pending.current = true; setBusy(true); setError(''); setOpen(false);
    cleanupPrint.current?.();
    const abort = new AbortController(); controller.current = abort;
    try { cleanupPrint.current = await printNotePdf(note, articleRef.current, abort.signal); }
    catch (cause) { if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : 'PDF 导出失败，请稍后重试。'); }
    finally { pending.current = false; if (!abort.signal.aborted) { setBusy(false); buttonRef.current?.focus(); } }
  };

  return <>
    <button ref={buttonRef} type="button" className="kr-command note-export-toggle" aria-label="导出笔记" title={busy ? '正在准备 PDF…' : '导出笔记'} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} aria-busy={busy} disabled={busy} onClick={toggle} onKeyDown={event => { if (event.key === 'ArrowDown' && !open) { event.preventDefault(); toggle(); } }}>{busy ? <LoaderCircle size={15} className="note-export-spinner"/> : <Download size={15}/>}<span>导出</span><ChevronDown size={12}/></button>
    {open && createPortal(<div ref={menuRef} id={id} className="note-export-popover" role="menu" aria-label="导出格式" style={position} onKeyDown={event => {
      if (event.key === 'Escape') { event.preventDefault(); setOpen(false); buttonRef.current?.focus(); }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        const buttons = Array.from(menuRef.current?.querySelectorAll('button') || []);
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
        buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length]?.focus();
      }
    }}><button type="button" role="menuitem" onClick={markdown}><FileText size={18}/><span><strong>Markdown (.md)</strong><small>下载笔记原文</small></span></button><button type="button" role="menuitem" onClick={() => { void pdf(); }}><Printer size={18}/><span><strong>PDF (.pdf)</strong><small>打印并另存为 PDF</small></span></button></div>, document.body)}
    {(error || busy) && createPortal(<div className={`note-export-notice ${error ? 'is-error' : ''}`} role={error ? 'alert' : 'status'}>{busy && <LoaderCircle size={16} className="note-export-spinner"/>}<span>{error || '正在准备 PDF，稍后请选择“另存为 PDF”…'}</span>{error && <button type="button" aria-label="关闭导出提示" onClick={() => setError('')}><X size={16}/></button>}</div>, document.body)}
  </>;
}
