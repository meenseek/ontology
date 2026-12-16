import { createContext, useContext, useEffect, useId, useMemo, useRef } from "react";
import type { MouseEvent, ReactNode } from "react";
import Markdown from "react-markdown";
import type { Components } from "react-markdown";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import { fileName } from "./presentation";
import AttachmentPreview, { type AttachmentMedia } from "./AttachmentPreview";

type Props = { path: string; content: string | null; fragment?: string; kind: "vault" | "context" | "git" | "record"; title?: string; generatedTitle?: boolean; preferTitle?: boolean; afterTitle?: ReactNode; bodyOverride?: ReactNode; watchSummary?: () => () => void; resolveInternalLink?: (href: string) => (() => void) | undefined; resolveInternalDownload?: (href: string) => string | undefined; resolveInternalMedia?: (href: string) => AttachmentMedia | undefined };
type HeaderData = { applicationCounts?: Map<string, number> };
type Tree = { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Tree[]; data?: unknown };
const text = (node: Tree): string => node.value ?? String(node.properties?.alt ?? (node.children ?? []).map(text).join(""));
const headingText = (node: Tree): string => node.tagName === "sup" ? "" : node.value ?? String(node.properties?.alt ?? (node.children ?? []).map(headingText).join(""));
const comparableTitle = (value: string) => value.replace(/\s+/g, " ").trim();
// Stable renderers preserve the editor's focus while its draft changes.
const DocumentLayoutContext = createContext<Pick<Props, "afterTitle" | "bodyOverride" | "watchSummary">>({});
const DocumentHeader: Components["header"] = ({ node, children, ...props }) => {
  const { afterTitle, bodyOverride, watchSummary } = useContext(DocumentLayoutContext);
  const counts = bodyOverride === undefined ? (node?.data as HeaderData | undefined)?.applicationCounts : undefined;
  const watch = counts ? watchSummary : undefined;
  useEffect(() => watch?.(), [watch]);
  return <header {...props}>{children}{afterTitle}
    {counts && <section className="application-summary" aria-label="지원 현황 요약">
      <div>지원 현황 <strong>총 {[...counts.values()].reduce((sum, n) => sum + n, 0)}건</strong></div>
      <dl>{[...counts].map(([status, count]) =>
        <div key={status}><dt>{status}</dt><dd>{count}건</dd></div>
      )}</dl>
      <small>표에 기록한 모든 공고 기준 · 보류 및 철회 포함</small>
    </section>}
  </header>;
};
const DocumentBody: Components["div"] = ({ node, children, ...props }) => {
  const { bodyOverride } = useContext(DocumentLayoutContext);
  const body = Array.isArray(node?.properties.className) && node.properties.className.includes("document-body");
  return <div {...props}>{body && bodyOverride !== undefined ? bodyOverride : children}</div>;
};

function headingIds({ namespace }: { namespace: string }) {
  return (tree: Tree) => {
    const used = new Set<string>();
    const visit = (node: Tree) => {
      if (/^h[1-6]$/.test(node.tagName ?? "") && !node.properties?.id) {
        const base = text(node).toLowerCase().replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "").trim().replace(/\s+/g, "-") || "section";
        let key = base, suffix = 0;
        while (used.has(key)) key = `${base}-${++suffix}`;
        used.add(key);
        node.properties = { ...node.properties, id: `${namespace}-heading-${key}`, "data-heading-key": key };
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
}

/** Show a document title once while preserving authored headings and fragment IDs. */
function documentHeading({ fallback, kind, generatedTitle, preferTitle }: { fallback: string; kind: Props["kind"]; generatedTitle?: boolean; preferTitle?: boolean }) {
  return (tree: Tree) => {
    if (kind === "record" && generatedTitle) return;
    const children = tree.children ?? [];
    const [first, second] = children.filter(node => node.type !== "text" || node.value?.trim());
    const titleAlreadyPresent = preferTitle && children.some(node => node.tagName === "h1" && comparableTitle(headingText(node)) === comparableTitle(fallback));
    if (!titleAlreadyPresent && (first?.tagName !== "h1" || !comparableTitle(headingText(first)) || ((kind === "record" || preferTitle) && comparableTitle(headingText(first)) !== comparableTitle(fallback)))) {
      children.unshift({ type: "element", tagName: "h1", properties: {}, children: [{ type: "text", value: fallback }] });
    } else if ((kind === "vault" || kind === "context") && second?.tagName === "h1"
      && first.children?.every(node => node.type === "text")
      && comparableTitle(headingText(first)) === comparableTitle(headingText(second))) {
      // Keep the authored heading (including formatting/links). The synthetic title remains an anchor.
      first.tagName = "div";
      first.properties = { ...first.properties, className: ["document-title-anchor"] };
      first.children = [];
    }
    tree.children = children;
  };
}

// Read the same GFM rows that are rendered. Ignore examples and dated retrospectives.
function applicationCounts(children: Tree[]) {
  const heading = children.findIndex(node => node.tagName === "h2" && headingText(node).trim() === "지원 현황");
  if (heading < 0) return;
  for (const node of children.slice(heading + 1)) {
    if (node.tagName === "h1" || node.tagName === "h2") return;
    if (node.tagName !== "table") continue;
    const header = node.children?.find(child => child.tagName === "thead");
    const columns = header?.children?.find(child => child.tagName === "tr")?.children
      ?.filter(child => child.tagName === "th").map(cell => text(cell).trim());
    if (!columns || !["회사", "공고", "상태", "지원일"].every(name => columns.includes(name))) continue;
    const statusColumn = columns.indexOf("상태");
    const counts = new Map<string, number>();
    const body = node.children?.find(child => child.tagName === "tbody");
    for (const row of body?.children ?? []) {
      if (row.tagName !== "tr") continue;
      const cell = row.children?.filter(child => child.tagName === "td")[statusColumn];
      const status = (cell && text(cell).trim()) || "미기재";
      counts.set(status, (counts.get(status) ?? 0) + 1);
    }
    return counts;
  }
}

/** Keep the authored title and its anchors while the document body changes modes. */
function documentLayout({ fallback, enabled }: { fallback: string; enabled: boolean }) {
  return (tree: Tree) => {
    if (!enabled) return;
    const children = tree.children ?? [];
    const index = children.findIndex(node => node.tagName === "h1" && comparableTitle(headingText(node)) === comparableTitle(fallback));
    if (index < 0) return;
    const [title] = children.splice(index, 1);
    tree.children = [
      { type: "element", tagName: "header", properties: { className: ["document-header"] }, data: { applicationCounts: applicationCounts(children) }, children: [title] },
      { type: "element", tagName: "div", properties: { className: ["document-body"] }, children },
    ];
  };
}

/** Literal renderer IDs take precedence: footnotes can contain percent signs. */
export function findDocumentFragment(root: ParentNode, href: string): HTMLElement | null {
  if (!href.startsWith("#")) return null;
  const literal = href.slice(1);
  const targets = [...root.querySelectorAll<HTMLElement>("[id]")];
  const exact = targets.find(target => target.id === literal);
  if (exact) return exact;
  let decoded: string;
  try { decoded = decodeURIComponent(literal); } catch { return null; }
  return targets.find(target => target.id === decoded || target.getAttribute("data-heading-key") === decoded) ?? null;
}

function externalHref(value: string): string | undefined {
  if (!/^(https?:\/\/|mailto:)/i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return;
  try {
    const url = new URL(value);
    if (url.protocol === "mailto:" || ((url.protocol === "https:" || url.protocol === "http:") && url.hostname)) return value;
  } catch { /* Keep invalid destinations as literal references. */ }
}

export function resolveRelativeContextFilePath(path: string, href: string): string | null {
  if (!href || href.startsWith("#") || href.startsWith("/") || /^[a-z][a-z\d+.-]*:/i.test(href) || /[?#\\\u0000-\u001f]/.test(href)) return null;
  let decoded: string;
  try { decoded = decodeURIComponent(href); } catch { return null; }
  if (decoded.startsWith("/") || /[?#:\\\u0000-\u001f]/.test(decoded)) return null;
  const parts = path.split("/").slice(0, -1);
  for (const part of decoded.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") { if (!parts.length) return null; parts.pop(); }
    else parts.push(part);
  }
  return parts.join("/") || null;
}
export function resolveRelativeContextPath(path: string, href: string): string | null {
  const target = resolveRelativeContextFilePath(path, href);
  return target && /\.(md|markdown)$/i.test(target) ? target : null;
}

function hasInteractiveDescendant(node: Tree): boolean {
  return (node.children ?? []).some(child => child.tagName === "a" || child.tagName === "img" || hasInteractiveDescendant(child));
}

function Reference({ value }: { value: string }) {
  const relative = value && !/^[a-z][a-z\d+.-]*:/i.test(value) && !/^[\/\\]{2}/.test(value);
  return <span className="document-reference"> ({value || "주소 없음"} · {relative ? "이 원문 경로는 여기서 열 수 없습니다." : "열 수 없는 주소입니다."})</span>;
}

export default function DocumentPreview({ path, content, fragment, kind, title, generatedTitle, preferTitle, afterTitle, bodyOverride, watchSummary, resolveInternalLink, resolveInternalDownload, resolveInternalMedia }: Props) {
  const namespace = `document-${useId()}`;
  const fallback = title ?? fileName(path);
  const preview = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (fragment && preview.current) {
      findDocumentFragment(preview.current, fragment)?.scrollIntoView({ block: "start" });
    }
  }, [fragment]);
  const followFragment = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const href = event.currentTarget.getAttribute("href");
    if (preview.current && href) findDocumentFragment(preview.current, href)?.scrollIntoView({ block: "nearest" });
  };
  const hasLayout = afterTitle !== undefined;
  const rendered = useMemo(() => {
    const components: Components = {
      header: DocumentHeader,
      div: DocumentBody,
      a({ node, href = "", children, ...props }) {
        const external = externalHref(href), fragment = href.startsWith("#");
        const internal = kind === "context" && !external && !fragment ? resolveInternalLink?.(href) : undefined;
        const download = kind === "context" && !external && !fragment && !internal ? resolveInternalDownload?.(href) : undefined;
        if (!external && !fragment && !internal && !download) return <span>{children}<Reference value={href} /></span>;
        // Formatted images and footnotes produce their own controls at any depth.
        // Keep the parent's destination beside those controls, never around them.
        const separate = node && hasInteractiveDescendant(node);
        const media = download ? resolveInternalMedia?.(href) : undefined;
        if (media) {
          const link = <AttachmentPreview key={media.url} media={media} download={download!} label={separate ? "첨부 파일" : children} description={node ? text(node) : "첨부 파일"} />;
          return separate ? <span>{children} · {link}</span> : link;
        }
        const link = internal
          ? <button type="button" className="document-internal-link" onClick={internal}>{separate ? "연결된 문서 열기" : children}</button>
          : download
          ? <a href={download} download>{separate ? "첨부 파일 다운로드" : children}</a>
          : <a {...props} href={href} rel={external ? "noreferrer" : undefined} target={external ? "_blank" : undefined} onClick={fragment ? followFragment : undefined}>{separate ? "연결된 문서 열기" : children}</a>;
        return separate ? <span>{children} · {link}</span> : link;
      },
      img({ src, alt, title: imageTitle }) {
        const value = typeof src === "string" ? src : "";
        const external = externalHref(value);
        const download = kind === "context" && !external ? resolveInternalDownload?.(value) : undefined;
        const media = download ? resolveInternalMedia?.(value) : undefined;
        if (media) return <AttachmentPreview key={media.url} media={media} download={download!} label={`이미지: ${alt || "설명 없음"}`} description={alt || "첨부 이미지"} />;
        return <span className="document-image-reference" title={imageTitle}>이미지: {alt || "설명 없음"}{external ? <> · <a href={external} target="_blank" rel="noreferrer">이미지 열기</a></> : download ? <> · <a href={download} download>이미지 다운로드</a></> : <Reference value={value} />}</span>;
      },
      table({ node: _node, ...props }) {
        return <div className="document-table" role="region" aria-label="문서 표" tabIndex={0}><table {...props} /></div>;
      },
    };
    return <Markdown remarkPlugins={kind === "record" ? [remarkGfm] : [remarkFrontmatter, remarkGfm]} rehypePlugins={[[headingIds, { namespace }], [documentHeading, { fallback, kind, generatedTitle, preferTitle }], [documentLayout, { fallback, enabled: hasLayout }]]} remarkRehypeOptions={{ footnoteLabel: "각주", footnoteBackLabel: (index, rereference) => `본문 ${index + 1}번 각주로 돌아가기${rereference > 1 ? ` (${rereference})` : ""}` }} urlTransform={value => value} components={components}>{content ?? ""}</Markdown>;
  }, [content, kind, namespace, fallback, generatedTitle, preferTitle, hasLayout, resolveInternalLink, resolveInternalDownload, resolveInternalMedia]);
  if (content === null) return <section className="document-content"><h1 className="document-title">{fallback}</h1><p className="hint">이 경로에서 성공적으로 읽은 원문이 없습니다.</p></section>;
  if (kind !== "record" && !/\.(md|markdown)$/i.test(path)) return <section className="document-content" aria-label="원문"><h1 className="document-title">{fallback}</h1>{content.trim() ? <pre className="source-text">{content}</pre> : <p className="hint">원문이 비어 있습니다.</p>}</section>;
  return <section className="document-content">
    <div className="document-preview" ref={preview} aria-label="문서 미리보기">
      {content.trim() ? <DocumentLayoutContext.Provider value={{ afterTitle, bodyOverride, watchSummary }}>{rendered}</DocumentLayoutContext.Provider> : hasLayout ? <><header className="document-header"><h1>{fallback}</h1>{afterTitle}</header>{bodyOverride ?? <p className="hint">원문이 비어 있습니다.</p>}</> : <><h1>{fallback}</h1><p className="hint">원문이 비어 있습니다.</p></>}
    </div>
  </section>;
}
