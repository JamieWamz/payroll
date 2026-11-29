import { brand } from './brand';

/**
 * The product logo from brand.config.json. The light and reversed (dark
 * mode) versions are both in the page and CSS shows the one for the current
 * theme, so hidden copies stay out of the accessibility tree. Where the
 * navigation collapses (the phone top bar), CSS shows the mark instead.
 */
export function Brand() {
  const { logo, productName } = brand;
  if (!logo.src)
    return (
      <span className="product-brand">
        <span className="brand-mark" aria-hidden="true">
          {productName.slice(0, 1)}
        </span>
        <span className="brand-name">{productName}</span>
      </span>
    );
  const full = (src: string, theme: 'light' | 'dark') => (
    <img
      className={`brand-logo brand-logo--full brand-logo--${theme}`}
      src={src}
      alt={logo.alt}
      width="133"
      height="28"
    />
  );
  const mark = (src: string, theme: 'light' | 'dark') => (
    <img
      className={`brand-logo brand-logo--mark brand-logo--${theme}`}
      src={src}
      alt={logo.alt}
      width="33"
      height="32"
    />
  );
  return (
    <span className="product-brand">
      {full(logo.src, 'light')}
      {full(logo.srcReversed ?? logo.src, 'dark')}
      {logo.mark && mark(logo.mark, 'light')}
      {logo.mark && mark(logo.markReversed ?? logo.mark, 'dark')}
    </span>
  );
}

/**
 * Discreet maker attribution (sign-in, footer and About): the short Telos
 * logo, light or reversed, then the sentence. The logo is decorative because
 * the sentence already names Telos Technologies.
 */
export function Attribution() {
  const logo = brand.makerLogo;
  return (
    <p className="attribution">
      {logo && (
        <>
          <img
            className="attribution-logo brand-logo--light"
            src={logo.src}
            alt=""
            width="70"
            height="20"
          />
          <img
            className="attribution-logo brand-logo--dark"
            src={logo.srcReversed ?? logo.src}
            alt=""
            width="70"
            height="20"
          />
        </>
      )}
      <span>{brand.attribution}</span>
    </p>
  );
}
