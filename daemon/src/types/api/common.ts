// Transport contract types: common.
// Re-exported through `types/api.ts`; keep existing imports on that path.

/** Public metadata for an uploaded image attachment; bytes are fetched separately. */
export interface AttachmentDto {
  id: string;
  mediaType: 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
  bytes: number;
  width: number;
  height: number;
  sha256: string;
}

export interface ApiError {
  error: string;
  code?: string;
  message?: string;
}

export type ProductPermissionMode = 'ask' | 'acceptEdits' | 'bypass';
