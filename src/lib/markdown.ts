import { marked } from 'marked';
import DOMPurify from 'dompurify';

marked.setOptions({
  gfm: true,
  breaks: false,
});

// READMEs are untrusted third-party content and marked passes raw HTML
// through, so sanitize before it reaches innerHTML: a script in a README
// would otherwise run on this origin and could read the stored token.
export function renderMarkdown(src: string): string {
  return DOMPurify.sanitize(marked.parse(src) as string);
}
