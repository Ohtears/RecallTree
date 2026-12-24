type Region = {
  start: number;
  end: number;
  kind: 'code' | 'display' | 'inline';
  marker: string;
};

const blockPrefix = /^[\t ]*(?:>[\t ]*)*$/;
const mathClosing: Record<string, string> = {'$':'$','$$':'$$','\\(':'\\)','\\[':'\\]'};

function escaped(source: string, index: number) {
  let start = index;
  while (source[start - 1] === '\\') start--;
  return (index - start) % 2 === 1;
}

function closingDelimiter(source: string, marker: string, from: number, limit: number) {
  for (let at = source.indexOf(marker, from); at >= 0 && at < limit; at = source.indexOf(marker, at + marker.length)) {
    const character = marker[0];
    if (character !== '`' && escaped(source, at)) continue;
    if ((character === '$' || character === '`') &&
        (source[at - 1] === character || source[at + marker.length] === character)) continue;
    return at;
  }
  return -1;
}

function fenceEnd(source: string, start: number, marker: string) {
  const openingEnd = source.indexOf('\n', start + marker.length);
  if (openingEnd === -1) return source.length;
  const closer = new RegExp('^[\\t ]*(?:>[\\t ]*)*' + marker[0] + '{' + marker.length + ',}[\\t ]*$', 'gm');
  closer.lastIndex = openingEnd + 1;
  const match = closer.exec(source);
  return match ? match.index + match[0].length : source.length;
}

export function* markdownRegions(source: string): Generator<Region> {
  const tokens = /\x60+|~{3,}|\$+|\\[([]/g;
  for (let match = tokens.exec(source); match; match = tokens.exec(source)) {
    const marker = match[0];
    const start = match.index;
    if (escaped(source, start)) continue;
    const after = start + marker.length;
    const prefix = source.slice(source.lastIndexOf('\n', start - 1) + 1, start);
    if (marker.length >= 3 && (marker[0] === '`' || marker[0] === '~') && blockPrefix.test(prefix)) {
      const end = fenceEnd(source, start, marker);
      yield {start,end,kind:'code',marker};
      tokens.lastIndex = end;
      continue;
    }

    const code = marker[0] === '`';
    const display = marker === '$$' || marker === '\\[';
    const closing = code ? marker : mathClosing[marker];
    if (!closing) continue;
    const paragraphEnd = source.indexOf('\n\n', after);
    const limit = display || paragraphEnd === -1 ? source.length : paragraphEnd;
    const at = closingDelimiter(source, closing, after, limit);
    if (at <= after) continue;
    const end = at + closing.length;
    yield {start,end,kind:code ? 'code' : display ? 'display' : 'inline',marker};
    tokens.lastIndex = end;
  }
}

export function completeMathInExcerpt(source: string, evidence: string) {
  let start = source.indexOf(evidence);
  if (start < 0 || !evidence) return evidence;
  let end = start + evidence.length;
  for (const region of markdownRegions(source)) {
    if (region.start >= end) break;
    if (region.kind === 'code') continue;
    if (region.start < start && start < region.end) start = region.start;
    if (region.start < end && end < region.end) end = region.end;
  }
  return source.slice(start, end);
}

export function displayMarkdown(source: string, region: Region) {
  const left = source.slice(source.lastIndexOf('\n', region.start - 1) + 1, region.start);
  const nextLine = source.indexOf('\n', region.end);
  const right = source.slice(region.end, nextLine === -1 ? source.length : nextLine);
  const body = source.slice(region.start + region.marker.length, region.end - 2);
  const startsOnOwnLine = blockPrefix.test(left);
  const indent = startsOnOwnLine ? left : '';
  const open = startsOnOwnLine ? '$$' : '\n\n$$';
  const content = /^[\t ]*\n/.test(body) ? body : '\n' + indent + body;
  const close = /\n[\t ]*(?:>[\t ]*)*$/.test(body) ? '$$' : '\n' + indent + '$$';
  return open + content + close + (right.trim() ? '\n\n' : '');
}
