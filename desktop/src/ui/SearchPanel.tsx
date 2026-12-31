/**
 * 侧栏搜索（v0.7.11 E7）。
 *
 * 此前搜索只有 Ctrl+K 弹层：看一眼就得关掉，没法「一边看结果一边逐条翻」。
 * 而搜索的真实用法恰恰是后者——找资料时要在几篇之间来回跳。
 * 所以升级成侧栏常驻面板：结果按文件分组、带命中行预览、点了不关闭。
 *
 * 检索走 `lib/searchIndex` 的倒排索引（与命令面板同一套），不另起炉灶。
 */
import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { RibbonIcon } from './Icons';
import { searchVault, type SearchDoc } from '../lib/searchIndex';

interface Props {
  docs: SearchDoc[];
  paths: string[];
  dirs: Set<string>;
  onFolder(path: string): void;
  onBack(): void;
  currentPath: string | null;
  /** 点标题：打开这篇 */
  onOpen(path: string): void;
  /** v0.8.4 E7：点命中行——打开并跳到那一行。不传则退化为只打开 */
  onOpenAt?(path: string, line: number): void;
  /**
   * v0.11.16：从外部灌一个搜索词进来（点标签面板里的标签用）。
   * 带序号是因为「连点同一个标签两次」也该重新搜——只看字符串会被 React 判定没变。
   */
  seed?: { text: string; n: number } | null;
}

function titleOf(path: string): string {
  return path.split('/').pop()?.replace(/\.(md|markdown)$/i, '') ?? path;
}
function dirOf(path: string): string {
  const i = path.lastIndexOf('/');
  return i < 0 ? '' : path.slice(0, i);
}

export function SearchPanel(props: Props) {
  const [q, setQ] = useState('');
  const seedN = props.seed?.n;
  const seedText = props.seed?.text;
  useEffect(() => {
    if (seedN === undefined || seedText === undefined) return;
    setQ(seedText);
  }, [seedN, seedText]);
  // 敲键时先让输入框跟手，检索用滞后值——库大时不会每敲一下都卡一帧
  const deferred = useDeferredValue(q);

  const hits = useMemo(
    () => (deferred.trim() ? searchVault(props.docs, props.paths, props.dirs, deferred) : []),
    [props.docs, props.paths, props.dirs, deferred]
  );

  return (
    <div className="search-panel">
      <div className="sp-input-row">
        <input
          className="sp-input"
          type="search"
          value={q}
          placeholder="搜索文件、文件夹和正文"
          aria-label="搜索文件、文件夹和正文"
          onKeyDown={e => { if (e.key === 'Escape') props.onBack(); }}
          autoFocus
          onChange={(e) => setQ(e.target.value)}
        />
        <button className="tree-images" aria-label="返回文件列表" onClick={props.onBack}>
          <RibbonIcon name="close" size={16} />
        </button>
      </div>

      {q.trim() === '' ? (
        <p className="sp-tip">
          支持 <code>"精确短语"</code>、<code>path:目录</code>、<code>tag:标签</code>
        </p>
      ) : hits.length === 0 ? (
        <p className="sp-tip">没有匹配的文件、文件夹或正文</p>
      ) : (
        <>
          <p className="sp-count">{hits.length === 60 ? '前 60' : hits.length} 项匹配</p>
          <div className="sp-list">
            {hits.map((h) => (
              <div
                key={h.path}
                className={`sp-hit ${props.currentPath === h.path ? 'active' : ''}`}
                title={h.path}
              >
                <button className="sp-hit-head" onClick={() => h.folder ? props.onFolder(h.path) : props.onOpen(h.path)}>
                  {h.folder && <RibbonIcon name="folder" size={15} />}
                  <span className="sp-title">{h.folder ? h.path.split('/').pop() : titleOf(h.path)}</span>
                  {dirOf(h.path) && <span className="sp-dir">{dirOf(h.path)}</span>}
                </button>
                {h.preview.map((p, i) => (
                  <button
                    key={i}
                    className="sp-line"
                    title={`跳到第 ${p.line} 行`}
                    onClick={() =>
                      props.onOpenAt ? props.onOpenAt(h.path, p.line) : props.onOpen(h.path)
                    }
                  >
                    <span className="sp-line-no">{p.line}</span>
                    <span className="sp-line-text">{p.text}</span>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
