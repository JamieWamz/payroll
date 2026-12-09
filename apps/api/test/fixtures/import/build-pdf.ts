import PDFDocument from 'pdfkit';

/**
 * Builds a text PDF with a table for import tests (ADR 0022), the way a
 * payroll system prints one: fixed column positions, one line per row, and
 * the heading repeated on each page. Fictional data only.
 */
export interface PdfTableOptions {
  readonly headings: readonly string[];
  /** Each row; a row of `null`s except one cell prints a wrapped line. */
  readonly rows: readonly (readonly (string | null)[])[];
  readonly columnX: readonly number[];
  readonly rowsPerPage?: number;
  readonly title?: string;
  readonly userPassword?: string;
  /** Draw no text at all (like a scanned page). */
  readonly imageOnly?: boolean;
  /** Extra blank pages with one line of text, to test the page limit. */
  readonly pages?: number;
  /** With `pages`: this many separate text pieces on each page. */
  readonly piecesPerPage?: number;
}

export function buildPdf(options: PdfTableOptions): Promise<Uint8Array> {
  const document = new PDFDocument({
    size: 'A4',
    margin: 30,
    ...(options.userPassword
      ? { userPassword: options.userPassword, pdfVersion: '1.7' as const }
      : {}),
  });
  const chunks: Buffer[] = [];
  document.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Uint8Array>((resolve) =>
    document.on('end', () => resolve(new Uint8Array(Buffer.concat(chunks)))),
  );
  if (options.imageOnly) {
    document.rect(40, 40, 300, 200).fill('#888888');
    document.end();
    return done;
  }
  if (options.pages) {
    for (let page = 0; page < options.pages; page++) {
      if (page) document.addPage();
      document.fontSize(10).text(`Page ${page + 1}`, 40, 40, {
        lineBreak: false,
      });
      for (let piece = 1; piece < (options.piecesPerPage ?? 1); piece++)
        document
          .fontSize(4)
          .text('x', 30 + (piece % 100) * 5, 60 + Math.floor(piece / 100) * 5, {
            lineBreak: false,
          });
    }
    document.end();
    return done;
  }
  const perPage = options.rowsPerPage ?? 40;
  const heading = (y: number) => {
    options.headings.forEach((text, index) =>
      document.fontSize(9).text(text, options.columnX[index]!, y, {
        lineBreak: false,
      }),
    );
  };
  let y = 60;
  if (options.title)
    document.fontSize(12).text(options.title, 40, 30, { lineBreak: false });
  heading(y);
  y += 18;
  let onPage = 0;
  let page = 1;
  for (const row of options.rows) {
    if (onPage === perPage) {
      document.fontSize(8).text(`Page ${page}`, 40, 800, { lineBreak: false });
      document.addPage();
      page++;
      y = 40;
      heading(y);
      y += 18;
      onPage = 0;
    }
    row.forEach((text, index) => {
      if (text)
        document.fontSize(9).text(text, options.columnX[index]!, y, {
          lineBreak: false,
        });
    });
    y += 14;
    onPage++;
  }
  document.fontSize(8).text(`Page ${page}`, 40, 800, { lineBreak: false });
  document.end();
  return done;
}
