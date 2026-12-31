import { resolveVaultPath } from './links';

export const isImagePath = (path: string) => /\.(?:png|jpe?g|gif|webp|bmp|svg|avif)$/i.test(path);

/** Obsidian 可只写文件名。完整路径优先，跨目录不能猜重名文件。 */
export function imageLookup(entries: [string, number, number][]) {
  const stamps = new Map<string, string>();
  const names = new Map<string, string | null>();
  for (const [path, mtime, size] of entries) {
    stamps.set(path, mtime + ':' + size);
    const name = path.slice(path.lastIndexOf('/') + 1);
    names.set(name, names.has(name) ? null : path);
  }
  return (rel: string) => {
    const path = stamps.has(rel) ? rel : names.get(rel) ?? rel;
    return { path, stamp: stamps.get(path) };
  };
}

/** 编辑、阅读和导出共用。旧笔记的库根相对路径也要消解 ..，不把原始 URL 交给文件系统。 */
export async function resolveNoteImage(
  src: string, currentPath: string | null, resolve: (rel: string) => Promise<string | null>
): Promise<string | null> {
  if (/^(https?:|data:|blob:)/i.test(src)) return src;
  if (!src || /^(?:[a-z][\w+.-]*:|\/\/)/i.test(src)) return null;
  const href = src.replaceAll('\\', '/');
  for (const path of new Set([resolveVaultPath(currentPath, href), resolveVaultPath(null, href)])) {
    if (!path || path.startsWith('.') || path.includes('\\') || path.includes('\0')) continue;
    try {
      const url = await resolve(path);
      if (url) return url;
    } catch {
      // 尝试下一种库内写法，全部失败后由视图提示。
    }
  }
  return null;
}
