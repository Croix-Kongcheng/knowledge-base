import { useMemo } from 'react';
import { highlightCode } from '../lib/highlightCode';

export default function HighlightedCode({ source, language, className = '' }: {
  source: string;
  language: string;
  className?: string;
}) {
  const segments = useMemo(() => highlightCode(source, language), [source, language]);
  return <code className={`syntax-code ${className}`}>{segments ? segments.map((segment, index) => segment.className
    ? <span key={index} className={segment.className} data-bracket-depth={segment.bracketDepth}>{segment.text}</span>
    : segment.text) : source}</code>;
}
