/**
 * Phones show each row of a table.grid as a small stacked block, every value under its column name
 * (see styles.css, "tables on phones"). The CSS reads the column name from each cell's data-label,
 * so this copies the header text into the cells of every table.grid on the page, and again whenever
 * React changes the page. A cell that spans several columns, or sits under an empty header (a column
 * of buttons), gets no label and uses the full width.
 */
function labelTable(table: HTMLTableElement): void {
  const headers = Array.from(table.tHead?.rows[0]?.cells ?? []).map((th) => th.textContent?.trim() ?? '');
  if (headers.length === 0) return;
  for (const body of Array.from(table.tBodies)) {
    for (const row of Array.from(body.rows)) {
      let column = 0;
      for (const cell of Array.from(row.cells)) {
        const label = cell.colSpan === 1 ? headers[column] : '';
        if (label) {
          if (cell.dataset.label !== label) cell.dataset.label = label;
        } else if (cell.dataset.label !== undefined) {
          delete cell.dataset.label;
        }
        column += cell.colSpan;
      }
    }
  }
}

function labelAll(): void {
  document.querySelectorAll<HTMLTableElement>('table.grid:not(.credits):not(.keep)').forEach(labelTable);
}

export function startTableLabels(): void {
  labelAll();
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => {
      queued = false;
      labelAll();
    });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
}
