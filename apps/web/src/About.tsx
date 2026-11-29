import { Attribution } from './Brand';
import { brand } from './brand';
import { Photo } from './ui/Photo';

export function About() {
  return (
    <section className="card about">
      <Photo
        name="about"
        className="about-photo"
        crop={{ ratio: 3, widths: [480, 800, 1200] }}
        sizes="(min-width: 768px) 640px, calc(100vw - 32px)"
      />
      <h2>{brand.productName}</h2>
      <p>{brand.tagline}.</p>
      <dl className="about-facts">
        <div>
          <dt>Made by</dt>
          <dd>{brand.makerName}</dd>
        </div>
        <div>
          <dt>Currency</dt>
          <dd>Zambian kwacha (ZMW)</dd>
        </div>
        <div>
          <dt>Licence</dt>
          <dd>Apache License 2.0</dd>
        </div>
      </dl>
      <p className="muted">
        Statutory rates are never built in: each company reviews and verifies
        its PAYE, NAPSA and NHIMA rules, with sources, before payroll can run.
      </p>
      <Attribution />
    </section>
  );
}
