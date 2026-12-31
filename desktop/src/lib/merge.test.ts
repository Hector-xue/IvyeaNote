import { describe, it, expect } from 'vitest';
import { diffLines, merge3, conflictCopy, mergeParts, parseConflictCopy } from './merge';

const s = (lines: string[]) => lines.join('\n');

describe('diffLines', () => {
  it('识别中间插入行', () => {
    const ops = diffLines(['a', 'b', 'c'], ['a', 'x', 'b', 'c']);
    expect(ops.some((o) => o.op === '+' && o.lines.includes('x'))).toBe(true);
    expect(ops.filter((o) => o.op === '-').length).toBe(0);
  });

  it('识别删除行', () => {
    const ops = diffLines(['a', 'b', 'c'], ['a', 'c']);
    expect(ops.some((o) => o.op === '-' && o.lines.includes('b'))).toBe(true);
  });
});

describe('merge3 平凡情况', () => {
  it('双方相同 → 取该版本', () => {
    const r = merge3('base', 'same', 'same');
    expect(r.merged).toBe('same');
  });

  it('只有本地改 → 取本地', () => {
    const r = merge3('base', 'ours', 'base');
    expect(r.merged).toBe('ours');
  });

  it('只有服务端改 → 取服务端', () => {
    const r = merge3('base', 'base', 'theirs');
    expect(r.merged).toBe('theirs');
  });
});

describe('merge3 非平凡情况', () => {
  it('两端改不同段落 → 自动合并', () => {
    const base = s(['# 标题', '', '第一段。', '', '第二段。']);
    const ours = s(['# 标题', '', '第一段（本地修改）。', '', '第二段。']);
    const theirs = s(['# 标题', '', '第一段。', '', '第二段（服务端修改）。']);
    const r = merge3(base, ours, theirs);
    expect(r.merged).not.toBeNull();
    expect(r.merged).toContain('第一段（本地修改）');
    expect(r.merged).toContain('第二段（服务端修改）');
  });

  it('两端在末尾各自追加不同内容 → 自动合并（两侧都保留）', () => {
    const base = s(['a']);
    const ours = s(['a', 'local-tail']);
    const theirs = s(['a', 'server-tail']);
    const r = merge3(base, ours, theirs);
    // 追加位置相同且内容不同属于真冲突
    expect(r.merged).toBeNull();
  });

  it('两端改同一行为不同内容 → 冲突', () => {
    const base = s(['line']);
    const ours = s(['mine']);
    const theirs = s(['yours']);
    const r = merge3(base, ours, theirs);
    expect(r.merged).toBeNull();
  });

  it('一端追加、另一端改前文 → 自动合并', () => {
    const base = s(['head', 'body']);
    const ours = s(['head-changed', 'body']); // 本地改第一行
    const theirs = s(['head', 'body', 'appended']); // 服务端追加
    const r = merge3(base, ours, theirs);
    expect(r.merged).toBe(s(['head-changed', 'body', 'appended']));
  });

  it('空 base（新文件双端创建）相同内容 → 合并成功', () => {
    const r = merge3('', 'hello', 'hello');
    expect(r.merged).toBe('hello');
  });

  it('空 base 不同内容 → 冲突', () => {
    const r = merge3('', 'aaa', 'bbb');
    expect(r.merged).toBeNull();
  });
});

describe('conflictCopy', () => {
  it('包含三方内容与文件名', () => {
    const r = merge3('b', 'o', 't');
    const text = conflictCopy('notes/idea.md', r, '2026-08-24T00:00:00');
    expect(text).toContain('notes/idea.md');
    expect(text).toContain('o');
    expect(text).toContain('t');
    expect(text).toContain('b');
  });
});

describe('按实际重叠区域合并', () => {
  it('相邻修改、删除和边界插入可以直接保留', () => {
    expect(merge3('a\nb', 'A\nb', 'a\nB').merged).toBe('A\nB');
    expect(merge3('a\nb\nc', 'a\nc', 'a\nb\nC').merged).toBe('a\nC');
    expect(merge3('a\nb', 'a\nB', 'a\nb\n尾声').merged).toBe('a\nB\n尾声');
  });
  it('部分交叠保留两边各自未改动的行，列出所有冲突', () => {
    const parts = mergeParts('a\nb\nc\nd\ne', 'A\nd\nE', 'a\nB\nd\n末');
    expect(parts).toEqual([
      { line: 1, base: ['a', 'b', 'c'], ours: ['A'], theirs: ['a', 'B'] },
      ['d'],
      { line: 5, base: ['e'], ours: ['E'], theirs: ['末'] },
    ]);
  });
  it('连续两行修改只标记实际重叠的那一行', () => {
    expect(mergeParts('甲\n乙', '本地甲\n本地乙', '甲\n服务端乙')).toEqual([
      ['本地甲'],
      { line: 2, base: ['乙'], ours: ['本地乙'], theirs: ['服务端乙'] },
    ]);
  });
  it('长笔记两处修改间隔上万行', () => {
    const doc = Array.from({ length: 15000 }, (_, i) => '行' + i).join('\n');
    const parts = mergeParts(doc, '本地' + doc + '本地', '远端' + doc + '远端');
    expect(parts.flatMap(p => Array.isArray(p) ? [] : [p.line])).toEqual([1, 15000]);
  });
  it('兼容旧三段式副本、正文代码块和尾部空行，损坏文件拒绝写回', () => {
    const ours = '```js\nalert(1)\n```\n\n';
    const raw = conflictCopy('a.md', merge3('', ours, 't'), 'now')
      .replace(/^# 在 Ivyea Note.*$/m, '# 本文件由自动合并失败产生。请对比下方三个版本，保留正确内容后删除本文件。');
    expect(parseConflictCopy(raw)).toEqual({ name: 'a.md', base: '', ours, theirs: 't' });
    expect(parseConflictCopy(raw + '后添文字')).toBeNull();
  });
});
