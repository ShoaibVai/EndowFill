/**
 * routes/extract.ts — POST /api/ai/extract
 *
 * Body:  { ocrResult: { pageCount, pages: [{ pageIndex, markdown, detections }] } }
 * Reply: { items: [{ id, label, value, category, confidence, sourceBBox, pageIndex }] }
 *
 * When OPENCODE_GO_API_KEY is configured, calls OpenCode Go (default
 * deepseek-v4.1-flash) to structure the OCR transcript into labeled items and
 * maps each item's `detectionIndex` back to its source bbox. Otherwise falls
 * back to deterministic label/value extraction over the OCR detections.
 */

import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { chatJson } from '../chatJson.js';
import { UpstreamError } from '../opencodeGo.js';
import {
  EXTRACT_SYSTEM,
  extractUserPrompt,
  type ExtractDetectionInput,
} from '../prompts.js';
import { extractItems, isKnownCategory } from '../ocr/extractRules.js';
import { HttpError, type NormalizedBBox } from '../validate.js';

const MAX_MARKDOWN_CHARS_PER_PAGE = 8000;
const MAX_PAGES = 20;
const MAX_DETECTIONS = 300;
const MAX_MODEL_DETECTIONS = 200;

const KNOWN_CATEGORIES = new Set([
  'identity',
  'contact',
  'address',
  'education',
  'date',
  'id_number',
  'image',
  'signature',
  'document',
  'other',
]);

interface OcrDetectionInput {
  pageIndex?: unknown;
  bbox?: unknown;
  label?: unknown;
  text?: unknown;
}

interface OcrPageInput {
  pageIndex?: unknown;
  markdown?: unknown;
  detections?: unknown;
}

interface FlatDetection extends ExtractDetectionInput {
  bbox: NormalizedBBox | null;
}

interface RawItem {
  label?: unknown;
  value?: unknown;
  category?: unknown;
  confidence?: unknown;
  detectionIndex?: unknown;
}

interface ItemReply {
  id: string;
  label: string;
  value: string;
  category: string;
  confidence: number;
  sourceBBox: NormalizedBBox | null;
  pageIndex: number | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseOcrResult(body: unknown): { pages: OcrPageInput[] } {
  if (!isRecord(body) || !isRecord(body.ocrResult) || !Array.isArray(body.ocrResult.pages)) {
    throw new HttpError('Request body must be { ocrResult: { pages: [...] } }.', 400, 'bad_request');
  }
  if (body.ocrResult.pages.length > MAX_PAGES) {
    throw new HttpError(`Too many pages in one request (max ${MAX_PAGES}).`, 413, 'too_many_pages');
  }
  return { pages: body.ocrResult.pages as OcrPageInput[] };
}

function flattenDetections(pages: OcrPageInput[]): FlatDetection[] {
  const flat: FlatDetection[] = [];
  pages.forEach((page, pagePosition) => {
    const pageIndex =
      typeof page.pageIndex === 'number' && Number.isInteger(page.pageIndex)
        ? page.pageIndex
        : pagePosition;
    const detections = Array.isArray(page.detections) ? (page.detections as OcrDetectionInput[]) : [];
    for (const detection of detections) {
      if (flat.length >= MAX_MODEL_DETECTIONS) return;
      if (!isRecord(detection)) continue;
      const text = typeof detection.text === 'string' ? detection.text.trim() : '';
      if (!text) continue;
      flat.push({
        index: flat.length,
        pageIndex,
        label:
          typeof detection.label === 'string' && detection.label.trim() ? detection.label : 'text',
        text: text.length > 500 ? `${text.slice(0, 500)}…` : text,
        bbox: isRecord(detection.bbox) ? (detection.bbox as unknown as NormalizedBBox) : null,
      });
    }
  });
  return flat;
}

function normalizeItems(raw: unknown, detections: FlatDetection[]): ItemReply[] {
  if (!Array.isArray(raw)) return [];
  const items: ItemReply[] = [];
  for (const entry of raw as RawItem[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const label = typeof entry.label === 'string' ? entry.label.trim() : '';
    const value = typeof entry.value === 'string' ? entry.value.trim() : '';
    if (!label || !value) continue;

    const category =
      typeof entry.category === 'string' && KNOWN_CATEGORIES.has(entry.category.toLowerCase())
        ? entry.category.toLowerCase()
        : 'other';
    const confidenceRaw =
      typeof entry.confidence === 'number' && Number.isFinite(entry.confidence)
        ? entry.confidence
        : 0.5;
    const confidence = Math.min(1, Math.max(0, confidenceRaw));

    let sourceBBox: NormalizedBBox | null = null;
    let pageIndex: number | null = null;
    if (typeof entry.detectionIndex === 'number' && Number.isInteger(entry.detectionIndex)) {
      const detection = detections[entry.detectionIndex];
      if (detection) {
        sourceBBox = detection.bbox;
        pageIndex = detection.pageIndex;
      }
    }

    items.push({
      id: `item-${items.length + 1}`,
      label,
      value,
      category,
      confidence,
      sourceBBox,
      pageIndex,
    });
  }
  return items;
}

export function registerExtractRoute(
  app: FastifyInstance,
  rateLimit?: { max: number; timeWindow: number }
): void {
  app.post(
    '/api/ai/extract',
    { config: rateLimit ? { rateLimit } : undefined },
    async (request, reply) => {
      const { pages } = parseOcrResult(request.body);

      if (config.openCodeGoApiKey) {
        const transcripts = pages.map((page, position) => {
          const pageIndex =
            typeof page.pageIndex === 'number' && Number.isInteger(page.pageIndex)
              ? page.pageIndex
              : position;
          const markdown = typeof page.markdown === 'string' ? page.markdown : '';
          return {
            pageIndex,
            markdown:
              markdown.length > MAX_MARKDOWN_CHARS_PER_PAGE
                ? `${markdown.slice(0, MAX_MARKDOWN_CHARS_PER_PAGE)}\n…(truncated)`
                : markdown,
          };
        });
        const detections = flattenDetections(pages);

        let parsed: { items?: unknown };
        try {
          parsed = await chatJson<{ items?: unknown }>(
            {
              system: EXTRACT_SYSTEM,
              userText: extractUserPrompt(transcripts, detections),
              maxTokens: 4096,
            },
            'extract'
          );
        } catch (error) {
          if (error instanceof UpstreamError) {
            throw new HttpError(
              error.message,
              error.status === 0 ? 502 : error.status,
              'extract_upstream_failed'
            );
          }
          throw error;
        }
        return reply.send({ items: normalizeItems(parsed.items, detections) });
      }

      const normalizedPages = pages.map((page, position) => {
        const pageIndex =
          typeof page.pageIndex === 'number' && Number.isInteger(page.pageIndex)
            ? page.pageIndex
            : position;
        const rawDetections = Array.isArray(page.detections)
          ? (page.detections as OcrDetectionInput[])
          : [];
        const detections = rawDetections
          .slice(0, MAX_DETECTIONS)
          .filter(isRecord)
          .map((det) => ({
            pageIndex,
            bbox: det.bbox as NormalizedBBox | null,
            label: 'text',
            text: typeof det.text === 'string' ? det.text.trim() : '',
          }))
          .filter(
            (det): det is typeof det & { bbox: NormalizedBBox } =>
              det.text.length > 0 && det.bbox !== null
          );
        return { pageIndex, detections };
      });

      const drafts = extractItems(normalizedPages);

      const items: ItemReply[] = drafts.map((draft, index) => ({
        id: `item-${index + 1}`,
        label: draft.label,
        value: draft.value,
        category: isKnownCategory(draft.category) ? draft.category : 'other',
        confidence: Math.min(1, Math.max(0, draft.confidence)),
        sourceBBox: draft.sourceBBox,
        pageIndex: draft.pageIndex,
      }));

      return reply.send({ items });
    }
  );
}
