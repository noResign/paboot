import fs from 'node:fs/promises';

import { inspectRasterImage } from '../../../attachments/image-info.js';
import { resolvePathAccess } from '../security/path-policy.js';
import { estimateTokens } from '../tokens.js';
import type { ToolDescriptor } from '../types.js';
import { isRecord, looksBinary } from './file-utils.js';
import type { ToolCallContext, ToolImplementation, ToolResult } from './types.js';
import { ToolError } from './types.js';

const DEFAULT_LIMIT = 2_000;
const MAX_LIMIT = 2_000;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 16_384;
const MAX_IMAGE_PIXELS = 100_000_000;
const MAX_OUTPUT_TOKENS = 8_000;
const MAX_LINE_CHARS = 4_000;

export interface ReadToolOptions {
  defaultLimit?: number;
  maxLimit?: number;
  maxFileBytes?: number;
  maxOutputTokens?: number;
  maxLineChars?: number;
  /** Whether the active model accepts image blocks (defaults to true). */
  supportsImages?: boolean;
  measure?: (text: string) => number;
  /** Called with the canonical path after a successful read. */
  recordRead?: (resolvedPath: string) => void;
}

interface ReadArgs {
  filePath: string;
  offset: number;
  limit: number;
}

/** Numbered, bounded text file reader with PathPolicy enforcement. */
export function createReadTool(options: ReadToolOptions = {}): ToolImplementation {
  const defaultLimit = options.defaultLimit ?? DEFAULT_LIMIT;
  const maxLimit = options.maxLimit ?? MAX_LIMIT;
  const maxFileBytes = options.maxFileBytes ?? MAX_FILE_BYTES;
  const maxOutputTokens = options.maxOutputTokens ?? MAX_OUTPUT_TOKENS;
  const maxLineChars = options.maxLineChars ?? MAX_LINE_CHARS;
  const measure = options.measure ?? estimateTokens;
  const supportsImages = options.supportsImages !== false;
  const descriptor: ToolDescriptor = {
    name: 'Read',
    title: 'Read',
    description: supportsImages
      ? 'Read a text file or local image (PNG, JPEG, WebP, GIF) from the local filesystem. Returns numbered lines for text files, or attaches image content for inspection.'
      : 'Read a text file from the local filesystem. Returns numbered lines.',
    inputSchema: {
      type: 'object',
      properties: {
        file_path: { type: 'string', description: 'Absolute or cwd-relative file path.' },
        offset: { type: 'integer', minimum: 1, description: '1-based first line to return.' },
        limit: { type: 'integer', minimum: 1, description: 'Maximum number of lines.' },
      },
      required: ['file_path'],
      additionalProperties: false,
    },
    source: { kind: 'native', id: 'builtin' },
    sideEffect: 'read',
    concurrencySafe: true,
    timeoutMs: 10_000,
  };

  return {
    descriptor,
    async call(input: unknown, context: ToolCallContext): Promise<ToolResult> {
      const args = parseReadArgs(input, defaultLimit, maxLimit);
      const access = resolvePathAccess({
        policy: context.agent.pathPolicy,
        cwd: context.agent.cwd,
        requestedPath: args.filePath,
        capability: 'read',
      });
      let stat;
      try {
        stat = await fs.stat(access.path);
      } catch {
        throw new ToolError(`file not found: ${args.filePath}`, 'read_not_found');
      }
      if (!stat.isFile()) throw new ToolError(`not a file: ${args.filePath}`, 'read_not_file');
      if (stat.size > maxFileBytes) {
        throw new ToolError(
          `file is too large: ${stat.size} bytes (max ${maxFileBytes})`,
          'read_file_too_large',
        );
      }

      const buffer = await fs.readFile(access.path);
      const imageInfo = inspectRasterImage(buffer);
      if (imageInfo) {
        if (!supportsImages) {
          throw new ToolError(
            `current model does not support reading images: ${args.filePath}`,
            'read_images_unsupported',
          );
        }
        if (
          imageInfo.width > MAX_IMAGE_DIMENSION ||
          imageInfo.height > MAX_IMAGE_DIMENSION ||
          imageInfo.width * imageInfo.height > MAX_IMAGE_PIXELS
        ) {
          throw new ToolError(
            `image dimensions are too large: ${imageInfo.width}x${imageInfo.height}`,
            'read_image_too_large',
          );
        }
        options.recordRead?.(access.path);
        return {
          content: `[image: ${access.path} (${imageInfo.mediaType}, ${imageInfo.width}x${imageInfo.height}, ${buffer.length} bytes)]`,
          isError: false,
          images: [
            {
              filePath: access.path,
              mediaType: imageInfo.mediaType,
              bytes: buffer.length,
              width: imageInfo.width,
              height: imageInfo.height,
            },
          ],
          meta: {
            path: access.path,
            kind: 'image',
            mediaType: imageInfo.mediaType,
            bytes: buffer.length,
            width: imageInfo.width,
            height: imageInfo.height,
          },
        };
      }
      if (looksBinary(buffer)) {
        throw new ToolError(`binary file cannot be read: ${args.filePath}`, 'read_binary');
      }
      const text = new TextDecoder('utf-8', { fatal: false }).decode(buffer);
      const lines = text.split(/\r?\n/);
      if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop();
      if (args.offset > lines.length) {
        throw new ToolError(
          `offset ${args.offset} is beyond end of file (${lines.length} lines)`,
          'read_offset_out_of_range',
        );
      }

      const selected = lines.slice(args.offset - 1, args.offset - 1 + args.limit);
      const output: string[] = [];
      let outputTokens = 0;
      let truncatedOutput = false;
      let lastLine = args.offset - 1;
      for (let index = 0; index < selected.length; index += 1) {
        const lineNumber = args.offset + index;
        let line = selected[index]!;
        if (line.length > maxLineChars) line = `${line.slice(0, maxLineChars)}…`;
        const rendered = `${String(lineNumber).padStart(6, ' ')}→${line}`;
        const tokens = measure(rendered) + 1;
        if (outputTokens + tokens > maxOutputTokens) {
          truncatedOutput = true;
          break;
        }
        output.push(rendered);
        outputTokens += tokens;
        lastLine = lineNumber;
      }
      if (truncatedOutput) {
        output.push(`[output truncated at ${maxOutputTokens} tokens]`);
        if (lastLine < lines.length) {
          output.push(
            `[showing lines ${args.offset}-${lastLine} of ${lines.length}; use offset=${lastLine + 1} to continue]`,
          );
        }
      } else if (lastLine < lines.length) {
        output.push(
          `[showing lines ${args.offset}-${lastLine} of ${lines.length}; use offset=${lastLine + 1} to continue]`,
        );
      }
      options.recordRead?.(access.path);
      return {
        content: output.join('\n'),
        isError: false,
        meta: {
          path: access.path,
          lines: lines.length,
          offset: args.offset,
          limit: args.limit,
          truncated: truncatedOutput,
        },
      };
    },
  };
}

function parseReadArgs(input: unknown, defaultLimit: number, maxLimit: number): ReadArgs {
  if (!isRecord(input)) throw new ToolError('Read input must be an object', 'read_invalid_input');
  const filePath = input['file_path'];
  if (typeof filePath !== 'string' || filePath.trim() === '') {
    throw new ToolError('file_path must be a non-empty string', 'read_invalid_input');
  }
  const offset = positiveInteger(input['offset'], 1, 'offset');
  const limit = positiveInteger(input['limit'], defaultLimit, 'limit');
  if (limit > maxLimit) {
    throw new ToolError(`limit must be <= ${maxLimit}`, 'read_invalid_input');
  }
  return { filePath, offset, limit };
}

function positiveInteger(value: unknown, fallback: number, field: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new ToolError(`${field} must be a positive integer`, 'read_invalid_input');
  }
  return value;
}

