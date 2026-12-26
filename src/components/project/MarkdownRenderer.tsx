import { isValidElement, memo, useMemo, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import rehypeRaw from 'rehype-raw';
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize';
import { Check, Copy } from 'lucide-react';
import 'highlight.js/styles/github.css';
import { convertFileSrc } from '@tauri-apps/api/core';
import { useCopyToClipboard } from '@/hooks/useCopyToClipboard';

const sanitizeSchema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames || []),
    'details',
    'summary',
    'mark',
    'figure',
    'figcaption',
  ],
  attributes: {
    ...defaultSchema.attributes,
    code: ['className'],
    pre: ['className'],
    span: ['className'],
    div: ['className', 'id'],
    a: [
      ...(defaultSchema.attributes?.a || []),
      'target',
      'rel',
      'title',
    ],
    img: [
      ...(defaultSchema.attributes?.img || []),
      'className',
      'title',
      'width',
      'height',
    ],
    th: [...(defaultSchema.attributes?.th || []), 'align'],
    td: [...(defaultSchema.attributes?.td || []), 'align'],
  },
};

// 提到模块级常量，避免每次父组件渲染都生成新数组导致 react-markdown 整棵 AST 重解析与重高亮
const REMARK_PLUGINS = [remarkGfm];
const REHYPE_PLUGINS: NonNullable<Parameters<typeof ReactMarkdown>[0]["rehypePlugins"]> = [
  rehypeRaw,
  [rehypeSanitize, sanitizeSchema],
  rehypeHighlight,
];

function extractNodeText(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(extractNodeText).join("");
  if (isValidElement<{ children?: ReactNode }>(node)) {
    return extractNodeText(node.props.children);
  }
  return "";
}

function resolveImageSrc(src: string, basePath?: string): string {
  if (!src) return src;
  if (src.startsWith('http://') || src.startsWith('https://') || src.startsWith('data:') || src.startsWith('asset://')) {
    return src;
  }
  if (basePath) {
    const normalizedBase = basePath.replace(/\\/g, '/');
    const cleanSrc = src.replace(/^\.?\//, '');
    const fullPath = `${normalizedBase}/${cleanSrc}`;
    try {
      return convertFileSrc(fullPath);
    } catch (e) {
      console.error('Failed to convert file src:', fullPath, e);
      return src;
    }
  }
  return src;
}

interface MarkdownRendererProps {
  content: string;
  basePath?: string; // 项目根路径，用于解析相对路径
}

function CodeBlockCopyButton({ getText }: { getText: () => string }) {
  const { copy, copiedLabel } = useCopyToClipboard();
  const copied = copiedLabel === "code";
  return (
    <button
      type="button"
      className={`absolute top-2 right-2 px-1.5 py-0.5 text-[11px] rounded border flex items-center gap-1 transition-opacity opacity-0 group-hover:opacity-100 ${
        copied ? "bg-green-50 border-green-200 text-green-600" : "bg-white border-gray-200 text-gray-500 hover:text-blue-500"
      }`}
      onClick={() => copy(getText(), "code")}
      title={copied ? "已复制" : "复制代码"}
    >
      {copied ? <Check size={11} /> : <Copy size={11} />}
      {copied ? "已复制" : "复制"}
    </button>
  );
}

const STATIC_COMPONENTS: Components = {
  h1: ({ node: _node, ...props }) => <h1 className="text-2xl font-bold mt-6 mb-4 pb-2 border-b border-gray-200" {...props} />,
  h2: ({ node: _node, ...props }) => <h2 className="text-xl font-bold mt-5 mb-3 pb-2 border-b border-gray-200" {...props} />,
  h3: ({ node: _node, ...props }) => <h3 className="text-lg font-bold mt-4 mb-2" {...props} />,
  h4: ({ node: _node, ...props }) => <h4 className="text-base font-bold mt-3 mb-2" {...props} />,
  p: ({ node: _node, ...props }) => <p className="my-3 leading-relaxed" {...props} />,
  ul: ({ node: _node, ...props }) => <ul className="my-3 ml-6 list-disc" {...props} />,
  ol: ({ node: _node, ...props }) => <ol className="my-3 ml-6 list-decimal" {...props} />,
  li: ({ node: _node, ...props }) => <li className="my-1" {...props} />,
  code: ({ node: _node, className, children, ...rest }) => {
    const inline = (rest as { inline?: boolean }).inline;
    const text = String(children || '');
    const hasLanguage = Boolean(className && className.startsWith('language-'));
    const hasNewline = text.includes('\n');
    const isCodeBlock = hasLanguage || hasNewline || inline === false;

    if (isCodeBlock) {
      return (
        <code className={`block p-3 bg-gray-50 rounded-lg overflow-x-auto text-sm font-mono ${className || ''}`} {...rest}>
          {children}
        </code>
      );
    }

    return (
      <code className="px-1.5 py-0.5 bg-gray-100 rounded text-sm font-mono text-red-600" {...rest}>
        {children}
      </code>
    );
  },
  pre: ({ node: _node, children, ...props }) => {
    const getText = () => extractNodeText(children);
    return (
      <pre className="my-4 bg-gray-50 rounded-lg overflow-hidden relative group" {...props}>
        <CodeBlockCopyButton getText={getText} />
        {children}
      </pre>
    );
  },
  blockquote: ({ node: _node, ...props }) => (
    <blockquote className="my-4 pl-4 border-l-4 border-gray-300 text-gray-600 italic" {...props} />
  ),
  a: ({ node: _node, ...props }) => (
    <a className="text-blue-600 hover:text-blue-800 underline" target="_blank" rel="noopener noreferrer" {...props} />
  ),
  table: ({ node: _node, ...props }) => (
    <div className="my-4 overflow-x-auto">
      <table className="min-w-full border-collapse border border-gray-300" {...props} />
    </div>
  ),
  th: ({ node: _node, ...props }) => (
    <th className="border border-gray-300 bg-gray-100 px-4 py-2 text-left font-semibold" {...props} />
  ),
  td: ({ node: _node, ...props }) => <td className="border border-gray-300 px-4 py-2" {...props} />,
  hr: ({ node: _node, ...props }) => <hr className="my-6 border-t border-gray-300" {...props} />,
};

export const MarkdownRenderer = memo(function MarkdownRenderer({ content, basePath }: MarkdownRendererProps) {
  const [imageErrors, setImageErrors] = useState<Set<string>>(() => new Set());

  const components = useMemo<Components>(
    () => ({
      ...STATIC_COMPONENTS,
      img: ({ node: _node, src, alt, ...props }) => {
        const resolvedSrc = resolveImageSrc(src || '', basePath);
        const hasError = imageErrors.has(src || '');

        if (hasError) {
          return (
            <span className="inline-flex items-center gap-1 px-2 py-1 bg-gray-100 rounded text-gray-500 text-xs">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              {alt || '图片'}
            </span>
          );
        }

        return (
          <img
            src={resolvedSrc}
            alt={alt}
            className="max-w-full h-auto my-4 rounded-lg shadow-md"
            onError={() => {
              const key = src || '';
              setImageErrors((prev) => {
                if (prev.has(key)) return prev;
                const next = new Set(prev);
                next.add(key);
                return next;
              });
            }}
            {...props}
          />
        );
      },
    }),
    [basePath, imageErrors]
  );

  return (
    <div className="markdown-body prose prose-sm max-w-none">
      <ReactMarkdown
        remarkPlugins={REMARK_PLUGINS}
        rehypePlugins={REHYPE_PLUGINS}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
});
