import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkMath from 'remark-math';
import remarkGfm from 'remark-gfm';
import rehypeKatex from 'rehype-katex';
import { completeMathInExcerpt } from '../shared/markdown-math.ts';
import { katexOptions, prepareMarkdown } from '../web/markdown-source.ts';

function render(source: string) {
  return renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkMath, remarkGfm],
    rehypePlugins: [[rehypeKatex, katexOptions]],
  }, prepareMarkdown(source)));
}

test('Obsidian display math keeps same-line delimiters and following prose separate', () => {
  const source = String.raw`Before the formulas:
$$
\sum_{i=1}^{n} x_i$$
After the sum, use $x^2$.

$$B = [10,40,20,50,30,60]$$

> $$A = LU$$
`;
  const html = render(source);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length,3);
  assert.equal((html.match(/class="katex"/g) ?? []).length,4);
  assert.match(html,/After the sum/);
  assert.doesNotMatch(html,/katex-error|\$\$/);
});

test('LaTeX delimiters and display line breaks render without changing code or matrix content', () => {
  const source = [
    String.raw`Inline \( x^2 \) and $[[1, 2], [3, 4]]$.`,
    '',
    String.raw`\[x \leq 2 \newline y \leq 3\]`,
    '',
    '`$$...$$` and [[Target|display name]].',
    '',
    '```text',
    '$$',
    '[[literal]]',
    '$$',
    '```',
  ].join('\n');
  const html = render(source);
  assert.equal((html.match(/class="katex"/g) ?? []).length,3);
  assert.match(html,/class="katex-display"/);
  assert.match(html,/class="mspace newline"/);
  assert.match(html,/<code>\$\$\.\.\.\$\$<\/code>/);
  assert.match(html,/<code class="language-text">\$\$\n\[\[literal\]\]\n\$\$/);
  assert.ok(prepareMarkdown(source).includes('$[[1, 2], [3, 4]]$'));
  assert.match(html,/<strong>display name<\/strong>/);
  assert.equal(prepareMarkdown('[[Variable|$y$]]'), '**$y$**');
  assert.doesNotMatch(html,/katex-error/);
});

test('a concept preview expands both ends to the original equation delimiters', () => {
  const body = 'Intro\n$$\na = b+c\n$$\nBetween formulas.\n$$d = e+f$$\nEnd.';
  const evidence = 'b+c\n$$\nBetween formulas.\n$$d = e';
  const preview = completeMathInExcerpt(body, evidence);
  assert.equal(preview,'$$\na = b+c\n$$\nBetween formulas.\n$$d = e+f$$');
  const html = render(preview);
  assert.equal((html.match(/class="katex-display"/g) ?? []).length,2);
  assert.doesNotMatch(html,/katex-error/);
  assert.equal(completeMathInExcerpt('A $b+c$ example.', 'b+c'),'$b+c$');
  assert.equal(completeMathInExcerpt(body,'Unmatched evidence'),'Unmatched evidence');
});
