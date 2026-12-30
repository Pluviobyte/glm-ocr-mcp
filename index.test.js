import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const RESULT = {
  id: 'req_1',
  model: 'glm-ocr',
  markdown:
    'Intro\n\n<table><tr><td>Item</td><td>Total</td></tr><tr><td>Milk</td><td>4.29</td></tr></table>\n\n$$\nx = 1\n$$',
  pages: 2,
  total_pages: 9,
  start_page: 2,
  end_page: 3,
  usage: { pages: 2, credits: 2, credits_remaining: 13 },
};

let api;
let baseUrl;
let file;
let requests;
let failure;

before(async () => {
  file = join(await mkdtemp(join(tmpdir(), 'glm-ocr-mcp-')), 'scan.pdf');
  await writeFile(file, '%PDF-1.4 test');
  api = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    requests.push({ url: req.url, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (failure) {
      res.statusCode = failure;
      res.end(JSON.stringify({ error: { code: 'x', message: 'Details.' } }));
      return;
    }
    const layout = body.includes('return_layout') && !body.includes(':false');
    res.end(JSON.stringify(layout ? { ...RESULT, layout: [[]] } : RESULT));
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${api.address().port}`;
});

after(() => api.close());

async function call(name, args, env = { GLM_OCR_API_KEY: 'glmocr_test' }) {
  requests = [];
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ['dist/index.js'],
      env: { ...env, GLM_OCR_BASE_URL: baseUrl },
    })
  );
  try {
    if (!name) return await client.listTools();
    const result = await client.callTool({ name, arguments: args });
    return { ...result, texts: result.content.map((part) => part.text) };
  } finally {
    await client.close();
  }
}

test('lists the three tools', async () => {
  const { tools } = await call();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ['ocr_file', 'ocr_base64', 'ocr_extract_tables_and_formulas']
  );
});

test('ocr_file uploads the file with the page range', async () => {
  const { texts, isError } = await call('ocr_file', {
    file_path: file,
    start_page: 2,
    end_page: 3,
  });
  assert.ok(!isError);
  assert.equal(texts[0], RESULT.markdown);
  assert.match(texts[1], /Pages 2-3 of 9.*used: 2.*left: 13/);
  assert.equal(texts.length, 2);
  const [request] = requests;
  assert.equal(request.url, '/api/v1/parse');
  assert.equal(request.headers.authorization, 'Bearer glmocr_test');
  assert.match(request.headers['content-type'], /^multipart\/form-data/);
  assert.match(request.body, /name="start_page"\r\n\r\n2/);
  assert.match(request.body, /filename="scan.pdf"/);
});

test('ocr_base64 posts JSON and returns the layout on request', async () => {
  const { texts } = await call('ocr_base64', {
    data: 'aGk=',
    mime_type: 'image/png',
    return_layout: true,
  });
  assert.equal(JSON.parse(requests[0].body).file, 'data:image/png;base64,aGk=');
  assert.deepEqual(JSON.parse(texts[2]), { layout: [[]] });
});

test('separates tables and formulas', async () => {
  const { texts } = await call('ocr_extract_tables_and_formulas', {
    file_path: file,
  });
  assert.match(
    texts[0],
    /\| Item \| Total \|\n\| --- \| --- \|\n\| Milk \| 4\.29 \|/
  );
  assert.match(texts[1], /## Formulas \(1\)\n\n\$\$\nx = 1\n\$\$/);
});

test('explains a missing key without calling the API', async () => {
  const { texts, isError } = await call('ocr_file', { file_path: file }, {});
  assert.ok(isError);
  assert.match(texts[0], /GLM_OCR_API_KEY is not set/);
  assert.equal(requests.length, 0);
});

test('explains 401, 402 and 422', async () => {
  for (const [status, text] of [
    [401, /key was rejected/],
    [402, /Not enough credits/],
    [422, /could not be read/],
  ]) {
    failure = status;
    const { texts, isError } = await call('ocr_file', { file_path: file });
    assert.ok(isError);
    assert.match(texts[0], text);
  }
  failure = undefined;
});

test('rejects other file types before reading them', async () => {
  const { texts, isError } = await call('ocr_file', {
    file_path: '/etc/hosts',
  });
  assert.ok(isError);
  assert.match(texts[0], /Unsupported file type/);
  assert.equal(requests.length, 0);
});
