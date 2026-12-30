"""Batch convert a folder of scanned PDFs into Markdown and structured JSON
using the glm-ocr.com REST API.

Usage:
    export GLM_OCR_API_KEY="glmocr_your_key_here"
    python3 batch_pdf_to_markdown.py ./scans ./markdown_out
"""

import json
import os
import pathlib
import sys
import time
import urllib.error
import urllib.request
import uuid


API_URL = os.environ.get("GLM_OCR_BASE_URL", "https://glm-ocr.com").rstrip("/") + "/api/v1/parse"


def build_multipart(field_name: str, filename: str, content: bytes, mime: str, extra: dict[str, str]):
    boundary = f"----glmocr-{uuid.uuid4().hex}"
    parts: list[bytes] = []
    for k, v in extra.items():
        parts.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode("utf-8")
        )
    parts.append(
        (
            f"--{boundary}\r\n"
            f"Content-Disposition: form-data; name=\"{field_name}\"; filename=\"{filename}\"\r\n"
            f"Content-Type: {mime}\r\n\r\n"
        ).encode("utf-8")
        + content
        + b"\r\n"
    )
    parts.append(f"--{boundary}--\r\n".encode("utf-8"))
    return b"".join(parts), f"multipart/form-data; boundary={boundary}"


def parse_pdf(pdf_path: pathlib.Path, api_key: str) -> dict:
    body, content_type = build_multipart(
        "file", pdf_path.name, pdf_path.read_bytes(), "application/pdf", {"return_layout": "true"}
    )
    for attempt in range(4):
        req = urllib.request.Request(
            API_URL,
            data=body,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Content-Type": content_type,
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=90) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as err:
            if err.code == 429 and attempt < 3:
                time.sleep(10)
                continue
            raise
    raise RuntimeError(f"Rate limited after retries: {pdf_path.name}")


def main() -> None:
    api_key = os.environ.get("GLM_OCR_API_KEY", "").strip()
    if not api_key:
        sys.exit("Set GLM_OCR_API_KEY first (get 15 free credits at https://glm-ocr.com/settings/api-keys).")
    if len(sys.argv) < 3:
        sys.exit("Usage: python3 batch_pdf_to_markdown.py <input_dir> <output_dir>")

    src_dir = pathlib.Path(sys.argv[1])
    out_dir = pathlib.Path(sys.argv[2])
    out_dir.mkdir(parents=True, exist_ok=True)

    for pdf in sorted(src_dir.glob("*.pdf")):
        payload = parse_pdf(pdf, api_key)
        (out_dir / f"{pdf.stem}.md").write_text(payload["markdown"], encoding="utf-8")
        (out_dir / f"{pdf.stem}.json").write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        print(f"Done: {pdf.name} ({payload['pages']} pages)")


if __name__ == "__main__":
    main()
