import { useEffect, useMemo, useRef } from 'react';
import { formatBytes } from '../../../../shared/format';
import { mediaKindOf, mediaUrl } from '../../../../shared/media';
import { useConnection } from '../../store/connection';
import { Markdown } from '../chat/Markdown';
import { fileName } from './pathLabel';
import type { FileContentDto } from '../../../../shared/contract';

const MARKDOWN_FILE = /\.(md|markdown)$/i;
/** Large ranges align their start near the top instead of centering past the start. */
const LARGE_RANGE_LINES = 15;

/**
 * The text viewer. Binary and >1 MiB files are deliberately not previewed —
 * the daemon caps `content` at `MAX_CONTENT_BYTES` and flags both, so the client
 * shows size + path instead of a megabyte of mojibake.
 *
 * Markdown is rendered instead of shown as source, matching the mobile clients.
 * Images/videos stream from `/api/files/raw` through `paboot-media://` instead
 * of going through the size-capped text endpoint.
 */
export function FileContent({
  file,
  workspaceId,
  highlightLine,
  highlightEndLine,
  focusSeq,
}: {
  file: FileContentDto;
  workspaceId: string | null;
  highlightLine?: number;
  highlightEndLine?: number;
  focusSeq?: number;
}) {
  const connectionId = useConnection((state) => state.activeId);
  const codeRef = useRef<HTMLDivElement>(null);
  const isMarkdown = MARKDOWN_FILE.test(file.path);
  const lines = useMemo(
    () => (isMarkdown || file.binary || (file.content === '' && file.size > 0) ? null : file.content.split('\n')),
    [isMarkdown, file.binary, file.content, file.size],
  );

  useEffect(() => {
    if (!highlightLine || !codeRef.current) return;
    const container = codeRef.current;
    const raf = window.requestAnimationFrame(() => {
      const target = container.querySelector<HTMLElement>(`[data-line="${highlightLine}"]`);
      if (!target) return;
      const scroller = container.closest<HTMLElement>('.fpane-body');
      const isLargeRange =
        highlightEndLine !== undefined && highlightEndLine - highlightLine > LARGE_RANGE_LINES;
      if (scroller) {
        const scrollerRect = scroller.getBoundingClientRect();
        const targetRect = target.getBoundingClientRect();
        const delta = targetRect.top - scrollerRect.top;
        const offset = isLargeRange ? 32 : Math.max(0, (scroller.clientHeight - targetRect.height) / 2);
        scroller.scrollTop = Math.max(0, scroller.scrollTop + delta - offset);
      } else {
        target.scrollIntoView({ block: isLargeRange ? 'start' : 'center' });
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [file.path, highlightLine, highlightEndLine, focusSeq]);

  const mediaKind = mediaKindOf(file.path);
  if (mediaKind) {
    if (!connectionId || !workspaceId) {
      return <div className="fnotice">尚未连接 daemon。</div>;
    }
    const src = mediaUrl({ connectionId, workspaceId, root: file.root, path: file.path });
    return (
      <div className="fmedia">
        {mediaKind === 'image' ? (
          <img src={src} alt={fileName(file.path)} />
        ) : (
          <video src={src} controls playsInline preload="metadata" />
        )}
      </div>
    );
  }
  if (file.binary) {
    return <div className="fnotice">二进制文件，不预览。{formatBytes(file.size)}</div>;
  }
  if (file.content === '' && file.size > 0) {
    return <div className="fnotice">这个文件没有可显示的文本内容（{formatBytes(file.size)}）。</div>;
  }
  const endLine = highlightLine ? Math.max(highlightLine, highlightEndLine ?? highlightLine) : 0;
  return (
    <>
      {file.truncated && (
        <div className="fnotice">文件超过 1 MiB，只显示前面部分（共 {formatBytes(file.size)}）。</div>
      )}
      {isMarkdown ? (
        <Markdown text={file.content} />
      ) : (
        <div ref={codeRef} className="fdiff fcode-view">
          {(lines ?? []).map((lineText, idx) => {
            const lineNo = idx + 1;
            const highlighted = highlightLine !== undefined && lineNo >= highlightLine && lineNo <= endLine;
            return (
              <div
                key={lineNo}
                data-line={lineNo}
                className={`fdiff-ln fcode-row${highlighted ? ' is-highlighted' : ''}`}
              >
                <span className="fdiff-gutter fcode-ln">{lineNo}</span>
                <span className="fdiff-text fcode-text">{lineText || ' '}</span>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
