import { memo, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useKnowledgeLinks } from '../knowledge/KnowledgeLinkContext';

const REMARK_PLUGINS = [remarkGfm];

/**
 * Keep `file://` hrefs so knowledge links printed as `file:///…` can resolve;
 * everything else uses the default safe transform. Unresolved `file:` links
 * still go through the main process window-open handler, which only allows
 * http(s).
 */
function urlTransform(url: string): string {
  return /^file:\/\//i.test(url) ? url : defaultUrlTransform(url);
}

function textOf(children: ReactNode): string | null {
  if (typeof children === 'string') return children;
  if (Array.isArray(children) && children.every((child) => typeof child === 'string')) {
    return children.join('');
  }
  return null;
}

function MarkdownLink({ href, children }: { href?: string; children?: ReactNode }) {
  const links = useKnowledgeLinks();
  const knowledgePath = href && links ? links.resolve(href) : null;
  if (knowledgePath && links) {
    return (
      <a
        href={href}
        className="md-knowledge-link"
        title={`在知识库中打开 ${knowledgePath}`}
        onClick={(event) => {
          event.preventDefault();
          links.open(knowledgePath);
        }}
      >
        {children}
      </a>
    );
  }
  const fileTarget = href && links?.resolveFile ? links.resolveFile(href) : null;
  if (fileTarget && links?.openFile) {
    const lineSuffix =
      fileTarget.line !== undefined
        ? fileTarget.endLine && fileTarget.endLine !== fileTarget.line
          ? `#L${fileTarget.line}-L${fileTarget.endLine}`
          : `#L${fileTarget.line}`
        : '';
    return (
      <a
        href={href}
        className="md-knowledge-link"
        title={`在文件栏中打开 ${fileTarget.path}${lineSuffix}`}
        onClick={(event) => {
          event.preventDefault();
          links.openFile?.(fileTarget);
        }}
      >
        {children}
      </a>
    );
  }
  // Links must not navigate this window: target=_blank routes through
  // the main process's window-open handler, which whitelists http(s).
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

function MarkdownCode({ className, children }: { className?: string; children?: ReactNode }) {
  const links = useKnowledgeLinks();
  const text = !className ? textOf(children) : null;
  // Inline code only: fenced blocks carry a language class or span lines.
  const knowledgePath = text && links && !text.includes('\n') ? links.resolve(text) : null;
  if (knowledgePath && links) {
    return (
      <code
        className="md-knowledge-link"
        role="link"
        tabIndex={0}
        title={`在知识库中打开 ${knowledgePath}`}
        onClick={() => links.open(knowledgePath)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            links.open(knowledgePath);
          }
        }}
      >
        {children}
      </code>
    );
  }
  return <code className={className}>{children}</code>;
}

const MARKDOWN_COMPONENTS: Components = {
  a: ({ children, href }) => <MarkdownLink href={href}>{children}</MarkdownLink>,
  code: ({ className, children }) => <MarkdownCode className={className}>{children}</MarkdownCode>,
};

/**
 * Agent output is untrusted input, so this renders to React elements rather
 * than to an HTML string.
 *
 * There is deliberately **no** `rehype-raw`: without it raw HTML in the markdown
 * is dropped instead of parsed, which is what makes this safe without a
 * sanitizer. Adding `rehype-raw` later would silently turn every agent reply
 * into an injection vector — the CSP would not save us, because the payload can
 * be plain markup and `style-src` already allows inline styles.
 *
 * References to the current workspace's knowledge files (links or inline code)
 * open the in-app knowledge panel when a `KnowledgeLinkContext` is provided.
 */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown remarkPlugins={REMARK_PLUGINS} components={MARKDOWN_COMPONENTS} urlTransform={urlTransform}>
        {text}
      </ReactMarkdown>
    </div>
  );
});
