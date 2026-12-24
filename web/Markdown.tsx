import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import { obsidian } from './api.ts';
import { katexOptions, prepareMarkdown } from './markdown-source.ts';
import 'katex/dist/katex.min.css';

export function Markdown({ children, noteId }: {children:string; noteId?:string}) {
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkMath, remarkGfm]} rehypePlugins={[[rehypeKatex, katexOptions]]}
    components={{ a: ({children}) => <span className="inline-link">{children}</span>,
      img: ({src, alt}) => typeof src === 'string' && src.startsWith('/api/asset?') ? <img src={src} alt={alt} loading="lazy" /> : <span>{alt}</span> }}>{prepareMarkdown(children, noteId)}</ReactMarkdown></div>;
}
export function Source({path, vault}: {path:string;vault:string}) {
  return <a className="source-link" href={obsidian(path, vault)}>{path} <span aria-hidden="true">↗</span></a>;
}

