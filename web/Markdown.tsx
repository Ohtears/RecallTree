import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import { basename, obsidian } from './api.ts';
import 'katex/dist/katex.min.css';

export function Markdown({ children, noteId }: {children:string; noteId?:string}) {
  const body = children
    .replace(/!\[\[([^\]\n]+)\]\]/g, (_, raw: string) => {
      const [name, alt] = raw.split('|');
      return noteId ? '![' + (alt && !/^\d+$/.test(alt) ? alt : name).replaceAll('[','').replaceAll(']','') +
        '](/api/asset?noteId=' + encodeURIComponent(noteId) + '&name=' + encodeURIComponent(name) + ')' : '';
    })
    .replace(/\[\[([^\]\n]+)\]\]/g, (_, raw: string) => {
      const [target, alias] = raw.split('|');
      return '**' + (alias || basename(target)) + '**';
    });
  return <div className="markdown"><ReactMarkdown remarkPlugins={[remarkMath, remarkGfm]} rehypePlugins={[rehypeKatex]}
    components={{ a: ({children}) => <span className="inline-link">{children}</span>,
      img: ({src, alt}) => typeof src === 'string' && src.startsWith('/api/asset?') ? <img src={src} alt={alt} loading="lazy" /> : <span>{alt}</span> }}>{body}</ReactMarkdown></div>;
}
export function Source({path, vault}: {path:string;vault:string}) {
  return <a className="source-link" href={obsidian(path, vault)}>{path} <span aria-hidden="true">↗</span></a>;
}

