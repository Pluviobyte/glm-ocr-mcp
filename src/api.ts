/**
 * Client for the glm-ocr.com OCR API.
 * https://glm-ocr.com/docs/api-reference
 */
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, extname, resolve } from 'node:path';

const MB = 1024 * 1024;
const MAX_IMAGE_BYTES = 10 * MB;
const MAX_PDF_BYTES = 20 * MB;
// the server gives up after 90 seconds, so wait a little longer
const TIMEOUT_MS = 100_000;

const MIME_BY_EXTENSION: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
};

export interface LayoutBlock {
  index: number;
  label: string;
  native_label?: string;
  bbox_2d?: number[];
  content?: string;
  width?: number;
  height?: number;
}

export interface ParseResponse {
  id: string;
  model: string;
  markdown: string;
  pages: number;
  total_pages: number;
  start_page: number;
  end_page: number;
  layout?: LayoutBlock[][];
  usage: { pages: number; credits: number; credits_remaining: number };
}

export interface ParseOptions {
  startPage?: number | undefined;
  endPage?: number | undefined;
  returnLayout?: boolean | undefined;
}

function getBaseUrl(): string {
  return (process.env.GLM_OCR_BASE_URL || 'https://glm-ocr.com').replace(
    /\/+$/,
    ''
  );
}

function getApiKey(): string {
  const apiKey = process.env.GLM_OCR_API_KEY?.trim();
  if (!apiKey) {
    throw new Error(
      'GLM_OCR_API_KEY is not set. Create a key at https://glm-ocr.com/settings/api-keys (a new account includes 15 free credits) and add it to the "env" section of this MCP server in your client.'
    );
  }
  return apiKey;
}

function describeError(status: number, code?: string, message?: string) {
  const detail = message ?? 'The API returned no details.';
  switch (status) {
    case 401:
      return `The API key was rejected (401). ${detail} Check GLM_OCR_API_KEY, or create a new key at https://glm-ocr.com/settings/api-keys.`;
    case 402:
      return `Not enough credits (402). ${detail} One page costs one credit. Ask for fewer pages, or add credits at https://glm-ocr.com/pricing.`;
    case 422:
      return `The file could not be read (422). ${detail}`;
    case 429:
      return `Too many requests (429). ${detail}`;
    default:
      return `OCR request failed (${status}${code ? `, ${code}` : ''}). ${detail}`;
  }
}

async function parse(init: {
  body: string | FormData;
  headers?: Record<string, string>;
}): Promise<ParseResponse> {
  const apiKey = getApiKey();
  const url = `${getBaseUrl()}/api/v1/parse`;

  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: { ...init.headers, Authorization: `Bearer ${apiKey}` },
      body: init.body,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      throw new Error(
        'Recognition took longer than 100 seconds. Ask for fewer pages per call with start_page and end_page.'
      );
    }
    throw new Error(
      `Could not reach ${url}. Check the network connection${process.env.GLM_OCR_BASE_URL ? ' and GLM_OCR_BASE_URL' : ''}.`
    );
  }

  const data = (await response.json().catch(() => null)) as
    | (ParseResponse & { error?: { code?: string; message?: string } })
    | null;
  if (!response.ok || !data || typeof data.markdown !== 'string') {
    throw new Error(
      describeError(response.status, data?.error?.code, data?.error?.message)
    );
  }
  return data;
}

/**
 * Read a local file and upload it. The path, type and size are checked first,
 * so a wrong file fails before anything leaves the machine.
 */
export async function parseFile(
  filePath: string,
  options: ParseOptions
): Promise<ParseResponse> {
  const path = resolve(filePath.replace(/^~(?=[\\/])/, homedir()));
  const mime = MIME_BY_EXTENSION[extname(path).toLowerCase()];
  if (!mime) {
    throw new Error(
      `Unsupported file type: ${basename(path)}. Use a PNG, JPG or PDF file.`
    );
  }

  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) {
    throw new Error(`File not found: ${path}. Use an absolute path.`);
  }
  const maxBytes = mime === 'application/pdf' ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
  if (info.size > maxBytes) {
    throw new Error(
      `${basename(path)} is ${(info.size / MB).toFixed(1)}MB. The limit is ${maxBytes / MB}MB.`
    );
  }

  const form = new FormData();
  form.append(
    'file',
    new Blob([await readFile(path)], { type: mime }),
    basename(path)
  );
  if (options.startPage) form.append('start_page', String(options.startPage));
  if (options.endPage) form.append('end_page', String(options.endPage));
  if (options.returnLayout) form.append('return_layout', 'true');
  return parse({ body: form });
}

export async function parseBase64(
  data: string,
  mimeType: string,
  options: ParseOptions
): Promise<ParseResponse> {
  const file = data.startsWith('data:')
    ? data
    : `data:${mimeType};base64,${data}`;
  return parse({
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      file,
      start_page: options.startPage,
      end_page: options.endPage,
      return_layout: options.returnLayout ?? false,
    }),
  });
}
