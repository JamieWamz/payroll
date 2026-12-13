import { usePublicSettings } from './public-settings';

/** How to reach ZamPayroll support, when the deployment configures it. */
export function SupportContact({ prefix = 'Support:' }: { prefix?: string }) {
  const support = usePublicSettings()?.support;
  if (!support) return null;
  return (
    <span className="support-contact">
      {prefix}{' '}
      {support.email && <a href={`mailto:${support.email}`}>{support.email}</a>}
      {support.email && support.phone && ', '}
      {support.phone && (
        <a href={`tel:${support.phone.replace(/[^+0-9]/g, '')}`}>
          {support.phone}
        </a>
      )}
    </span>
  );
}
