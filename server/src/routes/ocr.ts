/**
 * routes/ocr.ts — POST /api/ai/ocr
 *
 * Body:  { pages: [{ pageIndex, image_base64, mimeType }], dpi?, filename? }
 * Reply: { pageCount, pages: [{ pageIndex, markdown, detections: [...] }] }
 *
 * When OPENCODE_GO_API_KEY is configured, calls OpenCode Go (default
 * deepseek-v4.1-flash) per page with vision input. Otherwise falls back to the
 * local PaddleOCR ONNX engine.
 */

import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { chatJson } from '../chatJson.js';
import { UpstreamError } from '../opencodeGo.js';
import { OCR_SYSTEM, ocrUserPrompt } from '../prompts.js';
import { OcrModelError, recognizeImage } from '../ocr/engine.js';
import { decodePage } from '../ocr/pages.js';
import { reconstructMarkdown } from '../ocr/markdown.js';
import { HttpError, normalizeBBox, parsePagesBody, type NormalizedBBox } from '../validate.js';

interface RawDetection {
  label?: unknown;
  text?: unknown;
  bbox?: unknown;
}

interface OcrPageModel {
  markdown?: unknown;
  detections?: unknown;
}

interface OcrDetectionReply {
  pageIndex: number;
  bbox: NormalizedBBox;
  label: string;
  text: string;
}

interface OcrPageReply {
  pageIndex: number;
  markdown: string;
  detections: OcrDetectionReply[];
}

function normalizeDetections(raw: unknown, pageIndex: number): OcrDetectionReply[] {
  if (!Array.isArray(raw)) return [];
  const detections: OcrDetectionReply[] = [];
  for (const entry of raw as RawDetection[]) {
    if (typeof entry !== 'object' || entry === null) continue;
    const bbox = normalizeBBox(entry.bbox);
    if (!bbox) continue;
    detections.push({
      pageIndex,
      bbox,
      label: typeof entry.label === 'string' && entry.label.trim() ? entry.label.trim() : 'text',
      text: typeof entry.text === 'string' ? entry.text : '',
    });
  }
  return detections;
}

function medianHeight(items: { box: { height: number } }[]): number {
  if (items.length === 0) return 0;
  const heights = items.map((item) => item.box.height).sort((a, b) => a - b);
  const mid = Math.floor(heights.length / 2);
  return heights.length % 2 === 1 ? heights[mid] : (heights[mid - 1] + heights[mid]) / 2;
}

export function registerOcrRoute(
  app: FastifyInstance,
  rateLimit?: { max: number; timeWindow: number }
): void {
  app.post(
    '/api/ai/ocr',
    { config: rateLimit ? { rateLimit } : undefined },
    async (request, reply) => {
      const pages = parsePagesBody(request.body);
      const results: OcrPageReply[] = [];

      if (config.openCodeGoApiKey) {
        for (const page of pages) {
          let parsed: OcrPageModel;
          try {
            parsed = await chatJson<OcrPageModel>(
              {
                system: OCR_SYSTEM,
                userText: ocrUserPrompt(page.pageIndex),
                images: [{ imageBase64: page.imageBase64, mimeType: page.mimeType }],
                maxTokens: 8192,
              },
              'ocr'
            );
          } catch (error) {
            if (error instanceof UpstreamError) {
              throw new HttpError(
                error.message,
                error.status === 0 ? 502 : error.status,
                'ocr_upstream_failed'
              );
            }
            throw error;
          }
          results.push({
            pageIndex: page.pageIndex,
            markdown: typeof parsed.markdown === 'string' ? parsed.markdown : '',
            detections: normalizeDetections(parsed.detections, page.pageIndex),
          });
        }
        return reply.send({ pageCount: results.length, pages: results });
      }

      for (const page of pages) {
        let decoded;
        try {
          decoded = decodePage(page);
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError('Could not decode the page image.', 400, 'bad_image');
        }

        let pageOcr;
        try {
          pageOcr = await recognizeImage(decoded.bytes, decoded.image.width, decoded.image.height);
        } catch (error) {
          if (error instanceof OcrModelError) {
            throw new HttpError(error.message, 502, 'ocr_upstream_failed');
          }
          throw error;
        }

        const imageWidth = decoded.image.width;
        const imageHeight = decoded.image.height;
        const headingThreshold = medianHeight(pageOcr.items) * 1.45;

        const detections: OcrDetectionReply[] = pageOcr.items.map((item) => {
          const bbox = normalizeBBox({
            x: item.box.x / imageWidth,
            y: item.box.y / imageHeight,
            width: item.box.width / imageWidth,
            height: item.box.height / imageHeight,
          });
          return {
            pageIndex: page.pageIndex,
            bbox: bbox ?? { x: 0, y: 0, width: 0.01, height: 0.01 },
            label: item.box.height >= headingThreshold ? 'heading' : 'text',
            text: item.text,
          };
        });

        const markdown = reconstructMarkdown(pageOcr.items);

        results.push({ pageIndex: page.pageIndex, markdown, detections });
      }

      return reply.send({ pageCount: results.length, pages: results });
    }
  );
}
