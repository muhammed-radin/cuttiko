/**
 * Source store: the selected video (YouTube URL or local upload), its
 * metadata, and inspect/upload state. Cleared on "New clip".
 *
 * Exports: useSourceStore.
 */

import { create } from 'zustand';
import { cuttikoApi, ApiRequestError } from '@/lib/cuttiko/client/api';
import type { Source, VideoMeta, YtAudio, YtQuality } from '@/lib/cuttiko/shared/types';

/** Source tab id. */
export type SourceTab = 'youtube' | 'disk';

/** Source state shape. */
interface SourceState {
  tab: SourceTab;
  youtubeUrl: string;
  source: Source | null;
  meta: VideoMeta | null;
  inspecting: boolean;
  uploading: boolean;
  error: string | null;
  /** Selected YouTube video quality (height cap / best). */
  ytQuality: YtQuality;
  /** Selected YouTube audio container. */
  ytAudio: YtAudio;

  /**
   * Switch source tab (clears the resolved source).
   *
   * @param tab Tab id.
   */
  setTab: (tab: SourceTab) => void;

  /**
   * Set the raw YouTube URL text (no fetch).
   *
   * @param url Text.
   */
  setYoutubeUrl: (url: string) => void;

  /**
   * Inspect a YouTube URL and resolve it as the active source on success.
   *
   * @param url Watch URL.
   * @returns True on success.
   */
  resolveYoutube: (url: string) => Promise<boolean>;

  /**
   * Upload + inspect a local file and resolve it as the active source.
   *
   * @param file File object.
   * @returns True on success.
   */
  resolveFile: (file: File) => Promise<boolean>;

  /**
   * Clear the resolved source (VideoCard X button).
   */
  clear: () => void;

  /**
   * Set the YouTube download quality tier.
   *
   * @param q Quality tier.
   */
  setYtQuality: (q: YtQuality) => void;

  /**
   * Set the YouTube audio container.
   *
   * @param a Audio container.
   */
  setYtAudio: (a: YtAudio) => void;
}

export const useSourceStore = create<SourceState>((set) => ({
  tab: 'youtube',
  youtubeUrl: '',
  source: null,
  meta: null,
  inspecting: false,
  uploading: false,
  error: null,
  ytQuality: '1080',
  ytAudio: 'best',

  setTab: (tab) => set({ tab, source: null, meta: null, error: null }),

  setYoutubeUrl: (url) => set({ youtubeUrl: url }),

  resolveYoutube: async (url) => {
    set({ inspecting: true, error: null });
    try {
      const result = await cuttikoApi.inspectYoutube(url);
      if (result.valid) {
        set({
          source: { type: 'youtube', url: result.url },
          meta: result.meta,
          inspecting: false,
        });
        return true;
      }
      set({ inspecting: false, error: result.message, source: null, meta: null });
      return false;
    } catch (e) {
      const msg = e instanceof ApiRequestError ? e.message : 'YouTube lookup failed.';
      set({ inspecting: false, error: msg, source: null, meta: null });
      return false;
    }
  },

  resolveFile: async (file) => {
    set({ uploading: true, inspecting: true, error: null });
    try {
      const upload = await cuttikoApi.uploadVideo(file);
      set({ uploading: false });
      const result = await cuttikoApi.inspectLocal(upload.uploadId, upload.fileName);
      if (result.valid) {
        set({
          source: { type: 'local', uploadId: result.uploadId, fileName: upload.fileName },
          meta: { ...result.meta, ...(upload.sizeBytes ? { sizeBytes: upload.sizeBytes } : {}) },
          inspecting: false,
        });
        return true;
      }
      set({ inspecting: false, error: result.message, source: null, meta: null });
      return false;
    } catch (e) {
      const msg = e instanceof ApiRequestError ? e.message : 'Upload failed.';
      set({ uploading: false, inspecting: false, error: msg, source: null, meta: null });
      return false;
    }
  },

  clear: () => set({ source: null, meta: null, error: null }),

  setYtQuality: (q) => set({ ytQuality: q }),

  setYtAudio: (a) => set({ ytAudio: a }),
}));
