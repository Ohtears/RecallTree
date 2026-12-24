import { displayMarkdown, markdownRegions } from '../shared/markdown-math.ts';
import { basename } from './api.ts';

function wikiMarkup(source: string, noteId?: string) {
  if (!source.includes('[[')) return source;
  const protectedRegions = [...markdownRegions(source)];
  return source.replace(/(!?)\[\[([^\]\n]+)\]\]/g, (original, embed: string, raw: string, offset: number) => {
    if (protectedRegions.some(({start,end}) => start <= offset && offset < end)) return original;
    const [target, alias] = raw.split('|');
    if (!embed) return '**' + (alias || basename(target)) + '**';
    const alt = (alias && !/^\d+$/.test(alias) ? alias : target).replaceAll('[','').replaceAll(']','');
    return noteId ? '![' + alt + '](/api/asset?noteId=' + encodeURIComponent(noteId) +
      '&name=' + encodeURIComponent(target) + ')' : '';
  });
}

export function prepareMarkdown(input: string, noteId?: string) {
  const source = wikiMarkup(input, noteId);
  let output = '';
  let cursor = 0;
  for (const region of markdownRegions(source)) {
    output += source.slice(cursor, region.start);
    if (region.kind === 'display') output += displayMarkdown(source, region);
    else if (region.kind === 'inline' && region.marker === '\\(') output += '$' + source.slice(region.start + 2, region.end - 2) + '$';
    else output += source.slice(region.start, region.end);
    cursor = region.end;
  }
  return output + source.slice(cursor);
}

export const katexOptions = {
  strict: (code: string) => code === 'newLineInDisplayMode' ? 'ignore' as const : 'warn' as const,
};
