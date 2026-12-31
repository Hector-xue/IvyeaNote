import { useMemo, useRef, useState } from 'react';
import type { Review } from '../lib/conflictReview';
import type { ConflictBlock } from '../lib/merge';
import './ConflictReview.css';

interface Props {
  review: Review;
  syncing: boolean;
  onSave(text: string): Promise<void>;
  onClose(): void;
}

/** 在行级底色上再圈出变化的字符。按 Unicode 码点比较，避免拆开 emoji。 */
function Highlight({ lines, other }: { lines: string[]; other: string[] }) {
  if (!lines.length) return <em>删除此段</em>;
  const a = Array.from(lines.join('\n'));
  const b = Array.from(other.join('\n'));
  let first = 0, end = 0;
  while (first < a.length && a[first] === b[first]) first++;
  while (end < Math.min(a.length, b.length) - first &&
    a[a.length - end - 1] === b[b.length - end - 1]) end++;
  return <>{a.slice(0, first).join('')}<mark>{a.slice(first, a.length - end).join('')}</mark>
    {end ? a.slice(-end).join('') : ''}{!a.length && <em>空行</em>}</>;
}

export function ConflictReview({ review, syncing, onSave, onClose }: Props) {
  const { parts, original, before, changed } = review;
  const blocks = useMemo(() => parts.filter((p): p is ConflictBlock => !Array.isArray(p)), [parts]);
  const [index, setIndex] = useState(0);
  const [picks, setPicks] = useState(() => blocks.map(b => b.ours));
  const [preview, setPreview] = useState(false);
  const [keep, setKeep] = useState(changed);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [discard, setDiscard] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const block = blocks[index];
  const result = useMemo(() => {
    if (keep && before !== null) return before;
    let i = 0;
    return parts.flatMap(part => Array.isArray(part) ? part : picks[i++]).join('\n');
  }, [parts, picks, before, keep]);
  const choose = (lines: string[]) => {
    setKeep(false);
    setPicks(prev => prev.map((v, i) => i === index ? lines : v));
    setDiscard(false);
  };
  const move = (n: number) => {
    setIndex(n);
    scroller.current?.scrollTo?.(0, 0);
  };
  const close = () => {
    if (!discard && picks.some((lines, i) => lines !== blocks[i].ours)) setDiscard(true);
    else onClose();
  };
  const save = async () => {
    setError('');
    setSaving(true);
    try {
      await onSave(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="dlg-mask review-mask" onKeyDown={e => {
      e.stopPropagation();
      if (e.key === 'Escape' && !saving) close();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && !syncing) void save();
      }
    }}>
      <section className="review" role="dialog" aria-modal="true" aria-label="合并冲突">
        <header>
          <h2 className="dlg-title">合并冲突</h2>
          <span title={original}>{original}</span>
          <button className="btn ghost" autoFocus disabled={saving} onClick={close}>稍后处理</button>
        </header>
        <div className="review-body" ref={scroller}>
          {before === null && <p className="review-warning">原笔记已不存在，保存会在原位置重新创建。</p>}
          {changed && <div className="review-warning">
            <details><summary>原笔记后来又有修改，展开核对当前全文</summary><pre>{before}</pre></details>
            <label><input type="checkbox" checked={keep} onChange={e => setKeep(e.target.checked)} />
              保留当前原文，仅将副本移入回收站</label>
          </div>}
          {!preview && block ? <>
            <nav aria-label="冲突位置">
              <strong>第 {index + 1} / {blocks.length} 处</strong>
              <span>{block.base.length ? '原第 ' + block.line + ' 行' : '第 ' + block.line + ' 行插入'}</span>
              <button className="btn" disabled={!index} onClick={() => move(index - 1)}>上一处</button>
              <button className="btn" disabled={index + 1 === blocks.length} onClick={() => move(index + 1)}>下一处</button>
            </nav>
            <div className="review-sides">
              {(['ours', 'theirs'] as const).map(side => (
                <button type="button" className={'review-side ' + side} key={side}
                  aria-pressed={!keep && picks[index] === block[side]} onClick={() => choose(block[side])}>
                  <strong>{side === 'ours' ? '本地版本' : '服务端版本'}</strong>
                  <span>{!keep && picks[index] === block[side] ? '✓ 已选' : '采用此段'}</span>
                  <pre><Highlight lines={block[side]} other={block[side === 'ours' ? 'theirs' : 'ours']} /></pre>
                </button>
              ))}
            </div>
            <details key={index}><summary>查看修改前的内容</summary><pre>{block.base.join('\n') || '（空）'}</pre></details>
            <label className="review-result">此处合并结果
              <textarea aria-label="此处合并结果" rows={Math.min(10, Math.max(3, picks[index].length + 1))}
                value={picks[index].join('\n')} placeholder="删除此段"
                onChange={e => choose(e.target.value ? e.target.value.split('\n') : [])} />
            </label>
            <p>可直接改写此段。未选择的冲突保留本地内容，其他修改已自动合并。</p>
          </> : <>
            <strong>{block ? '保存后的全文' : '差异已自动合并，请核对全文'}</strong>
            <pre className="review-preview">{result || '（空笔记）'}</pre>
          </>}
        </div>
        {error && <p role="alert" className="dlg-error">{error}</p>}
        {discard && <p className="review-warning">再点「稍后处理」会放弃本次选择和修改，原副本仍保留。</p>}
        <footer>
          {block && <button className="btn" onClick={() => { setPreview(!preview); move(index); }}>
            {preview ? '返回对照' : '预览全文'}
          </button>}
          <button className="btn primary" disabled={saving || syncing} onClick={() => void save()}>
            {saving ? '保存中…' : syncing ? '同步中…' : keep ? '保留当前原文' : '保存到原笔记'}
          </button>
        </footer>
      </section>
    </div>
  );
}
