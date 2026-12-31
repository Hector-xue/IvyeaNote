import { snapshotBeforeWrite } from './history';
import { mergeParts, parseConflictCopy } from './merge';
import type { FileIO } from './sync';
import { originalOfConflict } from './syncStatus';
import { nextTrashName, trashPathFor } from './trashPath';

async function readCurrent(io: FileIO, root: string, path: string) {
  return (await io.exists(root, path)) ? io.read(root, path) : null;
}

export async function loadReview(io: FileIO, root: string, copy: string, raw: string) {
  const data = parseConflictCopy(raw);
  if (!data) return null;
  // 只从副本路径推导写入目标。旧版本把 .markdown 的副本也命名为 .md。
  const inferred = originalOfConflict(copy);
  const ext = data.name.match(/\.(?:md|markdown)$/i)?.[0];
  if (!ext || inferred === copy || inferred.replace(/\.(?:md|markdown)$/i, ext) !== data.name) return null;
  const original = data.name;
  const before = await readCurrent(io, root, original);
  return {
    copy, raw, original, before, io, root,
    changed: before !== null && before !== data.ours && before !== data.theirs,
    parts: mergeParts(data.base, data.ours, data.theirs),
  };
}

export type Review = NonNullable<Awaited<ReturnType<typeof loadReview>>>;

export async function saveReview(review: Review, result: string) {
  const { io, root, copy, original, before, raw } = review;
  async function check() {
    if (await readCurrent(io, root, original) !== before || await io.read(root, copy) !== raw) {
      throw new Error('原笔记或副本已更新。请复制需要保留的文字，重新打开副本再核对。');
    }
  }
  await check();
  if (before !== result) {
    await snapshotBeforeWrite(io, root, original, before, await io.list(root), Date.now(), { force: true });
    await check();
    await io.write(root, original, result);
    if (await io.read(root, original) !== result) throw new Error('未能确认原笔记已保存，副本已保留。');
  }
  // 先存可恢复的副本。清理失败要明确告知正文是否已写入。
  try {
    let trash = trashPathFor(copy);
    while (await io.exists(root, trash)) trash = nextTrashName(trash);
    await io.write(root, trash, raw);
    if (await io.read(root, copy) !== raw) throw new Error('副本已更新');
    await io.remove(root, copy);
    return true;
  } catch {
    return false;
  }
}
