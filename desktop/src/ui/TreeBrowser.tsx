import { useMemo, useState } from 'react';
import { isImagePath } from '../lib/images';
import { isConflictCopy } from '../lib/syncStatus';
import { foldersOf } from '../lib/searchIndex';
import { RibbonIcon } from './Icons';

const imagePreference = 'ivnote.showTreeImages';

export function useTreeBrowser(files: string[], emptyDirs: string[] | undefined,
  collapsed: Set<string>, toggle: (dir: string) => void) {
  const [show, setShow] = useState(() => localStorage.getItem(imagePreference) === '1');
  const dirs = useMemo(() => foldersOf(files, emptyDirs), [files, emptyDirs]);
  const filtered = useMemo(() => files.filter(p => !isImagePath(p) || isConflictCopy(p)), [files]);
  const visible = show ? files : filtered;
  const setImages = (next: boolean) => {
    setShow(next);
    localStorage.setItem(imagePreference, next ? '1' : '0');
  };
  const reveal = (dir: string) => {
    if (!show && !foldersOf(filtered, emptyDirs).has(dir)) setShow(true);
    for (const path of foldersOf([], [dir])) {
      if (collapsed.has(path)) toggle(path);
    }
    requestAnimationFrame(() => {
      const row = Array.from(document.querySelectorAll<HTMLElement>('[data-tree-dir]'))
        .find(el => el.dataset.treeDir === dir);
      row?.scrollIntoView?.({ block: 'center' });
      row?.focus({ preventScroll: true });
    });
  };
  const label = show ? '隐藏图片文件' : '显示图片文件';
  const toggleImages = files.length !== filtered.length && (
    <button className="tree-images" aria-label={label} title={label} aria-pressed={show}
      onClick={() => setImages(!show)}>
      <RibbonIcon name="image" size={17} />
    </button>
  );
  return { visible, dirs, reveal, toggleImages };
}
