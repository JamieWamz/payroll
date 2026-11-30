import { readFileSync } from 'node:fs';

export interface DocumentBrand {
  readonly productName: string;
  readonly attribution: string;
  /**
   * When true, payslips and registers carry the ZamPayroll logo and the
   * footer line. Without a config file they stay unbranded.
   */
  readonly documentAttribution: boolean;
  readonly documentFooter: string;
}

const defaults: DocumentBrand = Object.freeze({
  productName: 'ZamPayroll',
  attribution: 'ZamPayroll is a product of Telos Technologies',
  documentAttribution: false,
  documentFooter: 'ZamPayroll, by Telos Technologies',
});

/** Reads the shared brand.config.json at the repository (or image) root. */
export function loadDocumentBrand(
  location = new URL('../../../../brand.config.json', import.meta.url),
): DocumentBrand {
  try {
    const raw = JSON.parse(readFileSync(location, 'utf8')) as Record<
      string,
      unknown
    >;
    return Object.freeze({
      productName:
        typeof raw['productName'] === 'string' && raw['productName'].trim()
          ? raw['productName'].trim().slice(0, 80)
          : defaults.productName,
      attribution:
        typeof raw['attribution'] === 'string' && raw['attribution'].trim()
          ? raw['attribution'].trim().slice(0, 160)
          : defaults.attribution,
      documentAttribution: raw['documentAttribution'] === true,
      documentFooter:
        typeof raw['documentFooter'] === 'string' &&
        raw['documentFooter'].trim()
          ? raw['documentFooter'].trim().slice(0, 160)
          : defaults.documentFooter,
    });
  } catch {
    return defaults;
  }
}

export const documentBrand = loadDocumentBrand();
