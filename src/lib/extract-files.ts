/* Client-side extraction for the one composer: screenshots through
   OCR, PDFs through text extraction. Both engines load as lazy chunks
   only when a file is actually dropped, so the office itself stays
   light. Files never leave the device for extraction; only the text
   the visitor reviews crosses the desk. Honest errors, never faked. */

export type Extracted = { text: string; pages: string[]; kind: "image" | "pdf"; name: string };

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
  const pdfs = files.filter((f) => f.type === "application/pdf" || /\.pdf$/i.test(f.name)).slice(0, 1);
  const results: Extracted[] = [];
  const errors: string[] = [];
  if (files.length > images.length + pdfs.length) {
    errors.push("Sam takes up to 3 screenshots or 1 PDF at a time. The rest stayed on your side of the desk.");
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
  for (const pdf of pdfs) {
    try {
      const { text, pages } = await pdfText(pdf, onProgress);
      if (text.replace(/\s/g, "").length < 12) {
        errors.push(`${pdf.name} has no readable text layer. It may be scanned images; drop screenshots of its pages instead.`);
      } else {
        results.push({ text, pages, kind: "pdf", name: pdf.name });
      }
    } catch {
      errors.push(`Opening ${pdf.name} failed. If it is password protected, Sam cannot read it, and will not pretend otherwise.`);
    }
  }
  return { results, errors };
}
