import Prism from 'prismjs';
import 'prismjs/components/prism-typescript';
import 'prismjs/components/prism-jsx';
import 'prismjs/components/prism-tsx';
import 'prismjs/components/prism-python';
import 'prismjs/components/prism-c';
import 'prismjs/components/prism-cpp';
import 'prismjs/components/prism-bash';
import 'prismjs/components/prism-json';
import 'prismjs/components/prism-yaml';
import 'prismjs/components/prism-sql';
import 'prismjs/components/prism-cmake';
import 'prismjs/components/prism-matlab';
import 'prismjs/components/prism-java';
import 'prismjs/components/prism-csharp';
import 'prismjs/components/prism-go';
import 'prismjs/components/prism-rust';
import 'prismjs/components/prism-docker';
import 'prismjs/components/prism-powershell';
import 'prismjs/components/prism-ini';
import 'prismjs/components/prism-toml';
import 'prismjs/components/prism-diff';
import 'prismjs/components/prism-latex';

// React owns the markup. Prism must never rewrite an already rendered code node.
Prism.manual = true;

export interface HighlightSegment {
  text: string;
  className?: string;
  bracketDepth?: number;
}

const MAX_CODE_BYTES = 200 * 1024;
const MAX_CODE_LINES = 5_000;
const MAX_SEGMENTS = 30_000;

const LANGUAGES = new Set([
  'markup', 'css', 'clike', 'javascript', 'typescript', 'jsx', 'tsx',
  'python', 'c', 'cpp', 'bash', 'json', 'yaml', 'sql', 'cmake', 'matlab',
  'java', 'csharp', 'go', 'rust', 'docker', 'powershell', 'ini', 'toml',
  'diff', 'latex',
]);

const ALIASES = new Map<string, string>([
  ['js', 'javascript'], ['mjs', 'javascript'], ['cjs', 'javascript'],
  ['ts', 'typescript'], ['py', 'python'], ['python3', 'python'],
  ['shell', 'bash'], ['sh', 'bash'], ['zsh', 'bash'], ['shellscript', 'bash'],
  ['c++', 'cpp'], ['cc', 'cpp'], ['cxx', 'cpp'], ['h', 'c'], ['hpp', 'cpp'],
  ['html', 'markup'], ['xml', 'markup'], ['svg', 'markup'],
  ['mathml', 'markup'], ['ssml', 'markup'], ['atom', 'markup'], ['rss', 'markup'],
  ['yml', 'yaml'], ['c#', 'csharp'], ['cs', 'csharp'], ['dotnet', 'csharp'],
  ['golang', 'go'], ['rs', 'rust'], ['dockerfile', 'docker'],
  ['ps', 'powershell'], ['ps1', 'powershell'], ['pwsh', 'powershell'],
  ['cfg', 'ini'], ['conf', 'ini'], ['patch', 'diff'],
  ['tex', 'latex'], ['context', 'latex'],
]);

type BracketMode = 'code' | 'template' | 'literal';
interface OpeningBracket { character: string; depth: number }

// A template's literal chunks are opaque, while its ${...} expression is code.
// Other strings/comments stay opaque through every nested token grammar.
function bracketMode(token: Prism.Token, inherited: BracketMode): BracketMode {
  if (inherited === 'literal') return 'literal';
  if (token.type === 'template-string') return 'template';
  if (token.type === 'interpolation' && inherited === 'template') return 'code';
  const names = [token.type, ...aliasesOf(token)];
  return names.some(name => /(?:^|-)(?:string|comment|regex|attr-value|escape|char)(?:$|-)/.test(name))
    ? 'literal' : inherited;
}

function aliasesOf(token: Prism.Token): string[] {
  return typeof token.alias === 'string' ? [token.alias] : token.alias || [];
}

/** Tokenize only explicitly supported fenced languages, retaining every character. */
export function highlightCode(source: string, language: string): HighlightSegment[] | null {
  const requested = language.trim().toLowerCase();
  const normalized = ALIASES.get(requested) || requested;
  if (!LANGUAGES.has(normalized) || source.length > MAX_CODE_BYTES) return null;
  const grammar = Prism.languages[normalized];
  if (!grammar) return null;

  try {
    if (new TextEncoder().encode(source).byteLength > MAX_CODE_BYTES) return null;
    let lines = 1;
    for (let index = 0; index < source.length; index++) {
      if (source[index] === '\n' && ++lines > MAX_CODE_LINES) return null;
    }

    const segments: HighlightSegment[] = [];
    const stack: OpeningBracket[] = [];
    const append = (text: string, className?: string, depth?: number) => {
      if (!text) return;
      const previous = segments[segments.length - 1];
      if (previous && previous.className === className && previous.bracketDepth === depth) {
        previous.text += text;
      } else {
        segments.push({ text, ...(className ? { className } : {}), ...(depth !== undefined ? { bracketDepth: depth } : {}) });
        // Bound React node count as well as tokenizer input size.
        if (segments.length > MAX_SEGMENTS) throw new Error('Code token limit exceeded');
      }
    };

    const punctuation = (text: string, className: string) => {
      let start = 0;
      for (let index = 0; index < text.length; index++) {
        const character = text[index];
        if (!'()[]{}'.includes(character)) continue;
        append(text.slice(start, index), className);
        let depth: number | undefined;
        if ('([{'.includes(character)) {
          depth = stack.length % 3;
          stack.push({ character, depth });
        } else {
          const opening = stack[stack.length - 1];
          const expected = character === ')' ? '(' : character === ']' ? '[' : '{';
          // A stray closing delimiter cannot consume an unrelated opening one.
          if (opening?.character === expected) {
            depth = opening.depth;
            stack.pop();
          }
        }
        append(character, depth === undefined ? className : `${className} syntax-bracket bracket-depth-${depth}`, depth);
        start = index + 1;
      }
      append(text.slice(start), className);
    };

    const walk = (stream: Prism.TokenStream, inheritedClass?: string, mode: BracketMode = 'code', isPunctuation = false): void => {
      if (typeof stream === 'string') {
        if (isPunctuation && mode === 'code' && inheritedClass) punctuation(stream, inheritedClass);
        else append(stream, inheritedClass);
        return;
      }
      if (Array.isArray(stream)) {
        for (const item of stream) walk(item, inheritedClass, mode, isPunctuation);
        return;
      }
      const names = [...new Set([stream.type, ...aliasesOf(stream)])].filter(name => /^[\w-]+$/.test(name));
      // Leaf tokens get their own lexical style rather than inheriting a parent
      // string color over an interpolation's keywords, calls and numbers.
      walk(stream.content, `token ${names.join(' ')}`, bracketMode(stream, mode), names.includes('punctuation'));
    };

    walk(Prism.tokenize(source, grammar));
    return segments.map(segment => segment.text).join('') === source ? segments : null;
  } catch {
    // Unsupported syntax or a pathological block must still remain readable.
    return null;
  }
}
