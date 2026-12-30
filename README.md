# glm-ocr-mcp

MIT-licensed MCP server and batch OCR examples for [glm-ocr.com](https://glm-ocr.com). It lets Claude Desktop, Cursor, Windsurf, and Claude Code read local PNGs, JPGs, and scanned PDFs into Markdown, tables, LaTeX math, and structured JSON.

glm-ocr.com is an independent hosted service built on Z.ai's open-weight 0.9B GLM-OCR model. It is not run by Z.ai.

## Before you start

You need Node.js 20 or newer and an API key from [glm-ocr.com/settings/api-keys](https://glm-ocr.com/settings/api-keys). New accounts get 15 free credits. One page or image costs one credit, and failed requests are free.

You can run the server directly with `npx` using the hosted tarball or install from this repository.

## MCP tools

| Tool | Input | Returns |
| --- | --- | --- |
| `ocr_file` | `file_path`, optional `start_page`, `end_page`, `return_layout` | Markdown, page range, credits used and left, and per-block layout JSON on request |
| `ocr_base64` | `data`, `mime_type`, optional `start_page`, `end_page`, `return_layout` | Same as `ocr_file` |
| `ocr_extract_tables_and_formulas` | `file_path`, optional `start_page`, `end_page` | Tables as Markdown and equations as LaTeX, returned separately |

## Claude Desktop

Open Settings > Developer > Edit Config (`claude_desktop_config.json`) and add:

```json
{
  "mcpServers": {
    "glm-ocr": {
      "command": "npx",
      "args": ["-y", "https://glm-ocr.com/downloads/glm-ocr-mcp-0.1.0.tgz"],
      "env": { "GLM_OCR_API_KEY": "YOUR_API_KEY" }
    }
  }
}
```

Restart Claude Desktop after saving.

## Cursor and Windsurf

Put the same JSON block in `~/.cursor/mcp.json` (Cursor) or `~/.codeium/windsurf/mcp_config.json` (Windsurf), then refresh MCP servers. Do not commit project config files that contain your API key.

## Claude Code

```bash
claude mcp add glm-ocr --env GLM_OCR_API_KEY=YOUR_API_KEY -- npx -y https://glm-ocr.com/downloads/glm-ocr-mcp-0.1.0.tgz
```

## Batch convert scanned PDFs in Python

See [examples/batch_pdf_to_markdown.py](examples/batch_pdf_to_markdown.py) for a zero-dependency Python 3 script that converts a folder of scanned PDFs into `.md` and `.json` files with layout bounding boxes (`bbox_2d`) and 429 retry handling.

If you prefer a browser UI, see:
- [Image to Excel (.xlsx)](https://glm-ocr.com/image-to-excel): paste screenshots with `Ctrl+V` and export merged headers plus US/European numbers
- [Batch OCR](https://glm-ocr.com/batch-ocr): process up to 20 files into one `.md`, `.json`, or `.xlsx`
- [OCR Pricing Calculator](https://glm-ocr.com/ocr-pricing-calculator): compare monthly page costs against Mistral OCR, Textract, and Mathpix

## Real benchmark results and honest limits

We tested GLM-OCR 0.9B against PaddleOCR 3.8 and Tesseract 5.5 on 14 documents plus 2 tilted phone photos (full breakdown and source images at [glm-ocr.com/best-ocr-model](https://glm-ocr.com/best-ocr-model)):

| Sample | GLM-OCR | PaddleOCR 3.8 | Tesseract 5.5 |
| --- | ---: | ---: | ---: |
| Tilted receipt photo | 0.0% CER | 19.4% CER | 20.2% CER |
| 6x6 revenue table | 0.0% CER | 0.0% (no grid without V3) | 46.2% CER |
| Cursive handwriting (Gettysburg) | 0.6% CER | 10.5% CER | 84.5% CER |
| Vertical Japanese | 0.0% CER | 90.2% CER | 0.0% CER |
| Korean notice | 8.7% CER | 0.0% CER | 60.3% CER |
| Arabic notice | 63.4% CER | 2.2% CER | 9.1% CER |

Honest caveats before you wire this into production:
- GLM-OCR often drops corner letterhead addresses, top headers, and page-number footers. Check page edges on legal or financial filings.
- Do not use GLM-OCR for Korean or Arabic. PaddleOCR is much more reliable on both scripts.
- Each API call accepts PNG, JPG, or PDF (up to 10MB for images, 20MB / 30 pages per call for PDFs, 30 requests/minute). Remote URLs are not supported; pass a local file path.

## Development

```bash
npm install
npm run build
npm test
```

## License

MIT: see [LICENSE](LICENSE).
