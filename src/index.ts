#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { type ParseResponse, parseBase64, parseFile } from './api.js';
import { extractFormulas, extractTables, tableToMarkdown } from './extract.js';

const server = new McpServer({ name: 'glm-ocr-mcp', version: '0.1.0' });

const pageRange = {
  start_page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('First page to read, starting at 1. PDF only.'),
  end_page: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      'Last page to read. PDF only. One call reads at most 30 pages, so split longer files into ranges.'
    ),
};

const returnLayout = z
  .boolean()
  .default(false)
  .describe(
    'Also return every detected block with its type, text and pixel box. Long output, only ask for it when positions matter.'
  );

const filePath = z
  .string()
  .min(1)
  .describe('Absolute path of a local PNG, JPG or PDF file.');

const BILLING = 'Costs 1 credit per page; failed requests are free.';

// the file is only read, but every successful call spends credits
const annotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

function summarize(result: ParseResponse): string {
  const { usage } = result;
  const range =
    result.total_pages > 1
      ? `Pages ${result.start_page}-${result.end_page} of ${result.total_pages}`
      : '1 page';
  return `${range}. Credits used: ${usage.credits}. Credits left: ${usage.credits_remaining}. Request ID: ${result.id}`;
}

/**
 * Tool errors go back to the model as text, so it can tell the user what to
 * fix.
 */
async function respond(run: () => Promise<string[]>): Promise<CallToolResult> {
  try {
    const parts = await run();
    return { content: parts.map((text) => ({ type: 'text', text })) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { content: [{ type: 'text', text: message }], isError: true };
  }
}

function toParts(result: ParseResponse): string[] {
  const parts = [result.markdown || '(No text was found.)', summarize(result)];
  if (result.layout) parts.push(JSON.stringify({ layout: result.layout }));
  return parts;
}

server.registerTool(
  'ocr_file',
  {
    title: 'OCR a local file',
    description: `Read a local image or PDF with GLM-OCR and return Markdown, with tables as HTML and formulas as LaTeX. The file is uploaded to glm-ocr.com. ${BILLING}`,
    inputSchema: {
      file_path: filePath,
      ...pageRange,
      return_layout: returnLayout,
    },
    annotations,
  },
  (args) =>
    respond(async () =>
      toParts(
        await parseFile(args.file_path, {
          startPage: args.start_page,
          endPage: args.end_page,
          returnLayout: args.return_layout,
        })
      )
    )
);

server.registerTool(
  'ocr_base64',
  {
    title: 'OCR base64 data',
    description: `Read an image or PDF that is only available as base64. Prefer ocr_file for files on disk. The data is sent to glm-ocr.com. ${BILLING}`,
    inputSchema: {
      data: z.string().min(1).describe('Base64 content or a data URI.'),
      mime_type: z
        .enum(['image/png', 'image/jpeg', 'application/pdf'])
        .describe('Type of the data.'),
      ...pageRange,
      return_layout: returnLayout,
    },
    annotations,
  },
  (args) =>
    respond(async () =>
      toParts(
        await parseBase64(args.data, args.mime_type, {
          startPage: args.start_page,
          endPage: args.end_page,
          returnLayout: args.return_layout,
        })
      )
    )
);

server.registerTool(
  'ocr_extract_tables_and_formulas',
  {
    title: 'Extract tables and formulas',
    description: `Read a local image or PDF and return only its tables, as Markdown, and its formulas, as LaTeX. Merged cells keep their value in the first cell. The file is uploaded to glm-ocr.com. ${BILLING}`,
    inputSchema: { file_path: filePath, ...pageRange },
    annotations,
  },
  (args) =>
    respond(async () => {
      const result = await parseFile(args.file_path, {
        startPage: args.start_page,
        endPage: args.end_page,
        returnLayout: true,
      });
      const tables = extractTables(result.markdown, result.layout);
      const formulas = extractFormulas(result.markdown, result.layout);
      return [
        [
          `## Tables (${tables.length})`,
          ...tables.map(
            (table, index) =>
              `### Table ${index + 1}\n\n${tableToMarkdown(table)}`
          ),
        ].join('\n\n'),
        [
          `## Formulas (${formulas.length})`,
          ...formulas.map((formula) => `$$\n${formula}\n$$`),
        ].join('\n\n'),
        summarize(result),
      ];
    })
);

await server.connect(new StdioServerTransport());
