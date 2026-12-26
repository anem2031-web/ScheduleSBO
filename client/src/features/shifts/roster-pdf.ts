// The canvas has already shaped the Arabic/Urdu text. Embed one browser-encoded
// JPEG per landscape A4 sheet without sending photos to a conversion service.
export function rosterPdf(pages: { jpeg: Blob; width: number; height: number }[]) {
  const parts: BlobPart[] = [];
  const offsets: number[] = [];
  let length = 0;
  function append(part: string | Blob) {
    // All commands are ASCII. Binary lengths come from the JPEG blobs.
    length += typeof part === "string" ? part.length : part.size;
    parts.push(part);
  }
  function object(body: string, stream?: Blob) {
    offsets.push(length);
    append(`${offsets.length} 0 obj\n${body}\n`);
    if (stream) {
      append("stream\n");
      append(stream);
      append("\nendstream\n");
    }
    append("endobj\n");
  }
  append("%PDF-1.4\n");
  object("<< /Type /Catalog /Pages 2 0 R >>");
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ");
  object(`<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`);
  const draw = new Blob(["q 842 0 0 595 0 0 cm /Roster Do Q"]);
  for (const { jpeg, width, height } of pages) {
    const id = offsets.length + 1;
    object(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /XObject << /Roster ${id + 1} 0 R >> >> /Contents ${id + 2} 0 R >>`,
    );
    object(
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.size} >>`,
      jpeg,
    );
    object(`<< /Length ${draw.size} >>`, draw);
  }
  const xref = length;
  append(`xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`);
  for (const offset of offsets) append(`${String(offset).padStart(10, "0")} 00000 n \n`);
  append(`trailer\n<< /Size ${offsets.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: "application/pdf" });
}
