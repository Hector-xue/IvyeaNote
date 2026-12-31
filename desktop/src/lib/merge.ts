// 同步和冲突页共用一份三方差异，保留行尾空行与空白。
export interface MergeResult {
  merged: string | null;
  ours: string;
  theirs: string;
  base: string;
}

interface DiffOp {
  op: '=' | '-' | '+';
  lines: string[];
}

export function diffLines(a: string[], b: string[]): DiffOp[] {
  const ops: DiffOp[] = [];
  function push(op: DiffOp['op'], line: string) {
    const last = ops.at(-1);
    if (last?.op === op) last.lines.push(line);
    else ops.push({ op, lines: [line] });
  }

  function diff(i: number, n: number, j: number, m: number, depth: number) {
    while (i < n && j < m && a[i] === b[j]) {
      push('=', a[i++]);
      j++;
    }
    const end = n;
    while (i < n && j < m && a[n - 1] === b[m - 1]) {
      n--;
      m--;
    }
    // 长笔记先按两侧唯一的相同行切段，限制 LCS 矩阵峰值。找不到锚点则保守地整段比较。
    if ((n - i + 1) * (m - j + 1) > 4_000_000) {
      const unique = (lines: string[], start: number, stop: number) => {
        const map = new Map<string, number>();
        for (let k = start; k < stop; k++) map.set(lines[k], map.has(lines[k]) ? -1 : k);
        return map;
      };
      const left = unique(a, i, n);
      const right = unique(b, j, m);
      let x = -1, y = -1;
      for (const [line, l] of left) {
        const r = right.get(line) ?? -1;
        if (l >= 0 && r >= 0 && (x < 0 || Math.abs(l * 2 - i - n) < Math.abs(x * 2 - i - n))) {
          x = l;
          y = r;
        }
      }
      if (x >= 0 && depth < 16) {
        diff(i, x, j, y, depth + 1);
        push('=', a[x]);
        diff(x + 1, n, y + 1, m, depth + 1);
      } else {
        while (i < n) push('-', a[i++]);
        while (j < m) push('+', b[j++]);
      }
    } else if (i < n && j < m) {
      const width = m - j + 1;
      const offset = i * width + j;
      const at = (x: number, y: number) => x * width + y - offset;
      const dp = new Uint32Array((n - i + 1) * width);
      for (let x = n - 1; x >= i; x--) {
        for (let y = m - 1; y >= j; y--) {
          dp[at(x, y)] = a[x] === b[y] ? dp[at(x + 1, y + 1)] + 1 :
            Math.max(dp[at(x + 1, y)], dp[at(x, y + 1)]);
        }
      }
      while (i < n && j < m) {
        if (a[i] === b[j]) {
          push('=', a[i++]);
          j++;
        } else if (dp[at(i + 1, j)] >= dp[at(i, j + 1)]) push('-', a[i++]);
        else push('+', b[j++]);
      }
      while (i < n) push('-', a[i++]);
      while (j < m) push('+', b[j++]);
    } else {
      while (i < n) push('-', a[i++]);
      while (j < m) push('+', b[j++]);
    }
    while (n < end) push('=', a[n++]);
  }
  diff(0, a.length, 0, b.length, 0);
  return ops;
}

interface Hunk {
  start: number;
  end: number;
  lines: string[];
}

function hunksOf(base: string[], to: string[]): Hunk[] {
  const hunks: Hunk[] = [];
  let pos = 0;
  for (const { op, lines } of diffLines(base, to)) {
    if (op === '=') {
      pos += lines.length;
      continue;
    }
    if (hunks.at(-1)?.end !== pos) hunks.push({ start: pos, end: pos, lines: [] });
    const hunk = hunks[hunks.length - 1];
    if (op === '-') {
      pos += lines.length;
      hunk.end = pos;
    } else hunk.lines = lines;
  }
  // 连续等长替换可逐行核对。两边都改了第二行时，不能连带丢掉只有一边改的第一行。
  return hunks.flatMap(h => h.lines.length > 1 && h.lines.length === h.end - h.start
    ? h.lines.map((line, i) => ({ start: h.start + i, end: h.start + i + 1, lines: [line] }))
    : [h]);
}

export interface ConflictBlock {
  /** 共同版本行号，1 起。插入点可以在文末。 */
  line: number;
  base: string[];
  ours: string[];
  theirs: string[];
}
export type MergePart = string[] | ConflictBlock;

/** 半开区间相接的修改各自生效。只有同位置插入或真实重叠才需要一起比。 */
export function mergeParts(base: string, ours: string, theirs: string): MergePart[] {
  const B = base.split('\n');
  const edits = [
    ...hunksOf(B, ours.split('\n')).map(h => ({ ...h, side: 'ours' })),
    ...hunksOf(B, theirs.split('\n')).map(h => ({ ...h, side: 'theirs' })),
  ].sort((a, b) => a.start - b.start || a.end - b.end);
  const out: MergePart[] = [];
  let pos = 0;
  for (let i = 0; i < edits.length;) {
    const start = edits[i].start;
    if (start > pos) out.push(B.slice(pos, start));
    let end = edits[i].end;
    const first = i++;
    while (i < edits.length && (edits[i].start < end ||
        (end === start && edits[i].start === start && edits[i].end === start))) {
      end = Math.max(end, edits[i++].end);
    }
    const side = (which: string) => {
      const result: string[] = [];
      let cursor = start;
      let changed = false;
      for (let j = first; j < i; j++) {
        const h = edits[j];
        if (h.side !== which) continue;
        changed = true;
        while (cursor < h.start) result.push(B[cursor++]);
        for (const line of h.lines) result.push(line);
        cursor = h.end;
      }
      while (cursor < end) result.push(B[cursor++]);
      return changed ? result : null;
    };
    const left = side('ours');
    const right = side('theirs');
    if (left && right && (left.length !== right.length || left.some((v, k) => v !== right[k]))) {
      out.push({ line: start + 1, base: B.slice(start, end), ours: left, theirs: right });
    } else out.push(left ?? right ?? []);
    pos = end;
  }
  if (pos < B.length) out.push(B.slice(pos));
  return out;
}

export function merge3(base: string, ours: string, theirs: string): MergeResult {
  let merged: string | null;
  if (ours === theirs || theirs === base) merged = ours;
  else if (ours === base) merged = theirs;
  else {
    const parts = mergeParts(base, ours, theirs);
    merged = parts.every(Array.isArray) ? parts.flat().join('\n') : null;
  }
  return { merged, ours, theirs, base };
}

const markers = ['本地版本（ours）', '服务端版本（theirs）', '共同祖先（base）']
  .map(label => '<!-- ===== ' + label + '===== -->\n```markdown\n');

/** 文件仍是可独立阅读的三段式 Markdown，兼容已生成的冲突副本。 */
export function conflictCopy(name: string, r: MergeResult, ts: string): string {
  return [
    '# ⚠️ 冲突副本：' + name,
    '# 生成时间：' + ts,
    '# 在 Ivyea Note 中打开此副本，对照差异后点「保存到原笔记」。',
    '',
    ...[r.ours, r.theirs, r.base].map((s, i) => markers[i] + s + '\n```\n'),
  ].join('\n');
}

/** 不按正文中的代码围栏拆分。手改过结构或存在歧义时拒绝自动写回。 */
export function parseConflictCopy(raw: string) {
  const text = raw.replace(/\r\n/g, '\n');
  const head = /^# ⚠️ 冲突副本：([^\n]+)\n# 生成时间：[^\n]+\n# [^\n]+\n\n/.exec(text);
  if (!head || !text.endsWith('\n```\n')) return null;
  let rest = text.slice(head[0].length, -5);
  const parts: string[] = [];
  if (!rest.startsWith(markers[0])) return null;
  rest = rest.slice(markers[0].length);
  for (const marker of markers.slice(1)) {
    const pair = rest.split('\n```\n\n' + marker);
    if (pair.length !== 2) return null;
    parts.push(pair[0]);
    rest = pair[1];
  }
  return { name: head[1], ours: parts[0], theirs: parts[1], base: rest };
}
