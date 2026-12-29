/**
 * opencodeGo.test.ts — Tests for OpenCode Go DeepSeek integration & JSON extraction.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { extractJson } from '../src/jsonExtract.js';
import { buildChatBody, chatCompletion, UpstreamError } from '../src/opencodeGo.js';
import { config } from '../src/config.js';

describe('extractJson', () => {
  it('parses fenced JSON with trailing commas', () => {
    const raw = '```json\n{\n  "items": [{ "label": "Name", "value": "Ada", }],\n}\n```';
    const parsed = extractJson<{ items: { label: string; value: string }[] }>(raw, 'test');
    expect(parsed.items).toEqual([{ label: 'Name', value: 'Ada' }]);
  });

  it('extracts JSON object preceded by model preamble', () => {
    const raw = 'Here is the result:\n{"fields": [{"label": "Email"}]}';
    const parsed = extractJson<{ fields: { label: string }[] }>(raw, 'test');
    expect(parsed.fields).toHaveLength(1);
    expect(parsed.fields[0].label).toBe('Email');
  });
});

describe('opencodeGo client', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds a DeepSeek payload without Kimi thinking-disabled flag', () => {
    const body = buildChatBody(
      {
        system: 'sys',
        userText: 'hello',
        images: [{ imageBase64: 'YWJj', mimeType: 'image/jpeg' }],
      },
      { withJsonMode: true, withReasoningEffort: true }
    );

    expect(body.model).toBe(config.openCodeGoModel);
    expect(body.thinking).toBeUndefined();
    expect(body.response_format).toEqual({ type: 'json_object' });
    if (String(config.openCodeGoModel).startsWith('deepseek')) {
      expect(body.reasoning_effort).toBe('low');
    }
    const messages = body.messages as { role: string; content: unknown }[];
    expect(messages[1].content).toEqual([
      { type: 'text', text: 'hello' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,YWJj' } },
    ]);
  });

  it('sends x-opencode-session and User-Agent headers and retries 400 without optional params', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { message: 'Unsupported response_format' } }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const text = await chatCompletion({
      system: 'sys',
      userText: 'prompt',
      sessionId: 'ses_test_123',
    });

    expect(text).toBe('{"ok":true}');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [, firstInit] = fetchMock.mock.calls[0];
    const headers = firstInit?.headers as Record<string, string>;
    expect(headers['x-opencode-session']).toBe('ses_test_123');
    expect(headers['User-Agent']).toBe('endowfill/1.0');

    const secondBody = JSON.parse(String(fetchMock.mock.calls[1][1]?.body));
    expect(secondBody.response_format).toBeUndefined();
    expect(secondBody.reasoning_effort).toBeUndefined();
  });

  it('does not retry 401 authentication errors', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { code: 'api_key_expired', message: 'This API key has expired.' } }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      )
    );

    await expect(chatCompletion({ system: 'sys', userText: 'prompt' })).rejects.toMatchObject({
      name: 'UpstreamError',
      status: 401,
    } satisfies Partial<UpstreamError>);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
