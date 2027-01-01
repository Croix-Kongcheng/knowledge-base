import { StateField, type EditorState, type Range } from '@codemirror/state';
import { syntaxTree } from '@codemirror/language';
import { Decoration, EditorView, type DecorationSet } from '@codemirror/view';
import { highlightCode, type HighlightSegment } from './highlightCode';

interface CodeHighlightState {
  decorations: DecorationSet;
  cache: Map<string, HighlightSegment[] | null>;
}

const MAX_CACHED_BLOCKS = 128;
const MAX_CACHED_CHARACTERS = 1024 * 1024;

function buildHighlights(state: EditorState, previous: CodeHighlightState['cache']): CodeHighlightState {
  const ranges: Range<Decoration>[] = [];
  const cache: CodeHighlightState['cache'] = new Map();
  let cachedCharacters = 0;
  syntaxTree(state).iterate({
    enter(node) {
      if (node.name !== 'FencedCode') return;
      const info = node.node.getChild('CodeInfo');
      const chunks = node.node.getChildren('CodeText');
      if (!info || !chunks.length) return false;
      const language = state.doc.sliceString(info.from, info.to).trim().split(/\s+/, 1)[0].toLowerCase();
      // Quoted/list fences have several CodeText nodes separated by Markdown
      // prefixes. Tokenize their logical code together, then map it back below.
      const source = chunks.map(chunk => state.doc.sliceString(chunk.from, chunk.to)).join('');
      const key = `${language}\0${source}`;
      const segments = cache.has(key) ? cache.get(key)! : previous.has(key) ? previous.get(key)! : highlightCode(source, language);
      if (!cache.has(key) && cache.size < MAX_CACHED_BLOCKS && cachedCharacters + key.length <= MAX_CACHED_CHARACTERS) {
        cache.set(key, segments);
        cachedCharacters += key.length;
      }
      if (!segments) return false;
      let chunkIndex = 0;
      let chunkOffset = 0;
      for (const segment of segments) {
        let remaining = segment.text.length;
        while (remaining > 0 && chunkIndex < chunks.length) {
          const chunk = chunks[chunkIndex];
          const length = Math.min(remaining, chunk.to - chunk.from - chunkOffset);
          if (segment.className && length > 0) {
            const from = chunk.from + chunkOffset;
            ranges.push(Decoration.mark({ class: segment.className }).range(from, from + length));
          }
          chunkOffset += length;
          remaining -= length;
          if (chunk.from + chunkOffset === chunk.to) { chunkIndex++; chunkOffset = 0; }
        }
      }
      return false;
    },
  });
  return { decorations: Decoration.set(ranges, true), cache };
}

/** Add colors to editable text without replacing code or changing its history. */
export const editorCodeHighlighting = StateField.define<CodeHighlightState>({
  create: state => buildHighlights(state, new Map()),
  update(value, transaction) {
    // Cursor/selection changes must not repeatedly tokenize imported code.
    return transaction.docChanged || syntaxTree(transaction.startState) !== syntaxTree(transaction.state)
      ? buildHighlights(transaction.state, value.cache) : value;
  },
  provide: field => EditorView.decorations.from(field, value => value.decorations),
});
