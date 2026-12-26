import type { ReactNode } from 'react';

export interface DataColumn<Row> {
  key: string;
  header: string;
  cell: (row: Row) => ReactNode;
  /** The row's name: first on phones, set as the row title. */
  primary?: boolean;
  /** Numbers and money: right-aligned in the table. */
  numeric?: boolean;
  /** Row actions: no label on phones, full width under the details. */
  action?: boolean;
  /** Left out of the stacked phone rows (still in the table). */
  phoneHidden?: boolean;
}

/**
 * A table from 768px; below that each row stacks into a block: the
 * primary cell as its title, then label and value pairs, then actions.
 * One column definition drives both, so they never disagree.
 */
export function DataList<Row>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
}: {
  /** Read by screen readers; also names the scroll region ("… table"). */
  caption: string;
  columns: readonly DataColumn<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  empty?: ReactNode;
}) {
  if (rows.length === 0)
    return (
      <div className="data-list-empty">{empty ?? 'Nothing here yet.'}</div>
    );
  return (
    // "… table" keeps this region's name apart from a section heading with
    // the same words, so screen readers list each landmark once.
    <div
      className="data-list"
      role="region"
      aria-label={`${caption} table`}
      tabIndex={0}
    >
      <table>
        <caption className="visually-hidden">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={column.numeric ? 'is-numeric' : undefined}
              >
                {column.action ? (
                  <span className="visually-hidden">{column.header}</span>
                ) : (
                  column.header
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)}>
              {columns.map((column) => (
                <td
                  key={column.key}
                  data-label={column.header}
                  className={
                    [
                      column.primary ? 'is-primary' : '',
                      column.numeric ? 'is-numeric' : '',
                      column.action ? 'is-action' : '',
                      column.phoneHidden ? 'is-phone-hidden' : '',
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                >
                  <div className="data-list-value">{column.cell(row)}</div>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
