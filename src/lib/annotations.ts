import { apiRequest } from './api';

export const ANNOTATION_COLORS = { yellow: '#e9b949', green: '#46b883', blue: '#56a3e8', pink: '#e57d9b', purple: '#a68bed' } as const;
export type AnnotationColor = keyof typeof ANNOTATION_COLORS;
export type AnnotationKind = 'highlight' | 'underline' | 'note';
export interface TextAnchor { quote: string; prefix: string; suffix: string; start: number; end: number }
export interface Annotation { id: string; noteId: string; kind: AnnotationKind; color: AnnotationColor; comment: string; anchor: TextAnchor; revision: number; createdAt: string; updatedAt: string }
export type AnnotationDraft = Pick<Annotation, 'kind' | 'color' | 'comment' | 'anchor'>;
const route = (noteId: string) => `/notes/${encodeURIComponent(noteId)}/annotations`;
export const annotationsApi = {
  list: (noteId: string) => apiRequest<{ annotations: Annotation[] }>(route(noteId)),
  save: (noteId: string, draft: AnnotationDraft, existing?: Annotation) => apiRequest<{ annotation: Annotation }>(`${route(noteId)}${existing ? `/${existing.id}` : ''}`, { method: existing ? 'PATCH' : 'POST', body: JSON.stringify({ ...draft, ...(existing ? { revision: existing.revision } : {}) }) }),
  remove: (annotation: Annotation) => apiRequest(`${route(annotation.noteId)}/${annotation.id}`, { method: 'DELETE', body: JSON.stringify({ revision: annotation.revision }) }),
};

export function textMap(root: HTMLElement) {
  const nodes: { node: Text; start: number; end: number }[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode: node => node.parentElement?.closest('button,script,style,.katex-mathml,svg') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT });
  let text = '', node;
  while ((node = walker.nextNode())) { const start = text.length; text += node.textContent || ''; nodes.push({ node: node as Text, start, end: text.length }); }
  return { text, nodes };
}

export function captureAnchor(root: HTMLElement, range: Range): TextAnchor | null {
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer) || range.collapsed) return null;
  const { text, nodes } = textMap(root);
  let start = -1, end = -1;
  for (const part of nodes) {
    if (!range.intersectsNode(part.node)) continue;
    const from = range.startContainer === part.node ? range.startOffset : 0;
    const to = range.endContainer === part.node ? range.endOffset : part.node.length;
    if (to <= from) continue;
    if (start < 0) start = part.start + from;
    end = part.start + to;
  }
  const quote = text.slice(start, end);
  if (start < 0 || !quote.trim() || quote.length > 20000) return null;
  return { quote, start, end, prefix: text.slice(Math.max(0, start - 64), start), suffix: text.slice(end, end + 64) };
}

export function resolveAnchor(root: HTMLElement, anchor: TextAnchor, mapping = textMap(root)): Range | null {
  const { text, nodes } = mapping;
  let start = -1;
  const candidates: number[] = [];
  for (let at = text.indexOf(anchor.quote); at >= 0; at = text.indexOf(anchor.quote, at + 1)) { candidates.push(at); if (candidates.length > 1000) break; }
  if (candidates.length === 1) start = candidates[0];
  else if (candidates.length > 1) {
    const scored = candidates.map(at => {
      let score = 0;
      for (let i = 1; i <= anchor.prefix.length && at - i >= 0; i++) { if (anchor.prefix[anchor.prefix.length - i] !== text[at - i]) break; score++; }
      for (let i = 0; i < anchor.suffix.length; i++) { if (anchor.suffix[i] !== text[at + anchor.quote.length + i]) break; score++; }
      return { at, score };
    }).sort((a, b) => b.score - a.score);
    // Ambiguous repeated text remains detached instead of marking the wrong idea.
    if (scored[0].score > scored[1].score) start = scored[0].at;
    else if (text.slice(anchor.start, anchor.end) === anchor.quote && scored.some(c => c.at === anchor.start && c.score === scored[0].score)) start = anchor.start;
  }
  if (start < 0) return null;
  const end = start + anchor.quote.length;
  const from = nodes.find(n => start >= n.start && start < n.end), to = nodes.find(n => end > n.start && end <= n.end);
  if (!from || !to) return null;
  const range = document.createRange(); range.setStart(from.node, start - from.start); range.setEnd(to.node, end - to.start);
  return range;
}
