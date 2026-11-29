import { brand } from './brand';

/** Product mark and name; the logo is swappable in brand.config.json. */
export function Brand() {
  return (
    <div className="product-brand">
      {brand.logo.src ? (
        <img
          className="brand-logo"
          src={brand.logo.src}
          alt={brand.logo.alt}
          height="32"
        />
      ) : (
        <span className="brand-mark" aria-hidden="true">
          {brand.productName.slice(0, 1)}
        </span>
      )}
      {!brand.logo.src && (
        <span className="brand-name">{brand.productName}</span>
      )}
    </div>
  );
}

/** Discreet maker attribution: sign-in, footer and About only. */
export function Attribution() {
  return <p className="attribution">{brand.attribution}</p>;
}
