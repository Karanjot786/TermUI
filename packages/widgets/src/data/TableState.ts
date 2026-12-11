// packages/widgets/src/data/TableState.ts
import type { TableRow } from './Table.js';

/** External state object for Table widget. */
export interface TableState {
  /** Rows displayed by the table */
  rows: TableRow[];
  /** Scroll offset (first visible row index) */
  scrollOffset: number;
  /** Update rows */
  setRows(rows: TableRow[]): void;
  /** Scroll up */
  scrollPrev(): void;
  /** Scroll down */
  scrollNext(): void;
  /**
   * Listen for changes made through setRows/scrollPrev/scrollNext, so the Table
   * showing this state repaints. Returns an unsubscribe function. Assigning the
   * fields directly is not observed.
   */
  subscribe?(listener: () => void): () => void;
}

/** Hook that creates a fresh TableState. */
export function useTableState(initial: { rows: TableRow[] }): TableState {
  const listeners = new Set<() => void>();
  const notify = (): void => { for (const l of [...listeners]) l(); };
  const state: TableState = {
    rows: initial.rows,
    scrollOffset: 0,
    setRows(rows: TableRow[]) {
      state.rows = rows;
      if (state.scrollOffset >= rows.length) {
        state.scrollOffset = Math.max(0, rows.length - 1);
      }
      notify();
    },
    scrollPrev() {
      if (state.scrollOffset > 0) {
        state.scrollOffset--;
        notify();
      }
    },
    scrollNext() {
      state.scrollOffset++;
      notify();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
  return state;
}
