//! Prototype native render engine for TermUI.
//!
//! Cells live in shared `Uint32Array`s owned by JS (zero-copy), four u32 per cell:
//!   [0] glyph  — Unicode scalar value; 0 = continuation cell (right half of a wide char)
//!   [1] fg     — color: kind << 24 | value  (kind 0 = default, 1 = indexed, 2 = rgb)
//!   [2] bg     — same encoding as fg
//!   [3] attrs  — style bits (low byte) | width << 8 (0 or 1 = narrow, 2 = wide)
//!
//! One call per frame: `diff_encode(front, back, cols, rows)` compares the buffers,
//! emits ANSI only for changed cells with minimal SGR/cursor bytes, copies the
//! changed cells into `front`, and returns the frame bytes (empty when nothing changed).

use napi::bindgen_prelude::{Buffer, Uint32Array};
use napi_derive::napi;
use std::sync::Mutex;

/// Glyph values with this bit set are ids into the grapheme table (multi-codepoint
/// clusters such as emoji with modifiers or ZWJ sequences). Real scalars are < 0x110000.
pub const GRAPHEME_FLAG: u32 = 0x8000_0000;
/// Upper bound on interned graphemes, so a stream of unique emoji can't grow memory forever.
pub const MAX_GRAPHEMES: usize = 4096;

static GRAPHEMES: Mutex<Vec<String>> = Mutex::new(Vec::new());

/// Intern a multi-codepoint grapheme and return its glyph value (id | GRAPHEME_FLAG),
/// or 0 when the table is full (caller should render that frame another way).
pub fn intern(s: &str) -> u32 {
    let mut table = GRAPHEMES.lock().unwrap();
    if let Some(i) = table.iter().position(|g| g == s) {
        return i as u32 | GRAPHEME_FLAG;
    }
    if table.len() >= MAX_GRAPHEMES {
        return 0;
    }
    table.push(s.to_owned());
    (table.len() - 1) as u32 | GRAPHEME_FLAG
}

#[napi]
pub fn intern_grapheme(s: String) -> u32 {
    intern(&s)
}

/// Drop all interned graphemes (ids become invalid; the caller must repaint).
#[napi]
pub fn clear_graphemes() {
    GRAPHEMES.lock().unwrap().clear();
}

pub const STRIDE: usize = 4;

pub const BOLD: u32 = 1;
pub const DIM: u32 = 2;
pub const ITALIC: u32 = 4;
pub const UNDERLINE: u32 = 8;
pub const INVERSE: u32 = 16;
pub const STRIKE: u32 = 32;
const STYLE_MASK: u32 = 0xFF;

const KIND_DEFAULT: u32 = 0;
const KIND_INDEXED: u32 = 1;

/// Terminal state the encoder believes is current, so it only emits deltas.
struct Pen {
    fg: u32,
    bg: u32,
    style: u32,
    known: bool,
}

struct Encoder {
    out: Vec<u8>,
    pen: Pen,
    cursor: Option<(usize, usize)>, // (col, row) where the next glyph would land
    cols: usize,
}

impl Encoder {
    fn new(cols: usize) -> Self {
        Encoder { out: Vec::with_capacity(4096), pen: Pen { fg: 0, bg: 0, style: 0, known: false }, cursor: None, cols }
    }

    #[inline]
    fn num(&mut self, mut n: u32) {
        let mut buf = [0u8; 10];
        let mut i = buf.len();
        if n == 0 {
            self.out.push(b'0');
            return;
        }
        while n > 0 {
            i -= 1;
            buf[i] = b'0' + (n % 10) as u8;
            n /= 10;
        }
        self.out.extend_from_slice(&buf[i..]);
    }

    #[inline]
    fn digits(n: usize) -> usize {
        if n < 10 { 1 } else if n < 100 { 2 } else if n < 1000 { 3 } else { 4 }
    }

    fn cup(&mut self, col: usize, row: usize) {
        self.out.extend_from_slice(b"\x1b[");
        self.num((row + 1) as u32);
        self.out.push(b';');
        self.num((col + 1) as u32);
        self.out.push(b'H');
        self.cursor = Some((col, row));
    }

    /// Bytes for a relative CUF/CUB/CUD by n.
    #[inline]
    fn rel(n: usize) -> usize {
        if n == 1 { 3 } else { 3 + Self::digits(n) }
    }

    fn cuf(&mut self, n: usize) {
        self.out.extend_from_slice(b"\x1b[");
        if n > 1 {
            self.num(n as u32);
        }
        self.out.push(b'C');
    }

    /// Move the cursor to (col, row) with the fewest bytes we know how to emit.
    fn move_to(&mut self, col: usize, row: usize) {
        let Some((cc, cr)) = self.cursor else {
            return self.cup(col, row);
        };
        if (cc, cr) == (col, row) {
            return;
        }
        let cup = 4 + Self::digits(row + 1) + Self::digits(col + 1);
        if cr == row {
            if col > cc {
                if Self::rel(col - cc) < cup {
                    self.cuf(col - cc);
                    self.cursor = Some((col, row));
                    return;
                }
            } else {
                // Backwards: CUB (not from the pending-wrap column, where terminals disagree)
                // or CR + CUF from column 0.
                let cub = if cc < self.cols { Self::rel(cc - col) } else { usize::MAX };
                let cr_cuf = 1 + if col == 0 { 0 } else { Self::rel(col) };
                if cub <= cr_cuf && cub < cup {
                    self.out.extend_from_slice(b"\x1b[");
                    if cc - col > 1 {
                        self.num((cc - col) as u32);
                    }
                    self.out.push(b'D');
                    self.cursor = Some((col, row));
                    return;
                }
                if cr_cuf < cup {
                    self.out.push(b'\r');
                    if col > 0 {
                        self.cuf(col);
                    }
                    self.cursor = Some((col, row));
                    return;
                }
            }
        } else if row > cr {
            // Small step down: LF moves down without scrolling (target is above the last row);
            // CR first so the column is 0 whether or not the tty maps LF to CRLF.
            let dr = row - cr;
            let cost = if col == 0 && cc == 0 { 0 } else { 1 } + dr + if col == 0 { 0 } else { Self::rel(col) };
            if cost < cup {
                if !(col == 0 && cc == 0) {
                    self.out.push(b'\r');
                }
                for _ in 0..dr {
                    self.out.push(b'\n');
                }
                if col > 0 {
                    self.cuf(col);
                }
                self.cursor = Some((col, row));
                return;
            }
        }
        self.cup(col, row);
    }

    fn color(&mut self, c: u32, base: u32, first: &mut bool) {
        if !*first {
            self.out.push(b';');
        }
        *first = false;
        let kind = c >> 24;
        let v = c & 0x00FF_FFFF;
        if kind == KIND_DEFAULT {
            self.num(base + 9); // 39 / 49
        } else if kind == KIND_INDEXED {
            let i = v & 0xFF;
            if i < 8 {
                self.num(base + i);
            } else if i < 16 {
                self.num(base + 60 + (i - 8)); // 90-97 / 100-107
            } else {
                self.num(base + 8);
                self.out.extend_from_slice(b";5;");
                self.num(i);
            }
        } else {
            self.num(base + 8);
            self.out.extend_from_slice(b";2;");
            self.num((v >> 16) & 0xFF);
            self.out.push(b';');
            self.num((v >> 8) & 0xFF);
            self.out.push(b';');
            self.num(v & 0xFF);
        }
    }

    /// Emit only the SGR changes from the current pen to (fg, bg, style).
    fn pen(&mut self, fg: u32, bg: u32, style: u32) {
        let p = &self.pen;
        if p.known && p.fg == fg && p.bg == bg && p.style == style {
            return;
        }
        // Turning a style off needs a reset (22/23/24/27/29 exist, but reset + set is
        // never longer for the combinations widgets use and keeps this simple).
        let reset = !p.known || (p.style & !style) != 0;
        let (pfg, pbg, pstyle) = if reset { (0, 0, 0) } else { (p.fg, p.bg, p.style) };
        self.out.extend_from_slice(b"\x1b[");
        let mut first = true;
        if reset {
            self.out.push(b'0');
            first = false;
        }
        let added = style & !pstyle;
        for (bit, code) in [(BOLD, 1), (DIM, 2), (ITALIC, 3), (UNDERLINE, 4), (INVERSE, 7), (STRIKE, 9)] {
            if added & bit != 0 {
                if !first {
                    self.out.push(b';');
                }
                first = false;
                self.num(code);
            }
        }
        if fg != pfg {
            self.color(fg, 30, &mut first);
        }
        if bg != pbg {
            self.color(bg, 40, &mut first);
        }
        if first {
            // nothing changed after all (e.g. reset alone) — still a valid "\x1b[0m"
            self.out.push(b'0');
        }
        self.out.push(b'm');
        self.pen = Pen { fg, bg, style, known: true };
    }

    fn glyph(&mut self, cp: u32, width: usize) {
        if cp & GRAPHEME_FLAG != 0 {
            let table = GRAPHEMES.lock().unwrap();
            let s = table.get((cp & !GRAPHEME_FLAG) as usize).map(String::as_str).unwrap_or(" ");
            self.out.extend_from_slice(s.as_bytes());
        } else {
            let ch = char::from_u32(cp).unwrap_or(' ');
            let mut buf = [0u8; 4];
            self.out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
        }
        if let Some((c, r)) = self.cursor {
            self.cursor = Some((c + width.max(1), r));
        }
    }
}

#[inline]
fn cells_same(buf: &[u32], i: usize, j: usize) -> bool {
    let (a, b) = (i * STRIDE, j * STRIDE);
    buf[a..a + STRIDE] == buf[b..b + STRIDE]
}

#[inline]
fn cell_eq(a: &[u32], b: &[u32], i: usize) -> bool {
    let o = i * STRIDE;
    a[o] == b[o] && a[o + 1] == b[o + 1] && a[o + 2] == b[o + 2] && a[o + 3] == b[o + 3]
}

/// Cheap row signature: hashes a handful of evenly spaced cells instead of the whole row.
/// Equal signatures only mean "maybe equal"; callers confirm with `rows_equal`.
fn row_sig(buf: &[u32], cols: usize, r: usize) -> u64 {
    const SAMPLES: usize = 6;
    let base = r * cols * STRIDE;
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    let n = cols.min(SAMPLES);
    for i in 0..n {
        // always include the first and last cell
        let c = if n == 1 { 0 } else { i * (cols - 1) / (n - 1) };
        let o = base + c * STRIDE;
        for &v in &buf[o..o + STRIDE] {
            h = (h ^ v as u64).wrapping_mul(0x0000_0100_0000_01b3);
        }
    }
    h
}

fn rows_equal(a: &[u32], ra: usize, b: &[u32], rb: usize, cols: usize) -> bool {
    let w = cols * STRIDE;
    a[ra * w..(ra + 1) * w] == b[rb * w..(rb + 1) * w]
}

/// A band of terminal rows `top..=bottom` that the terminal can shift by `k` lines.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
struct Scroll {
    top: usize,
    bottom: usize,
    k: usize,
    down: bool,
}

/// Find a band of rows that moved by `k` lines: up (content scrolled up, e.g. a log) or
/// down (e.g. scrolling back up through a list).
fn detect_scroll(front: &[u32], back: &[u32], cols: usize, rows: usize) -> Option<Scroll> {
    const MIN_RUN: usize = 3;
    let dirty: Vec<bool> = (0..rows).map(|r| !rows_equal(front, r, back, r, cols)).collect();
    if dirty.iter().filter(|&&d| d).count() < MIN_RUN {
        return None;
    }
    // Signatures are sampled, so a match is confirmed with an exact row compare before it
    // extends a run. A full repaint has no matching signatures and exits after O(rows) work.
    let fs: Vec<u64> = (0..rows).map(|r| row_sig(front, cols, r)).collect();
    let bs: Vec<u64> = (0..rows).map(|r| row_sig(back, cols, r)).collect();
    let mut best: Option<(usize, usize, usize, bool)> = None; // (start, len, k, down)
    for down in [false, true] {
        for k in 1..=rows.saturating_sub(1).min(32) {
            // d = first row of the pair; up: back[d] == front[d + k]; down: back[d + k] == front[d].
            let (src, dst) = if down { (0, k) } else { (k, 0) };
            let moved = |d: usize| bs[d + dst] == fs[d + src] && rows_equal(back, d + dst, front, d + src, cols);
            let mut d = 0;
            while d + k < rows {
                // skip rows whose destination didn't change at all
                if dirty[d + dst] && moved(d) {
                    let start = d;
                    while d + k < rows && moved(d) {
                        d += 1;
                    }
                    let len = d - start;
                    if len >= MIN_RUN && best.map_or(true, |(_, l, _, _)| len > l) {
                        best = Some((start, len, k, down));
                    }
                } else {
                    d += 1;
                }
            }
        }
    }
    let (start, len, k, down) = best?;
    Some(Scroll { top: start, bottom: start + len + k - 1, k, down })
}

/// Core diff + encode over plain slices (shared by the napi binding and Rust tests).
pub fn diff_encode_slices(front: &mut [u32], back: &[u32], cols: usize, rows: usize) -> Vec<u8> {
    let mut enc = Encoder::new(cols);
    let mut any = false;
    // Hardware scroll: let the terminal shift a band of rows instead of repainting them.
    if let Some(Scroll { top, bottom, k, down }) = detect_scroll(front, back, cols, rows) {
        enc.out.extend_from_slice(b"\x1b[?2026h");
        any = true;
        enc.pen(0, 0, 0); // new lines take the current background: use the default
        enc.out.extend_from_slice(b"\x1b[");
        enc.num((top + 1) as u32);
        enc.out.push(b';');
        enc.num((bottom + 1) as u32);
        enc.out.extend_from_slice(b"r\x1b[");
        enc.num(k as u32);
        enc.out.extend_from_slice(if down { b"T\x1b[r" } else { b"S\x1b[r" });
        enc.cursor = None; // DECSTBM homes the cursor
        // Mirror the scroll in our front buffer; exposed rows match nothing so they repaint.
        let w = cols * STRIDE;
        if down {
            front.copy_within(top * w..(bottom + 1 - k) * w, (top + k) * w);
            front[top * w..(top + k) * w].fill(u32::MAX);
        } else {
            front.copy_within((top + k) * w..(bottom + 1) * w, top * w);
            front[(bottom + 1 - k) * w..(bottom + 1) * w].fill(u32::MAX);
        }
    }
    for row in 0..rows {
        let mut col = 0;
        while col < cols {
            let i = row * cols + col;
            if cell_eq(front, back, i) {
                col += 1;
                continue;
            }
            // A changed continuation cell means its wide lead must be rewritten.
            let mut start = col;
            if back[i * STRIDE] == 0 && col > 0 {
                start = col - 1;
            }
            let si = row * cols + start;
            let o = si * STRIDE;
            let (cp, fg, bg, attrs) = (back[o], back[o + 1], back[o + 2], back[o + 3]);
            let width = ((attrs >> 8) & 0x3) as usize;
            let width = if width == 0 { 1 } else { width };
            if !any {
                enc.out.extend_from_slice(b"\x1b[?2026h");
                any = true;
            }
            let mut end = (start + width).min(cols);
            if cp != 0 {
                enc.move_to(start, row);
                enc.pen(fg, bg, attrs & STYLE_MASK);
                // Runs of one narrow ASCII cell: REP, or ECH for default-styled blanks.
                let mut run = 1;
                if width == 1 && (0x20..0x7f).contains(&cp) {
                    while start + run < cols && cells_same(back, si, si + run) {
                        run += 1;
                    }
                }
                if run > 1 {
                    let blank = cp == 0x20 && (bg >> 24) == KIND_DEFAULT && attrs & STYLE_MASK == 0;
                    let plain = run;
                    let rep = 4 + Encoder::digits(run - 1);
                    let tail = if start + run == cols { 0 } else { 3 + Encoder::digits(run) }; // CUF to resume
                    let ech = 3 + Encoder::digits(run) + tail;
                    if blank && ech < rep && ech < plain {
                        enc.out.extend_from_slice(b"\x1b[");
                        enc.num(run as u32);
                        enc.out.push(b'X'); // erase in place; cursor stays, move_to catches up later
                    } else if rep < plain {
                        enc.glyph(cp, 1);
                        enc.out.extend_from_slice(b"\x1b[");
                        enc.num((run - 1) as u32);
                        enc.out.push(b'b');
                        if let Some((c, r)) = enc.cursor {
                            enc.cursor = Some((c + run - 1, r));
                        }
                    } else {
                        for _ in 0..run {
                            enc.glyph(cp, 1);
                        }
                    }
                    end = start + run;
                } else {
                    enc.glyph(cp, width);
                }
            }
            // Commit this cell (and its continuation) to the front buffer.
            for c in start..end {
                let k = (row * cols + c) * STRIDE;
                front[k..k + STRIDE].copy_from_slice(&back[k..k + STRIDE]);
            }
            col = end.max(col + 1);
        }
    }
    if any {
        enc.out.extend_from_slice(b"\x1b[0m\x1b[?2026l");
    }
    enc.out
}

/// Diff `back` against `front`, return the ANSI bytes for this frame, and update
/// `front` in place. Returns an empty buffer when nothing changed.
#[napi]
pub fn diff_encode(mut front: Uint32Array, back: Uint32Array, cols: u32, rows: u32) -> Buffer {
    let (cols, rows) = (cols as usize, rows as usize);
    let need = cols * rows * STRIDE;
    if front.len() < need || back.len() < need {
        return Buffer::from(Vec::new());
    }
    // SAFETY: JS owns the buffer and is synchronously blocked on this call, so no
    // other code can observe or mutate `front` while we hold the slice.
    let front = unsafe { front.as_mut() };
    let out = diff_encode_slices(front, &back, cols, rows);
    Buffer::from(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn grid(cols: usize, rows: usize) -> Vec<u32> {
        let mut v = vec![0u32; cols * rows * STRIDE];
        for i in 0..cols * rows {
            v[i * STRIDE] = ' ' as u32;
            v[i * STRIDE + 3] = 1 << 8;
        }
        v
    }

    fn put(g: &mut [u32], cols: usize, col: usize, row: usize, s: &str, fg: u32) {
        for (k, ch) in s.chars().enumerate() {
            let o = (row * cols + col + k) * STRIDE;
            g[o] = ch as u32;
            g[o + 1] = fg;
            g[o + 3] = 1 << 8;
        }
    }

    #[test]
    fn no_change_writes_nothing() {
        let mut front = grid(10, 3);
        let back = front.clone();
        assert!(diff_encode_slices(&mut front, &back, 10, 3).is_empty());
    }

    #[test]
    fn writes_only_changed_cells_and_updates_front() {
        let mut front = grid(10, 3);
        let mut back = front.clone();
        put(&mut back, 10, 2, 1, "hi", 0);
        let out = String::from_utf8(diff_encode_slices(&mut front, &back, 10, 3)).unwrap();
        assert_eq!(out, "\x1b[?2026h\x1b[2;3H\x1b[0mhi\x1b[0m\x1b[?2026l");
        assert_eq!(front, back);
        assert!(diff_encode_slices(&mut front, &back, 10, 3).is_empty());
    }

    #[test]
    fn emits_color_once_for_a_run() {
        let mut front = grid(10, 1);
        let mut back = front.clone();
        put(&mut back, 10, 0, 0, "abc", (KIND_INDEXED << 24) | 2);
        let out = String::from_utf8(diff_encode_slices(&mut front, &back, 10, 1)).unwrap();
        assert_eq!(out.matches("32").count(), 1, "{out:?}");
    }

    #[test]
    fn writes_interned_graphemes() {
        let id = intern("👋🏽");
        assert_eq!(intern("👋🏽"), id, "same string, same id");
        let mut front = grid(4, 1);
        let mut back = front.clone();
        back[0] = id;
        back[3] = 2 << 8;
        back[4] = 0; // continuation
        back[7] = 0;
        let out = String::from_utf8(diff_encode_slices(&mut front, &back, 4, 1)).unwrap();
        assert!(out.contains("👋🏽"), "{out:?}");
    }

    #[test]
    fn scrolls_with_the_terminal_instead_of_repainting() {
        let (cols, rows) = (8, 10);
        let mut front = grid(cols, rows);
        for r in 0..rows {
            put(&mut front, cols, 0, r, &format!("line {r}"), 0);
        }
        // Content scrolled up by one: rows show line 1..9, plus a new line at the bottom.
        let mut back = grid(cols, rows);
        for r in 0..rows - 1 {
            put(&mut back, cols, 0, r, &format!("line {}", r + 1), 0);
        }
        put(&mut back, cols, 0, rows - 1, "new", 0);
        let out = String::from_utf8(diff_encode_slices(&mut front, &back, cols, rows)).unwrap();
        assert!(out.contains("\x1b[1;10r\x1b[1S\x1b[r"), "{out:?}");
        assert!(!out.contains("line 1"), "scrolled rows must not be repainted: {out:?}");
        assert!(out.contains("new"));
        assert_eq!(front, back);
    }

    #[test]
    fn scrolls_down_with_the_terminal() {
        let (cols, rows) = (8, 10);
        let mut front = grid(cols, rows);
        for r in 0..rows {
            put(&mut front, cols, 0, r, &format!("line {}", r + 1), 0);
        }
        // Content scrolled down by two: rows show line -1..8 shifted, new content on top.
        let mut back = grid(cols, rows);
        put(&mut back, cols, 0, 0, "new a", 0);
        put(&mut back, cols, 0, 1, "new b", 0);
        for r in 2..rows {
            put(&mut back, cols, 0, r, &format!("line {}", r - 1), 0);
        }
        let out = String::from_utf8(diff_encode_slices(&mut front, &back, cols, rows)).unwrap();
        assert!(out.contains("\x1b[1;10r\x1b[2T\x1b[r"), "{out:?}");
        assert!(!out.contains("line"), "scrolled rows must not be repainted: {out:?}");
        assert!(out.contains("new a") && out.contains("new b"));
        assert_eq!(front, back);
    }

    #[test]
    fn skips_with_cursor_forward_on_same_row() {
        let mut front = grid(20, 1);
        let mut back = front.clone();
        put(&mut back, 20, 0, 0, "a", 0);
        put(&mut back, 20, 5, 0, "b", 0);
        let out = String::from_utf8(diff_encode_slices(&mut front, &back, 20, 1)).unwrap();
        assert!(out.contains("a\x1b[4Cb"), "{out:?}");
    }

    fn enc(front: &mut [u32], back: &[u32], cols: usize, rows: usize) -> String {
        String::from_utf8(diff_encode_slices(front, back, cols, rows)).unwrap()
    }

    #[test]
    fn long_ascii_runs_use_rep() {
        let mut front = grid(40, 1);
        let mut back = front.clone();
        put(&mut back, 40, 0, 0, &"=".repeat(30), 0);
        let out = enc(&mut front, &back, 40, 1);
        assert!(out.contains("=\x1b[29b"), "{out:?}");
        assert_eq!(front, back);
        // short runs stay literal
        let mut front = grid(40, 1);
        let mut back = front.clone();
        put(&mut back, 40, 0, 0, "====", 0);
        assert!(enc(&mut front, &back, 40, 1).contains("===="));
    }

    #[test]
    fn rep_is_not_used_for_wide_or_non_ascii() {
        let mut front = grid(40, 1);
        let mut back = front.clone();
        for c in 0..20 {
            back[c * STRIDE] = 'é' as u32;
        }
        let out = enc(&mut front, &back, 40, 1);
        assert!(!out.contains('b') || !out.contains("\x1b[19b"), "{out:?}");
        assert_eq!(out.matches('é').count(), 20);
        let mut front = grid(40, 1);
        let mut back = front.clone();
        for c in 0..10 {
            back[c * 2 * STRIDE] = '日' as u32;
            back[c * 2 * STRIDE + 3] = 2 << 8;
            back[(c * 2 + 1) * STRIDE] = 0;
        }
        let out = enc(&mut front, &back, 40, 1);
        assert_eq!(out.matches('日').count(), 10, "{out:?}");
    }

    #[test]
    fn blank_runs_use_ech_at_row_end_and_rep_mid_row() {
        let mut front = grid(40, 2);
        put(&mut front, 40, 0, 0, &"x".repeat(40), 0);
        put(&mut front, 40, 0, 1, &"y".repeat(40), 0);
        let mut back = grid(40, 2);
        put(&mut back, 40, 0, 0, "ab", 0); // blanks from col 2 to the row end
        put(&mut back, 40, 0, 1, "c", 0);
        put(&mut back, 40, 30, 1, "d", 0); // blanks in the middle of row 1
        let out = enc(&mut front, &back, 40, 2);
        assert!(out.contains("\x1b[38X"), "{out:?}");
        assert!(out.contains("\x1b[28b") || out.contains("\x1b[28X"), "{out:?}");
        assert_eq!(front, back);
    }

    #[test]
    fn ech_is_not_used_for_styled_blanks() {
        let mut front = grid(40, 1);
        put(&mut front, 40, 0, 0, &"x".repeat(40), 0);
        let mut back = grid(40, 1);
        for c in 0..40 {
            back[c * STRIDE + 2] = (KIND_INDEXED << 24) | 4; // blue background
        }
        let out = enc(&mut front, &back, 40, 1);
        assert!(!out.contains('X'), "{out:?}");
    }

    #[test]
    fn moves_back_with_cub_or_cr() {
        let mut e = Encoder::new(20);
        e.cursor = Some((9, 0));
        e.move_to(3, 0);
        assert_eq!(e.out, b"\x1b[6D");
        let mut e = Encoder::new(20);
        e.cursor = Some((9, 0));
        e.move_to(0, 0);
        assert_eq!(e.out, b"\r");
        let mut e = Encoder::new(20);
        e.cursor = Some((20, 0)); // pending wrap: CUB is ambiguous, so use CR
        e.move_to(2, 0);
        assert_eq!(e.out, b"\r\x1b[2C");
    }

    #[test]
    fn small_steps_down_use_lf() {
        let mut e = Encoder::new(20);
        e.cursor = Some((0, 3));
        e.move_to(0, 5);
        assert_eq!(e.out, b"\n\n");
        assert_eq!(e.cursor, Some((0, 5)));
        let mut e = Encoder::new(20);
        e.cursor = Some((7, 3));
        e.move_to(0, 4);
        assert_eq!(e.out, b"\r\n");
        let mut e = Encoder::new(20);
        e.cursor = Some((7, 3));
        e.move_to(10, 30);
        assert_eq!(e.out, b"\x1b[31;11H"); // far jumps still use CUP
    }
}
