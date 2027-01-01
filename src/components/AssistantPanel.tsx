import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Brain, Check, History, LoaderCircle, Plus, Send, Sparkles, Square, Trash2, Undo2, X } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { apiRequest, type SessionUser } from '../lib/api';
import { parseNoteLocation } from '../lib/noteLocation';
import type { AssistantLayout } from '../lib/useAssistantLayout';
import './assistant.css';

type Message = { id: string; role: 'user' | 'assistant'; content: string; createdAt: string };
type Memory = { key: string; content: string; updatedAt: string };
type Action = { id: string; label: string; createdAt: string; undoneAt: string | null };
type State = { configured: boolean; model: string; busy: boolean; messages: Message[]; memory: Memory[]; actions: Action[] };

export default function AssistantPanel({ user, noteId, noteTitle, open, layout, onClose, onChanged, onOpenNote, onLogin }: { user: SessionUser | null; noteId: string | null; noteTitle?: string; open: boolean; layout: AssistantLayout; onClose: () => void; onChanged: () => void; onOpenNote: (id: string, heading?: string) => void; onLogin: () => void }) {
  const [state, setState] = useState<State>();
  const [tab, setTab] = useState<'chat' | 'memory' | 'actions'>('chat');
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [status, setStatus] = useState('');
  const [stream, setStream] = useState('');
  const [error, setError] = useState('');
  const controllerRef = useRef<AbortController>();
  const messagesRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const changedRef = useRef(onChanged); changedRef.current = onChanged;
  const working = busy || !!state?.busy;
  const load = useCallback(async () => {
    if (!user) return;
    try { const next = await apiRequest<State>('/assistant'); setState(next); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'AI 状态读取失败'); }
  }, [user?.id]);
  useEffect(() => { void load(); return () => controllerRef.current?.abort(); }, [load]);
  useEffect(() => { if (open) void load(); }, [open, load]);
  useEffect(() => {
    if (!state?.busy || busy) return;
    const timer = setInterval(() => { void load(); }, 2000);
    return () => clearInterval(timer);
  }, [state?.busy, busy, load]);
  useEffect(() => { const element = messagesRef.current; if (element) element.scrollTop = element.scrollHeight; }, [state?.messages, stream, status, tab]);
  const send = async (text = input) => {
    if (!text.trim() || working || !user || !state?.configured) return;
    setInput(''); setError(''); setBusy(true); setStream(''); setStatus('正在思考…'); setTab('chat');
    const controller = new AbortController(); controllerRef.current = controller;
    let changed = false;
    try {
      const response = await fetch('/api/assistant/chat', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message: text.trim(), noteId }), signal: controller.signal });
      if (!response.ok) { const body = await response.json().catch(() => ({})); if (response.status === 401) window.dispatchEvent(new Event('session-expired')); throw new Error(body.error || 'AI 请求失败'); }
      if (!response.body) throw new Error('连接未返回内容，请重试。');
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '', completed = false;
      const consume = (event: string) => {
        const kind = event.split('\n').find(line => line.startsWith('event:'))?.slice(6).trim();
        const line = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n');
        if (!line) return;
        const value = JSON.parse(line);
        if (kind === 'user' || kind === 'message') {
          setState(previous => previous ? { ...previous, messages: [...previous.messages.filter(m => m.id !== value.id), value] } : previous);
          if (kind === 'message') setStream('');
        } else if (kind === 'delta') setStream(previous => previous + value.content);
        else if (kind === 'status') setStatus(value.text);
        else if (kind === 'memory') setState(previous => previous ? { ...previous, memory: value } : previous);
        else if (kind === 'action') { changed = true; setState(previous => previous ? { ...previous, actions: [value, ...previous.actions] } : previous); changedRef.current(); }
        else if (kind === 'error') setError(value.message);
        else if (kind === 'done') { completed = true; changed ||= value.changed; setState(previous => previous ? { ...previous, busy: false, memory: value.memory, actions: value.actions } : previous); }
      };
      for (;;) {
        const { done, value } = await reader.read();
        buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
        const events = buffer.replace(/\r\n/g, '\n').split('\n\n'); buffer = events.pop() || '';
        for (const event of events) consume(event);
        if (done) break;
      }
      if (!completed) throw new Error('连接已中断，已完成的操作可在记录中查看。');
    } catch (cause) { if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'AI 连接失败'); }
    finally {
      if (!controller.signal.aborted) { setBusy(false); setStatus(''); setStream(''); if (changed) changedRef.current(); void load(); textareaRef.current?.focus(); }
    }
  };
  const mutate = async (run: () => Promise<unknown>, changed = false) => {
    if (mutating || working) return;
    setMutating(true); setError('');
    try { await run(); await load(); if (changed) changedRef.current(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '操作失败'); }
    finally { setMutating(false); }
  };
  const markdown = (content: string) => <ReactMarkdown remarkPlugins={[remarkGfm, remarkMath]} rehypePlugins={[[rehypeKatex, { strict: false, throwOnError: false }]]} components={{ a: ({ node: _node, href, children, ...props }) => <a {...props} href={href} target={href?.startsWith('http') ? '_blank' : undefined} rel="noopener noreferrer" onClick={event => { if (href?.startsWith('#note/')) { event.preventDefault(); const target = parseNoteLocation(href); if (target.id) onOpenNote(target.id, target.heading); } }}>{children}</a>, img: () => null }}>{content}</ReactMarkdown>;

  return <aside className="assistant-panel" hidden={!open} aria-label="AI 知识库管理员">
    <div className={`assistant-resizer ${layout.resizing ? 'is-resizing' : ''}`} role="separator" aria-label="调整 AI 对话宽度" aria-orientation="vertical" aria-valuemin={layout.minimumWidth} aria-valuemax={layout.maximumWidth} aria-valuenow={layout.width} tabIndex={0} hidden={layout.isMobile} title="拖动调整对话宽度，双击恢复默认" {...layout.resizeProps}/>
    <header className="assistant-header"><span className="assistant-avatar"><Sparkles size={20}/></span><div><strong>知知 <span>AI 管理员</span></strong><small>DeepSeek · {state?.model || 'Flash'}</small></div><button className="assistant-icon" aria-label="关闭 AI 对话" onClick={onClose}><X size={18}/></button></header>
    <nav className="assistant-tabs" aria-label="AI 面板"><button className={tab === 'chat' ? 'active' : ''} onClick={() => setTab('chat')}><Sparkles size={14}/>对话</button><button className={tab === 'memory' ? 'active' : ''} onClick={() => setTab('memory')}><Brain size={14}/>记忆{state?.memory.length ? <span>{state.memory.length}</span> : null}</button><button className={tab === 'actions' ? 'active' : ''} onClick={() => setTab('actions')}><History size={14}/>操作记录</button></nav>
    {!user ? <div className="assistant-empty"><Sparkles size={30}/><h3>让知识有人打理</h3><p>我可以陪你阅读、记住你的偏好，也可以整理目录和笔记。</p><button className="button primary" onClick={onLogin}>登录后开始对话</button></div> : <>
      {tab === 'chat' && <>
        <div className="assistant-conversation" ref={messagesRef} aria-label="AI 对话记录" aria-live="polite">
          {!state && !error && <p className="assistant-loading">正在连接管理员…</p>}
          {state && !state.configured && <div className="assistant-config"><strong>连接你的 DeepSeek</strong><p>在服务器的 .env 中填写 DEEPSEEK_BASE_URL、DEEPSEEK_API_KEY，模型默认使用 deepseek-flash，重启服务后即可对话。</p></div>}
          {state && !state.messages.length && <div className="assistant-welcome"><span>✦</span><h3>你好，我是知知</h3><p>一起把零散的笔记，整理成有脉络的知识。</p><div>{['看看知识库目录，给我一些整理建议', '总结当前笔记的重点', '记住：整理笔记时使用简洁的中文标题'].map(text => <button key={text} disabled={working || !state.configured} onClick={() => { void send(text); }}>{text}<Send size={12}/></button>)}</div></div>}
          {state?.messages.map(message => <div className={`assistant-message ${message.role}`} key={message.id}><small>{message.role === 'user' ? '你' : '知知'}</small><div className="assistant-message-body">{markdown(message.content)}</div></div>)}
          {stream && <div className="assistant-message assistant"><small>知知</small><div className="assistant-message-body">{markdown(stream)}</div></div>}
          {working && <div className="assistant-working" role="status"><LoaderCircle size={14}/>{status || '正在处理当前对话…'}</div>}
        </div>
        <div className="assistant-compose">
          {noteId && <div className="assistant-context" title={noteTitle}><BookOpen size={12}/><span>当前笔记：{noteTitle || '正在读取'}</span></div>}
          <textarea ref={textareaRef} aria-label="给 AI 管理员发送消息" placeholder="聊聊这篇笔记，或让我帮你整理…" value={input} maxLength={16000} onChange={event => setInput(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}/>
          <div className="assistant-compose-actions"><button className="assistant-new" disabled={working || mutating || !state?.messages.length} onClick={() => { void mutate(() => apiRequest('/assistant/messages', { method: 'DELETE' })); }} title="清空对话，保留长期记忆"><Plus size={14}/>新对话</button>{working ? <button className="assistant-send" onClick={() => { void apiRequest('/assistant/stop', { method: 'POST' }).catch(cause => setError(cause.message)); }}><Square size={13}/>停止</button> : <button className="assistant-send" disabled={!input.trim() || !state?.configured} onClick={() => { void send(); }}><Send size={14}/>发送</button>}</div>
          <small className="assistant-permissions">{user.role === 'admin' ? '可管理全库 · 修改可在操作记录中撤销' : '可整理本人及协作笔记 · 记忆与批注仅自己可见'}</small>
        </div>
      </>}
      {tab === 'memory' && <div className="assistant-secondary"><p>我会记住你的命名偏好、研究方向和整理规则，新对话也能接着用。你也可以直接说「记住」或「忘记」。</p>{!state?.memory.length && <div className="assistant-secondary-empty"><Brain size={28}/><span>还没有长期记忆</span></div>}{state?.memory.map(item => <div className="assistant-memory" key={item.key}><strong>{item.key}</strong><p>{item.content}</p><button className="assistant-icon" disabled={working || mutating} aria-label={`忘记 ${item.key}`} onClick={() => { void mutate(() => apiRequest(`/assistant/memory?key=${encodeURIComponent(item.key)}`, { method: 'DELETE' })); }}><Trash2 size={14}/></button></div>)}</div>}
      {tab === 'actions' && <div className="assistant-secondary"><p>每次笔记和目录修改都保留恢复记录。相关内容后来发生变化时，会保护最新版本。</p>{!state?.actions.length && <div className="assistant-secondary-empty"><History size={28}/><span>还没有修改记录</span></div>}{state?.actions.map(action => <div className="assistant-action" key={action.id}><span className="assistant-action-icon"><Check size={14}/></span><div><strong>{action.label}</strong><small>{new Date(action.createdAt).toLocaleString('zh-CN')}</small></div><button disabled={!!action.undoneAt || working || mutating} onClick={() => { void mutate(() => apiRequest(`/assistant/actions/${action.id}/undo`, { method: 'POST' }), true); }}>{action.undoneAt ? '已撤销' : <><Undo2 size={13}/>撤销</>}</button></div>)}</div>}
    </>}
    {error && <div className="assistant-error" role="alert">{error}<button onClick={() => { void load(); }}>刷新</button></div>}
  </aside>;
}
