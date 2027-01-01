import { assetIdFromReference } from './assets';
import { collectImportLinks } from './importLinks';
import type { ImportedNote } from './importer';
import { getNotePath } from './library';

type Lookup = Map<string, string | null>;
interface NoteLookup { paths: Lookup; names: Lookup; suffixes: Lookup }
interface SourceEdit { start: number; end: number; value: string }

const noteLookups = new WeakMap<ImportedNote[], NoteLookup>();
const NOTE_EXTENSION = /\.(?:md|markdown)$/i;

function decode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function normalizePath(value: string): string {
  const segments: string[] = [];
  for (const part of value.replace(/\\/g, '/').split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') segments.pop();
    else segments.push(part);
  }
  return segments.join('/').normalize('NFC').toLocaleLowerCase();
}

function add(map: Lookup, key: string, value: string): void {
  const normalized = normalizePath(key);
  if (!normalized) return;
  if (!map.has(normalized)) map.set(normalized, value);
  else if (map.get(normalized) !== value) map.set(normalized, null);
}

function addNote(index: NoteLookup, note: ImportedNote): void {
  const path = getNotePath(note);
  const withoutExtension = path.replace(NOTE_EXTENSION, '');
  add(index.paths, path, note.id);
  add(index.paths, withoutExtension, note.id);
  const segments = path.split('/');
  add(index.names, segments[segments.length - 1], note.id);
  add(index.names, segments[segments.length - 1].replace(NOTE_EXTENSION, ''), note.id);
  for (let start = 1; start < segments.length - 1; start++) {
    const suffix = segments.slice(start).join('/');
    add(index.suffixes, suffix, note.id);
    add(index.suffixes, suffix.replace(NOTE_EXTENSION, ''), note.id);
  }
  // An imported note's filename is authoritative; its heading/title may differ.
  if (!note.path) add(index.names, note.title, note.id);
}

function noteLookup(notes: ImportedNote[]): NoteLookup {
  let index = noteLookups.get(notes);
  if (!index) {
    index = { paths: new Map(), names: new Map(), suffixes: new Map() };
    for (const note of notes) addNote(index, note);
    noteLookups.set(notes, index);
  }
  return index;
}

function resolveNote(path: string, currentPath: string, index: NoteLookup): string | undefined {
  const folder = currentPath.slice(0, Math.max(0, currentPath.lastIndexOf('/')));
  const candidates = [
    ...(!path.startsWith('/') ? [normalizePath(`${folder}/${path}`)] : []),
    normalizePath(path),
  ];
  for (const candidate of candidates) {
    // A colliding exact path is not permission to guess another target.
    if (index.paths.has(candidate)) return index.paths.get(candidate) || undefined;
  }
  if (/^(?:\.{1,2}\/|\/)/.test(path)) return;
  const key = normalizePath(path);
  return (key.includes('/') ? index.suffixes.get(key) : index.names.get(key)) || undefined;
}

function assetLookup(note: ImportedNote): Lookup {
  const aliases: Lookup = new Map();
  for (const [alias, reference] of Object.entries(note.attachments || {})) {
    if (!assetIdFromReference(reference)) continue;
    const path = decode(alias);
    add(aliases, path, reference);
    add(aliases, path.replace(/\\/g, '/').split('/').pop() || path, reference);
  }
  return aliases;
}

function resolveAsset(path: string, currentPath: string, aliases: Lookup): string | undefined {
  const folder = currentPath.slice(0, Math.max(0, currentPath.lastIndexOf('/')));
  const candidates = [path, ...(!path.startsWith('/') ? [`${folder}/${path}`] : [])];
  for (const candidate of candidates) {
    const key = normalizePath(candidate);
    if (aliases.has(key)) return aliases.get(key) || undefined;
  }
  const basename = path.replace(/\\/g, '/').split('/').pop() || path;
  return aliases.get(normalizePath(basename)) || undefined;
}

function label(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\[/g, '\\[').replace(/\]/g, '\\]');
}

function plainText(text: string): string {
  return text.replace(/([\\`*_{}\[\]<>!|])/g, '\\$1');
}

/** Resolve Obsidian links against the current directory without rewriting saved Markdown. */
export function prepareNoteMarkdown(content: string, currentNote: ImportedNote, notes: ImportedNote[]): string {
  const links = collectImportLinks(content);
  if (!links.length) return content;
  const index = noteLookup(notes);
  const currentPath = getNotePath(currentNote);
  const assets = assetLookup(currentNote);
  const edits: SourceEdit[] = [];
  for (const link of links) {
    const raw = link.target.trim().replace(/^<|>$/g, '');
    // Persisted internal links, assets and external schemes already have an owner.
    if (!raw || /^#note\//i.test(raw) || /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(raw)) continue;
    const hash = raw.indexOf('#');
    const path = decode(hash < 0 ? raw : raw.slice(0, hash)).trim().replace(/\\([\p{P}\p{S}])/gu, '$1');
    const anchor = hash < 0 ? undefined : decode(raw.slice(hash + 1)).trim();
    // Block references need block IDs, not heading IDs. Keep their readable text
    // until the reader supports them rather than sending users to a wrong section.
    if (anchor?.startsWith('^')) {
      if (link.wiki) edits.push({ start: link.start, end: link.end, value: plainText(link.label || raw) });
      continue;
    }
    const id = path ? resolveNote(path, currentPath, index) : currentNote.id;
    let target = id ? `#note/${encodeURIComponent(id)}${anchor ? `#${encodeURIComponent(anchor)}` : ''}` : undefined;
    let embedded = false;
    if (!target && path) {
      target = resolveAsset(path, currentPath, assets);
      embedded = link.embedded;
    }
    if (!target) {
      // Missing and ambiguous notes remain useful text, without broken URLs or
      // guesses that could silently open a different same-named document.
      if (link.wiki) edits.push({ start: link.start, end: link.end, value: plainText(link.label || path || anchor || raw) });
      continue;
    }
    if (link.wiki) {
      let text = link.label || path || anchor || raw;
      if (embedded && /^\d+(?:x\d+)?$/.test(text)) text = path.replace(/\\/g, '/').split('/').pop() || path;
      edits.push({ start: link.start, end: link.end, value: `${embedded ? '!' : ''}[${label(text)}](${target})` });
    } else edits.push({ start: link.targetStart, end: link.targetEnd, value: target });
  }
  const unique = new Map<string, SourceEdit>();
  for (const edit of edits) unique.set(`${edit.start}:${edit.end}`, edit);
  let cursor = 0, markdown = '';
  for (const edit of [...unique.values()].sort((left, right) => left.start - right.start || right.end - left.end)) {
    if (edit.start < cursor) continue;
    markdown += content.slice(cursor, edit.start) + edit.value;
    cursor = edit.end;
  }
  return markdown + content.slice(cursor);
}
