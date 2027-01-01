import { Children, isValidElement, lazy, Suspense, type ComponentProps, type ReactNode } from 'react';
import MermaidDiagram from './MermaidDiagram';
import './markdown-code.css';

const HighlightedCode = lazy(() => import('./HighlightedCode'));

/** Render diagrams directly and load syntax grammars only for fenced code. */
export default function MarkdownCodeBlock({ children, ...props }: ComponentProps<'pre'>) {
  const items = Children.toArray(children);
  const child = items.length === 1 ? items[0] : null;
  if (isValidElement<{ className?: string; children?: ReactNode }>(child)
    && /(?:^|\s)language-mermaid(?:\s|$)/i.test(child.props.className || '')
    && typeof child.props.children === 'string') {
    return <MermaidDiagram source={child.props.children.replace(/\n$/, '')}/>;
  }
  if (isValidElement<{ className?: string; children?: ReactNode }>(child)
    && child.type === 'code' && typeof child.props.children === 'string') {
    const source = child.props.children;
    const className = child.props.className || '';
    const language = /(?:^|\s)language-([^\s]+)/i.exec(className)?.[1] || '';
    const plain = <code className={`syntax-code ${className}`}>{source}</code>;
    return <pre {...props} className={`markdown-code-block ${props.className || ''}`}>{language && !/^(?:text|txt|plaintext|plain|none)$/i.test(language)
      ? <Suspense fallback={plain}><HighlightedCode source={source} language={language} className={className}/></Suspense>
      : plain}</pre>;
  }
  return <pre {...props}>{children}</pre>;
}
