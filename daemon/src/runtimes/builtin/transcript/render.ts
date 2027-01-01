import fs from 'node:fs/promises';
import { inspectRasterImage } from '../../../attachments/image-info.js';
import type { LlmContentBlock, LlmImageBlock, LlmMessage } from '../../../llm/types.js';
import { log } from '../../../platform/log.js';
import type {
  NativeMessage,
  TranscriptContentBlock,
  TranscriptToolImage,
} from '../../../types/transcript.js';
import { resolvePathAccess } from '../security/path-policy.js';
import type { ResolvedPathPolicy } from '../types.js';
import { projectActiveMessages } from './projection.js';

type ImageBlock = Extract<TranscriptContentBlock, { type: 'image' }>;

export type TranscriptImageResolver = (
  block: ImageBlock,
) => Promise<LlmContentBlock | null> | LlmContentBlock | null;

export type TranscriptToolImageResolver = (
  image: TranscriptToolImage,
) => Promise<LlmImageBlock | null> | LlmImageBlock | null;

const MAX_TOOL_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_TOOL_IMAGE_DIMENSION = 16_384;
const MAX_TOOL_IMAGE_PIXELS = 100_000_000;

export interface TranscriptRenderOptions {
  /**
   * P3.2 can render with a placeholder. P3.7's attachment store supplies the
   * actual provider image block here, so transcript storage never contains
   * base64 bytes.
   */
  resolveImage?: TranscriptImageResolver;
  /**
   * Resolves local image files referenced by `tool_result.images` on demand at
   * model-request time, re-validating PathPolicy and image headers without
   * ever storing base64 bytes in SQLite.
   */
  resolveToolImage?: TranscriptToolImageResolver;
  /** When false, historical images become text placeholders. Default true. */
  supportsImages?: boolean;
  /**
   * Compaction stage 1: tool results at or before this seq (and larger than
   * `toolResultKeepBytes`) render as short placeholders. The transcript itself
   * is never modified.
   */
  pruneToolResultsThroughSeq?: number;
  /** Minimum byte size worth pruning (default 8 KiB). */
  toolResultKeepBytes?: number;
  /** Current provider id; signed reasoning blocks only replay for the matching provider. */
  provider?: string;
}

/** Bridge the attachment store into the transcript renderer. */
export function createAttachmentImageResolver(store: {
  providerImage(
    id: string,
    expectedMediaType?: ImageBlock['mediaType'],
  ): Promise<{ mediaType: ImageBlock['mediaType']; data: string }>;
}): TranscriptImageResolver {
  return async (block) => {
    const image = await store.providerImage(block.attachmentId, block.mediaType);
    return { type: 'image', mediaType: image.mediaType, data: image.data };
  };
}

/**
 * Re-read local image files referenced by `Read` tool results at request time.
 * Always re-checks `PathPolicy`, size/dimension limits, and magic bytes so a
 * modified/swapped file can never leak non-image content or escape policy.
 */
export function createToolFileImageResolver(input: {
  policy: ResolvedPathPolicy;
  cwd: string;
  maxFileBytes?: number;
}): TranscriptToolImageResolver {
  const maxFileBytes = input.maxFileBytes ?? MAX_TOOL_IMAGE_BYTES;
  return async (image) => {
    const access = resolvePathAccess({
      policy: input.policy,
      cwd: input.cwd,
      requestedPath: image.filePath,
      capability: 'read',
    });
    const stat = await fs.stat(access.path);
    if (!stat.isFile()) throw new Error('not a file');
    if (stat.size > maxFileBytes) throw new Error(`image exceeds ${maxFileBytes} bytes`);
    const buffer = await fs.readFile(access.path);
    const info = inspectRasterImage(buffer);
    if (!info) throw new Error('file is no longer a supported image');
    if (
      info.width > MAX_TOOL_IMAGE_DIMENSION ||
      info.height > MAX_TOOL_IMAGE_DIMENSION ||
      info.width * info.height > MAX_TOOL_IMAGE_PIXELS
    ) {
      throw new Error(`image dimensions exceed limit (${info.width}x${info.height})`);
    }
    return {
      type: 'image',
      mediaType: info.mediaType,
      data: buffer.toString('base64'),
    };
  };
}

/**
 * Project the durable thread into the neutral message array consumed by the
 * shared LLM adapters. It drops all but the latest runtime-context snapshot,
 * merges consecutive tool results into one user message, and keeps tool-call /
 * tool-result pairing intact.
 */
export async function renderTranscriptMessages(
  messages: readonly NativeMessage[],
  options: TranscriptRenderOptions = {},
): Promise<LlmMessage[]> {
  const out: LlmMessage[] = [];
  let pendingToolResults: LlmContentBlock[] = [];
  let pendingResultIds = new Set<string>();

  const flushToolResults = (): void => {
    if (pendingToolResults.length === 0) return;
    out.push({ role: 'user', content: pendingToolResults });
    pendingToolResults = [];
    pendingResultIds = new Set<string>();
  };

  /** Render tool results, deduping ids within one assistant exchange. */
  const renderResults = async (
    message: NativeMessage,
    seen: Set<string>,
  ): Promise<LlmContentBlock[]> => {
    const blocks = await renderToolResultBlocks(message, options);
    return blocks.filter((block) => {
      if (block.type !== 'tool_result') return true;
      if (seen.has(block.toolUseId)) return false;
      seen.add(block.toolUseId);
      return true;
    });
  };

  const projected = projectActiveMessages(messages);
  let lastUserIndex = -1;
  for (let index = projected.length - 1; index >= 0; index -= 1) {
    if (projected[index]!.role === 'user') {
      lastUserIndex = index;
      break;
    }
  }
  for (let index = 0; index < projected.length; index += 1) {
    const message = projected[index]!;
    if (message.role === 'tool') {
      pendingToolResults.push(...(await renderResults(message, pendingResultIds)));
      continue;
    }
    flushToolResults();
    if (message.role === 'user') {
      const content = await renderUserBlocks(message, options);
      if (content.length > 0) out.push({ role: 'user', content });
      continue;
    }

    const inActiveTurn = index > lastUserIndex;
    const content = await renderAssistantBlocks(message, options, inActiveTurn);
    if (content.length > 0) out.push({ role: 'assistant', content });

    // A crashed or cancelled run can leave assistant tool calls without a
    // result. Providers reject the whole request in that case, so synthesize a
    // paired error result and keep the session usable.
    const results: LlmContentBlock[] = [];
    const answered = new Set<string>();
    let next = index + 1;
    while (next < projected.length && projected[next]!.role === 'tool') {
      results.push(...(await renderResults(projected[next]!, answered)));
      next += 1;
    }
    for (const block of message.blocks) {
      if (block.type !== 'tool_call' || answered.has(block.id)) continue;
      answered.add(block.id);
      results.push({
        type: 'tool_result',
        toolUseId: block.id,
        content: 'interrupted: no result was recorded for this tool call',
        isError: true,
      });
    }
    if (results.length > 0) out.push({ role: 'user', content: results });
    index = next - 1;
  }
  flushToolResults();
  return out;
}

async function renderUserBlocks(
  message: NativeMessage,
  options: TranscriptRenderOptions,
): Promise<LlmContentBlock[]> {
  const out: LlmContentBlock[] = [];
  for (const block of message.blocks) {
    switch (block.type) {
      case 'text':
        if (block.text) out.push({ type: 'text', text: block.text });
        break;
      case 'image': {
        const resolved = await resolveImage(block, options);
        out.push(resolved);
        break;
      }
      case 'tool_result':
        out.push(await toolResultBlock(block, message, options));
        break;
      case 'reasoning':
      case 'tool_call':
        break;
    }
  }
  return out;
}

async function renderAssistantBlocks(
  message: NativeMessage,
  options: TranscriptRenderOptions,
  inActiveTurn: boolean,
): Promise<LlmContentBlock[]> {
  const out: LlmContentBlock[] = [];
  for (const block of message.blocks) {
    switch (block.type) {
      case 'text':
        if (block.text) out.push({ type: 'text', text: block.text });
        break;
      case 'tool_call':
        out.push({
          type: 'tool_use',
          id: block.id,
          name: block.name,
          input: parseToolArguments(block.arguments),
        });
        break;
      case 'image': {
        const resolved = await resolveImage(block, options);
        out.push(resolved);
        break;
      }
      case 'reasoning': {
        const sameProvider =
          !options.provider || !block.provider || block.provider === options.provider;
        if (!sameProvider) break;
        if (block.signature) {
          out.push({ type: 'thinking', thinking: block.text, signature: block.signature });
        } else if (inActiveTurn && block.text) {
          // Unsigned reasoning (e.g. OpenAI-compatible `reasoning_content` from
          // DeepSeek / Qwen) is only replayed across tool-use steps within the
          // active user turn; Anthropic ignores unsigned thinking blocks.
          out.push({ type: 'thinking', thinking: block.text });
        }
        break;
      }
      case 'tool_result':
        // Tool results belong to role=tool.
        break;
    }
  }
  return out;
}

async function renderToolResultBlocks(
  message: NativeMessage,
  options: TranscriptRenderOptions,
): Promise<LlmContentBlock[]> {
  const out: LlmContentBlock[] = [];
  for (const block of message.blocks) {
    if (block.type === 'tool_result') out.push(await toolResultBlock(block, message, options));
    else if (block.type === 'image') out.push(await resolveImage(block, options));
    else if (block.type === 'text' && block.text) out.push({ type: 'text', text: block.text });
  }
  return out;
}

async function toolResultBlock(
  block: Extract<TranscriptContentBlock, { type: 'tool_result' }>,
  message: NativeMessage,
  options: TranscriptRenderOptions,
): Promise<LlmContentBlock> {
  const pruneThrough = options.pruneToolResultsThroughSeq;
  const keepBytes = options.toolResultKeepBytes ?? 8 * 1024;
  const withinPruneWindow = pruneThrough !== undefined && message.seq <= pruneThrough;
  const prunedText = withinPruneWindow && block.content.length > keepBytes;
  let content = prunedText ? prunedToolResult(block.content) : block.content;

  if (!block.images || block.images.length === 0) {
    return {
      type: 'tool_result',
      toolUseId: block.toolUseId,
      content,
      ...(block.isError ? { isError: true } : {}),
    };
  }

  // Stage-1 pruning always drops old tool-result images so earlier visual
  // tokens do not keep piling up across turns.
  if (withinPruneWindow) {
    content = `${content}\n[earlier tool image omitted to save context]`;
    return {
      type: 'tool_result',
      toolUseId: block.toolUseId,
      content,
      ...(block.isError ? { isError: true } : {}),
    };
  }

  const resolvedImages: LlmImageBlock[] = [];
  const omittedNotes: string[] = [];
  for (const image of block.images) {
    if (options.supportsImages === false) {
      omittedNotes.push(
        `[image ${image.filePath} omitted: ${image.mediaType}, ${image.width}x${image.height}; current model does not support images]`,
      );
      continue;
    }
    if (!options.resolveToolImage) {
      omittedNotes.push(
        `[image ${image.filePath} omitted: ${image.mediaType}, ${image.width}x${image.height}; image data is unavailable]`,
      );
      continue;
    }
    try {
      const resolved = await options.resolveToolImage(image);
      if (resolved) {
        resolvedImages.push(resolved);
      } else {
        omittedNotes.push(
          `[image ${image.filePath} omitted: ${image.mediaType}, ${image.width}x${image.height}; image data is unavailable]`,
        );
      }
    } catch (error) {
      log.warn(
        `builtin transcript: tool image ${image.filePath} could not be loaded: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
      omittedNotes.push(
        `[image ${image.filePath} omitted: ${image.mediaType}, ${image.width}x${image.height}; image data is unavailable]`,
      );
    }
  }
  if (omittedNotes.length > 0) {
    content = content ? `${content}\n${omittedNotes.join('\n')}` : omittedNotes.join('\n');
  }
  return {
    type: 'tool_result',
    toolUseId: block.toolUseId,
    content,
    ...(resolvedImages.length > 0 ? { images: resolvedImages } : {}),
    ...(block.isError ? { isError: true } : {}),
  };
}

/** Keep a spill pointer when the old result references one. */
function prunedToolResult(content: string): string {
  const spill = /full output:\s*(\S[^\n]*)/.exec(content)?.[1]?.trim();
  return (
    `[earlier tool result omitted to save context: ${content.length} chars` +
    `${spill ? `; full output: ${spill}` : ''}]`
  );
}

async function resolveImage(
  block: ImageBlock,
  options: TranscriptRenderOptions,
): Promise<LlmContentBlock> {
  if (!block.offloaded && options.supportsImages !== false && options.resolveImage) {
    try {
      const resolved = await options.resolveImage(block);
      if (resolved) return resolved;
    } catch (error) {
      // A missing/corrupted attachment must not brick every later turn: the
      // transcript keeps the reference forever, so degrade to a placeholder.
      log.warn(
        `builtin transcript: image ${block.attachmentId} could not be loaded: ` +
          `${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const reason = options.supportsImages === false
    ? 'current model does not support images'
    : 'image data is unavailable';
  return {
    type: 'text',
    text: `[image ${block.attachmentId} omitted: ${block.mediaType}, ${block.width}x${block.height}; ${reason}]`,
  };
}

function parseToolArguments(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return {};
  }
}
