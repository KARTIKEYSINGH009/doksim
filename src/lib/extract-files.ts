/* Client-side extraction for the one composer: screenshots through
   OCR, PDFs through text extraction. Both engines load as lazy chunks
   only when a file is actually dropped, so the office itself stays
   light. Files never leave the device for extraction; only the text
   the visitor reviews crosses the desk. Honest errors, never faked. */

export type Extracted = { text: string; pages: string[]; kind: "image" | "pdf" | "text" | "docx"; name: string };

const TEXT_EXT = /\.(txt|md|markdown|csv|tsv|json|log)$/i;
export const isDocFile = (f: File) =>
  f.type === "application/pdf" || /\.pdf$/i.test(f.name) ||
  /\.docx$/i.test(f.name) || TEXT_EXT.test(f.name) || f.type.startsWith("text/");
export const isSupportedFile = (f: File) => f.type.startsWith("image/") || isDocFile(f);

/* DOCX is a zip. Read word/document.xml straight from the local
   file headers and inflate it on device; no library, no upload. */
async function docxText(file: File, onProgress: (msg: string) => void): Promise<string> {
  onProgress(`Opening ${file.name}...`);
  const buf = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let off = 0;
  while (off + 30 <= buf.length && view.getUint32(off, true) === 0x04034b50) {
    const method = view.getUint16(off + 8, true);
    const compSize = view.getUint32(off + 18, true);
    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const name = new TextDecoder().decode(buf.subarray(off + 30, off + 30 + nameLen));
    const dataStart = off + 30 + nameLen + extraLen;
    if (name === "word/document.xml") {
      const comp = buf.subarray(dataStart, dataStart + compSize);
      let xml: string;
      if (method === 0) xml = new TextDecoder().decode(comp);
      else {
        const stream = new Blob([comp as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        xml = await new Response(stream).text();
      }
      return xml
        .replace(/<w:tab[^>]*\/>/g, "\t")
        .replace(/<\/w:p>/g, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"').replace(/&apos;/g, "'")
        .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
    }
    if (!compSize) break;
    off = dataStart + compSize;
  }
  throw new Error("no document.xml");
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function ocrImage(file: File, onProgress: (msg: string) => void): Promise<string> {
  onProgress(`Reading the words in ${file.name}...`);
  const mod: any = await import("tesseract.js");
  const Tesseract = mod.default || mod;
  /* Worker, core and language data load from the tesseract CDN on
     first use; the screenshot itself never leaves the device. */
  const { data } = await Tesseract.recognize(file, "eng");
  return (data?.text || "").trim();
}

async function pdfText(file: File, onProgress: (msg: string) => void): Promise<{ text: string; pages: string[] }> {
  onProgress(`Opening ${file.name}...`);
  const pdfjs: any = await import("pdfjs-dist/legacy/build/pdf.mjs" as string);
  pdfjs.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
  const buf = await file.arrayBuffer();
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    onProgress(`Reading page ${i} of ${doc.numPages}...`);
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    let line = "";
    const lines: string[] = [];
    for (const item of content.items) {
      line += item.str;
      if (item.hasEOL) { lines.push(line.trim()); line = ""; }
      else line += " ";
    }
    if (line.trim()) lines.push(line.trim());
    pages.push(lines.filter(Boolean).join("\n"));
  }
  return { text: pages.join("\n"), pages };
}

export async function extractFiles(
  files: File[],
  onProgress: (msg: string) => void
): Promise<{ results: Extracted[]; errors: string[] }> {
  const images = files.filter((f) => f.type.startsWith("image/")).slice(0, 3);
  const docs = files.filter(isDocFile).slice(0, 1);
  const unsupported = files.filter((f) => !isSupportedFile(f));
  const results: Extracted[] = [];
  const errors: string[] = [];
  for (const f of unsupported) {
    const ext = (f.name.match(/\.[a-z0-9]+$/i) || [""])[0];
    errors.push(`Sam cannot read ${ext || "that file type"} yet (${f.name}). Screenshots, PDF, Word .docx, or plain text work. Paste the words and he reads them properly.`);
  }
  if (files.length > images.length + docs.length + unsupported.length) {
    errors.push("Sam takes up to 3 screenshots or 1 document at a time. The rest stayed on your side of the desk.");
  }
  for (const img of images) {
    try {
      const text = await ocrImage(img, onProgress);
      if (text.replace(/\s/g, "").length < 12) {
        errors.push(`Sam could not read clear words in ${img.name}. A sharper screenshot, or pasting the text, will work better.`);
      } else {
        results.push({ text, pages: [text], kind: "image", name: img.name });
      }
    } catch {
      errors.push(`Reading ${img.name} failed on this device. Paste the text instead and Sam reads it properly.`);
    }
  }
  for (const doc of docs) {
    try {
      if (/\.pdf$/i.test(doc.name) || doc.type === "application/pdf") {
        const { text, pages } = await pdfText(doc, onProgress);
        if (text.replace(/\s/g, "").length < 12) {
          errors.push(`${doc.name} has no readable text layer. It may be scanned images; drop screenshots of its pages instead.`);
        } else results.push({ text, pages, kind: "pdf", name: doc.name });
      } else if (/\.docx$/i.test(doc.name)) {
        const text = await docxText(doc, onProgress);
        if (text.replace(/\s/g, "").length < 12) errors.push(`${doc.name} looks empty to Sam. Paste the words instead.`);
        else results.push({ text, pages: [text], kind: "docx", name: doc.name });
      } else {
        onProgress(`Opening ${doc.name}...`);
        const text = (await doc.text()).trim();
        if (text.replace(/\s/g, "").length < 12) errors.push(`${doc.name} looks empty to Sam. Paste the words instead.`);
        else results.push({ text, pages: [text], kind: "text", name: doc.name });
      }
    } catch {
      errors.push(`Opening ${doc.name} failed. If it is password protected or damaged, Sam cannot read it, and will not pretend otherwise.`);
    }
  }
  return { results, errors };
}
