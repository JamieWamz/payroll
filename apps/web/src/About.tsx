import { brand } from './brand';

export function About() {
  return (
    <section className="card about">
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
      <p className="attribution">{brand.attribution}</p>
    </section>
  );
}
