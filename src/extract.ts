// Copied from src/ocr/extract.ts by scripts/sync-extract.mjs, do not edit.
/**
 * Pull formulas and tables out of a recognition result.
 *
 * Pure string functions without Node or DOM APIs, so they run in the
 * browser, on the server and in plain Node.
 *
 * The upstream returns formulas as LaTeX wrapped in `$$ ... $$` and tables
 * as HTML (`<table>` with optional `rowspan` / `colspan`).
 */

export interface LayoutBlockLike {
  label: string;
  native_label?: string;
  content?: string;
  // pixel box [x1, y1, x2, y2] on the page
  bbox_2d?: number[];
  // size of the page the box refers to
  width?: number;
  height?: number;
}

/* -------------------------------------------------------------------------- */
/* Formulas                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Remove the math delimiters around one formula.
 */
export function stripMathDelimiters(value: string): string {
  let text = value.trim();
  const pairs: [string, string][] = [
    ['$$', '$$'],
    ['\\[', '\\]'],
    ['\\(', '\\)'],
    ['$', '$'],
  ];
  for (const [open, close] of pairs) {
    if (
      text.length >= open.length + close.length &&
      text.startsWith(open) &&
      text.endsWith(close)
    ) {
      text = text.slice(open.length, text.length - close.length).trim();
      break;
    }
  }
  return text;
}

/**
 * Split `a \\ b \\ c` on the row separators that are not inside braces or
 * a nested environment.
 */
function splitTopLevelRows(body: string): string[] {
  const rows: string[] = [];
  let current = '';
  let braces = 0;
  let environments = 0;

  for (let i = 0; i < body.length; i++) {
    const char = body[i];
    if (char === '\\') {
      const rest = body.slice(i);
      if (rest.startsWith('\\\\') && braces === 0 && environments === 0) {
        rows.push(current);
        current = '';
        i += 1;
        continue;
      }
      if (rest.startsWith('\\begin')) environments += 1;
      if (rest.startsWith('\\end'))
        environments = Math.max(0, environments - 1);
      // keep the backslash and the escaped character together
      current += char + (body[i + 1] ?? '');
      i += 1;
      continue;
    }
    if (char === '{') braces += 1;
    if (char === '}') braces = Math.max(0, braces - 1);
    current += char;
  }
  rows.push(current);
  return rows.map((row) => row.trim()).filter((row) => row.length > 0);
}

/**
 * Several stacked formulas come back as one single-column `array`.
 * Return them one by one; anything else is returned unchanged.
 */
export function splitStackedFormulas(latex: string): string[] {
  const match = latex
    .trim()
    .match(/^\\begin\s*\{array\}\s*\{\s*[lcr]\s*\}([\s\S]*)\\end\s*\{array\}$/);
  if (!match) return [latex.trim()];
  const rows = splitTopLevelRows(match[1]);
  return rows.length > 0 ? rows : [latex.trim()];
}

function looksLikeMath(text: string): boolean {
  return /[\\^_={}]/.test(text);
}

/**
 * All formulas of a result, as LaTeX without delimiters, in reading order.
 */
export function extractFormulas(
  markdown: string,
  layout?: LayoutBlockLike[][]
): string[] {
  let raw: string[] = [];

  for (const page of layout ?? []) {
    for (const block of page) {
      if (block.label === 'formula' && block.content) {
        raw.push(stripMathDelimiters(block.content));
      }
    }
  }

  if (raw.length === 0) {
    // no layout information, or the formula sits inside a text block
    const pattern =
      /\$\$([\s\S]+?)\$\$|\\\[([\s\S]+?)\\\]|\\\(([\s\S]+?)\\\)|\$([^$\n]+?)\$/g;
    for (const match of markdown.matchAll(pattern)) {
      const display = match[1] ?? match[2];
      const inline = match[3] ?? match[4];
      if (display !== undefined) {
        raw.push(display.trim());
      } else if (inline !== undefined && looksLikeMath(inline)) {
        raw.push(inline.trim());
      }
    }
  }

  raw = raw.flatMap(splitStackedFormulas);
  return raw.filter((formula) => formula.length > 0);
}

export type FormulaFormat = 'plain' | 'display' | 'equation';

/**
 * Wrap a formula the way it is going to be pasted.
 */
export function formatFormula(latex: string, format: FormulaFormat): string {
  if (format === 'display') return `$$\n${latex}\n$$`;
  if (format === 'equation') {
    return `\\begin{equation}\n${latex}\n\\end{equation}`;
  }
  return latex;
}

/* -------------------------------------------------------------------------- */
/* Tables                                                                      */
/* -------------------------------------------------------------------------- */

export interface TableCell {
  text: string;
  header: boolean;
  rowSpan: number;
  colSpan: number;
}

export interface ParsedTable {
  // the cells as written in the source, used for the preview and the HTML
  rows: TableCell[][];
  // the same table as a rectangle, merged cells left empty after their value
  grid: string[][];
  // number of leading rows that are headers (0 when the source marks none)
  headerRows: number;
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const hex = name[1] === 'x' || name[1] === 'X';
      const code = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return ENTITIES[name.toLowerCase()] ?? whole;
  });
}

function cellText(html: string): string {
  const text = html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li)>/gi, '\n')
    .replace(/<[^>]*>/g, '');
  return decodeEntities(text)
    .split('\n')
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function spanOf(attributes: string, name: 'rowspan' | 'colspan'): number {
  const match = attributes.match(
    new RegExp(`${name}\\s*=\\s*["']?\\s*(\\d+)`, 'i')
  );
  const value = match ? Number.parseInt(match[1], 10) : 1;
  return Math.min(Math.max(Number.isFinite(value) ? value : 1, 1), 100);
}

/**
 * Lay the cells out as a rectangle. The value of a merged cell goes into
 * its first position; in header rows it is repeated across the columns it
 * spans, so every column keeps a full name.
 */
function toGrid(rows: TableCell[][], headerRows: number): string[][] {
  const grid: (string | undefined)[][] = [];
  rows.forEach((row, rowIndex) => {
    grid[rowIndex] ??= [];
    let column = 0;
    for (const cell of row) {
      while (grid[rowIndex][column] !== undefined) column += 1;
      for (let dr = 0; dr < cell.rowSpan; dr++) {
        const target = rowIndex + dr;
        if (target >= rows.length) break;
        grid[target] ??= [];
        for (let dc = 0; dc < cell.colSpan; dc++) {
          const first = dr === 0 && dc === 0;
          const repeat = dr === 0 && rowIndex < headerRows;
          grid[target][column + dc] = first || repeat ? cell.text : '';
        }
      }
      column += cell.colSpan;
    }
  });

  const width = Math.max(0, ...grid.map((row) => row.length));
  return grid.map((row) =>
    Array.from({ length: width }, (_, index) => row[index] ?? '')
  );
}

function parseHtmlTable(html: string): ParsedTable | null {
  const head = html.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i);
  const headStart = head?.index ?? -1;
  const headEnd = head ? headStart + head[0].length : -1;

  const rows: TableCell[][] = [];
  let headerRows = 0;
  let stillHeader = true;

  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells: TableCell[] = [];
    for (const cell of row[1].matchAll(
      /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1\s*>/gi
    )) {
      cells.push({
        text: cellText(cell[3]),
        header: cell[1].toLowerCase() === 'th',
        rowSpan: spanOf(cell[2], 'rowspan'),
        colSpan: spanOf(cell[2], 'colspan'),
      });
    }
    if (cells.length === 0) continue;

    const position = row.index ?? 0;
    const inHead = position >= headStart && position < headEnd;
    const allHeader = cells.every((cell) => cell.header);
    if (stillHeader && (inHead || allHeader)) {
      headerRows += 1;
    } else {
      stillHeader = false;
    }
    rows.push(cells);
  }

  if (rows.length === 0) return null;
  return { rows, grid: toGrid(rows, headerRows), headerRows };
}

function splitPipeRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split(/(?<!\\)\|/).map((cell) =>
    cell
      .trim()
      .replace(/\\\|/g, '|')
      .replace(/<br\s*\/?>/gi, '\n')
  );
}

/**
 * Markdown pipe tables, in case a result uses them instead of HTML.
 */
function parsePipeTables(markdown: string): ParsedTable[] {
  const tables: ParsedTable[] = [];
  const lines = markdown.split('\n');
  const isRow = (line: string) => /^\s*\|.*\|\s*$/.test(line);
  const isSeparator = (line: string) =>
    /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line);

  for (let i = 0; i < lines.length - 1; i++) {
    if (!isRow(lines[i]) || !isSeparator(lines[i + 1])) continue;
    const texts: string[][] = [splitPipeRow(lines[i])];
    let next = i + 2;
    while (next < lines.length && isRow(lines[next])) {
      texts.push(splitPipeRow(lines[next]));
      next += 1;
    }
    const rows = texts.map((row, rowIndex) =>
      row.map((text) => ({
        text,
        header: rowIndex === 0,
        rowSpan: 1,
        colSpan: 1,
      }))
    );
    tables.push({ rows, grid: toGrid(rows, 1), headerRows: 1 });
    i = next - 1;
  }
  return tables;
}

/**
 * All tables of a result, in reading order.
 */
export function extractTables(
  markdown: string,
  layout?: LayoutBlockLike[][]
): ParsedTable[] {
  const sources: string[] = [];
  for (const page of layout ?? []) {
    for (const block of page) {
      if (block.label === 'table' && block.content) sources.push(block.content);
    }
  }
  if (sources.length === 0) sources.push(markdown);

  const tables: ParsedTable[] = [];
  for (const source of sources) {
    const found = source.match(/<table\b[\s\S]*?<\/table>/gi) ?? [];
    for (const html of found) {
      const table = parseHtmlTable(html);
      if (table) tables.push(table);
    }
    if (found.length === 0) tables.push(...parsePipeTables(source));
  }
  return tables;
}

/**
 * Header and body rows of a table. Markdown needs exactly one header row:
 * several header rows are joined per column, and a table without marked
 * headers uses its first row.
 */
function splitHeader(table: ParsedTable): {
  header: string[];
  body: string[][];
} {
  const { grid } = table;
  if (grid.length === 0) return { header: [], body: [] };
  const count = Math.min(Math.max(table.headerRows, 1), grid.length);
  const header = grid[0].map((_, column) => {
    const parts: string[] = [];
    for (let row = 0; row < count; row++) {
      const value = grid[row][column].replace(/\n/g, ' ').trim();
      if (value && parts[parts.length - 1] !== value) parts.push(value);
    }
    return parts.join(' ');
  });
  return { header, body: grid.slice(count) };
}

export function tableToMarkdown(table: ParsedTable): string {
  const { header, body } = splitHeader(table);
  if (header.length === 0) return '';
  const escape = (value: string) =>
    value.replace(/\|/g, '\\|').replace(/\n/g, '<br>');
  const line = (cells: string[]) => `| ${cells.map(escape).join(' | ')} |`;
  return [
    line(header),
    line(header.map(() => '---')),
    ...body.map((row) => line(row)),
  ].join('\n');
}

function delimited(table: ParsedTable, separator: ',' | '\t'): string {
  return table.grid
    .map((row) =>
      row
        .map((value) => {
          if (separator === '\t') return value.replace(/[\t\n]+/g, ' ');
          return /[",\n\r]/.test(value)
            ? `"${value.replace(/"/g, '""')}"`
            : value;
        })
        .join(separator)
    )
    .join(separator === ',' ? '\r\n' : '\n');
}

export function tableToCsv(table: ParsedTable): string {
  return delimited(table, ',');
}

/**
 * Tab separated values, which paste straight into Excel and Google Sheets.
 */
export function tableToTsv(table: ParsedTable): string {
  return delimited(table, '\t');
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '<br>');
}

/**
 * Clean HTML without the classes and attributes of the source.
 */
export function tableToHtml(table: ParsedTable): string {
  const renderRow = (row: TableCell[], header: boolean) => {
    const cells = row
      .map((cell) => {
        const tag = header || cell.header ? 'th' : 'td';
        const spans =
          (cell.rowSpan > 1 ? ` rowspan="${cell.rowSpan}"` : '') +
          (cell.colSpan > 1 ? ` colspan="${cell.colSpan}"` : '');
        return `<${tag}${spans}>${escapeHtml(cell.text)}</${tag}>`;
      })
      .join('');
    return `    <tr>${cells}</tr>`;
  };

  const head = table.rows.slice(0, table.headerRows);
  const body = table.rows.slice(table.headerRows);
  const parts = ['<table>'];
  if (head.length > 0) {
    parts.push(
      '  <thead>',
      ...head.map((row) => renderRow(row, true)),
      '  </thead>'
    );
  }
  if (body.length > 0) {
    parts.push(
      '  <tbody>',
      ...body.map((row) => renderRow(row, false)),
      '  </tbody>'
    );
  }
  parts.push('</table>');
  return parts.join('\n');
}

export type TableFormat = 'markdown' | 'csv' | 'tsv' | 'html';

export function formatTable(table: ParsedTable, format: TableFormat): string {
  if (format === 'csv') return tableToCsv(table);
  if (format === 'tsv') return tableToTsv(table);
  if (format === 'html') return tableToHtml(table);
  return tableToMarkdown(table);
}

/* -------------------------------------------------------------------------- */
/* JSON                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * The detected blocks of every page, with their type, position and text,
 * plus the full Markdown. This is the JSON file the tools offer.
 */
export function layoutToJson({
  fileName,
  markdown,
  layout,
}: {
  fileName: string;
  markdown: string;
  layout?: LayoutBlockLike[][];
}): string {
  const pages = (layout ?? []).map((blocks, i) => ({
    page: i + 1,
    width: blocks[0]?.width ?? null,
    height: blocks[0]?.height ?? null,
    blocks: blocks.map((block) => ({
      type: block.label,
      subtype: block.native_label ?? null,
      bbox: block.bbox_2d ?? null,
      content: block.content ?? '',
    })),
  }));

  return (
    JSON.stringify(
      { file: fileName, model: 'glm-ocr', pages, markdown },
      null,
      2
    )
      // one line per box instead of one line per number
      .replace(
        /"bbox": \[\s*([-\d.,\s]+?)\s*\]/g,
        (_, numbers: string) => `"bbox": [${numbers.split(/,\s*/).join(', ')}]`
      )
  );
}

/* -------------------------------------------------------------------------- */
/* Code blocks                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Code blocks come back with an empty line after every line of code. Remove
 * the empty lines inside fenced blocks so the code can be pasted as is. The
 * upstream drops real empty lines from code anyway: it starts a new block.
 */
export function tidyCodeBlocks(markdown: string): string {
  return markdown.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$/gm, (block) =>
    block.replace(/\n(?:[ \t]*\n)+/g, '\n')
  );
}

/* -------------------------------------------------------------------------- */
/* Markdown                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The recognition result without its HTML, for GitHub, Obsidian and text
 * splitters: centering wrappers and picture placeholders are removed, plain
 * tables become pipe tables and `$ x $` becomes `$x$`, which more renderers
 * accept. A table with merged cells stays HTML, pipe tables cannot hold it.
 */
export function tidyMarkdown(markdown: string): string {
  return (
    markdown
      .replace(/\r\n?/g, '\n')
      // leave fenced code alone
      .split(/(^```[^\n]*\n[\s\S]*?^```[ \t]*$)/m)
      .map((part, index) => (index % 2 === 1 ? part : tidyMarkdownPart(part)))
      .join('')
      .replace(/^\n+|\s+$/g, '')
  );
}

function tidyMarkdownPart(markdown: string): string {
  return markdown
    .replace(/<table\b[\s\S]*?<\/table>/gi, (html) => {
      const table = parseHtmlTable(html);
      if (!table) return html;
      const merged = table.rows.some((row) =>
        row.some((cell) => cell.rowSpan > 1 || cell.colSpan > 1)
      );
      return merged ? tableToHtml(table) : tableToMarkdown(table);
    })
    .replace(/<div\b[^>]*>\s*([\s\S]*?)\s*<\/div>/gi, '$1')
    .replace(/!\[\]\(page=[^)]*\)/g, '')
    .replace(
      /(?<![\\$])\$[ \t]+([^$\n]+?)[ \t]+\$(?!\$)/g,
      (whole, inner: string) =>
        looksLikeMath(inner) || /^[a-z]$/i.test(inner) ? `$${inner}$` : whole
    )
    .replace(/\n{3,}/g, '\n\n');
}

/* -------------------------------------------------------------------------- */
/* Plain text                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A recognition result as plain text: one line per block, without Markdown
 * or HTML markup. Table rows become one line each, cells separated by tabs.
 */
export function toPlainText(markdown: string): string {
  let text = markdown.replace(/\r\n?/g, '\n');

  // tables: one line per row
  text = text.replace(/<table\b[\s\S]*?<\/table>/gi, (html) => {
    const table = parseHtmlTable(html);
    if (!table) return '';
    const lines = table.grid
      .map((row) =>
        row
          .map((cell) => cell.replace(/\s*\n\s*/g, ' ').trim())
          .join('\t')
          .replace(/\t+$/, '')
      )
      .filter((line) => line.trim().length > 0);
    return `\n${lines.join('\n')}\n`;
  });

  // placeholders for pictures, then the remaining HTML
  text = text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?[a-z][a-z0-9]*\b[^>]*>/gi, '');

  const lines = decodeEntities(text)
    .split('\n')
    .map((line) =>
      line
        // headings and display math delimiters
        .replace(/^\s{0,3}#{1,6}\s+/, '')
        .replace(/^\s*\$\$\s*$/, '')
        // code fences, with or without a language name
        .replace(/^\s{0,3}```[\w+#.-]*\s*$/, '')
        // bold markers around a word or phrase
        .replace(/(?<![*\w])\*\*(?=[^\s*])(.+?)(?<=[^\s*])\*\*(?![*\w])/g, '$1')
        .replace(/[ \t]+$/, '')
    )
    .filter((line) => line.trim().length > 0);

  return lines.join('\n');
}
