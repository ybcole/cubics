export interface SheetLayout {
  cols: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  gap: number;
  width: number;
  height: number;
}

/** Compact contact-sheet layout for N tab captures. 1 tab gets one large cell;
 * 2–8 use 2 columns; 9+ use 3 columns; the whole sheet stays ≤ 3072px so text
 * stays legible for the vision model. */
export function computeSheetLayout(count: number): SheetLayout {
  const n = Math.max(1, Math.floor(count));
  const cols = n === 1 ? 1 : n <= 8 ? 2 : 3;
  const rows = Math.ceil(n / cols);
  const gap = 8;
  let cellWidth = n === 1 ? 1600 : 960;
  let cellHeight = n === 1 ? 1000 : 600;
  let width = cols * cellWidth + (cols - 1) * gap;
  let height = rows * cellHeight + (rows - 1) * gap;
  const maxEdge = 3072;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  let finalGap = gap;
  if (scale < 1) {
    cellWidth = Math.floor(cellWidth * scale);
    cellHeight = Math.floor(cellHeight * scale);
    finalGap = Math.max(2, Math.floor(gap * scale));
    width = cols * cellWidth + (cols - 1) * finalGap;
    height = rows * cellHeight + (rows - 1) * finalGap;
  }
  return { cols, rows, cellWidth, cellHeight, gap: finalGap, width, height };
}
