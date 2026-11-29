import { readFileSync } from 'node:fs';

export interface DocumentBrand {
  readonly productName: string;
  readonly attribution: string;
  /** When false (default), employer documents carry no maker attribution. */
  readonly documentAttribution: boolean;
}

const defaults: DocumentBrand = Object.freeze({
  productName: 'ZamPayroll',
  attribution: 'ZamPayroll, by Telos Technologies',
  documentAttribution: false,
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
    });
  } catch {
    return defaults;
  }
}

export const documentBrand = loadDocumentBrand();
