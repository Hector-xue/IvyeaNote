/**
 * 多层文件树（对标 Obsidian 文件管理器）。
 * - 递归嵌套树，文件夹优先排序
 * - 文件名隐藏 .md 后缀
 * - hover 浮现操作按钮
 * - 文件夹折叠（持久化到 localStorage）
 * - v0.7.5 E1：**拖拽移动**——拖文件/文件夹到目标文件夹即移动，拖到空白处移到库根；
 *   悬停折叠文件夹 600ms 自动展开（Obsidian 的 spring-loaded 行为）
 */
import { useMemo, useRef, useState } from 'react';
import { RibbonIcon } from './Icons';

export interface TreeNode {
  name: string;
  path: string; // 目录路径（文件夹）或文件完整路径
  type: 'dir' | 'file';
  children?: TreeNode[];
}

/** 由扁平路径列表构建嵌套树 */
/**
 * @param paths 笔记路径（.md）
 * @param dirs  额外要显示的目录——**空文件夹只能靠它出现**。树本来只从 .md 路径推导，
 *              于是「新建文件夹」建出来的空目录（里面只有一个 .keep 占位）在侧栏
 *              完全不显示：用户点完像什么都没发生，也没法把笔记拖进去。
 */
/**
 * 树的排序选项（v0.11.34）。
 *
 * 此前这个函数**无条件按名称排**：`sortMode` 只作用在 `useVaultFiles` 产出的那份扁平
 * 列表上，而侧栏画的是这棵树——树一建又按名字重排了一遍。于是顶栏「排序：按修改时间」
 * 点了什么都不发生，用户的原话是「按修改时间排序没有反应」。这个仓库的病①：
 * 功能清单上打着勾，链路里根本没接。
 *
 * - `sort`：`mtime` 时文件按修改时间新的在前（文件夹仍按名称，与 Obsidian 一致——
 *   文件夹的"修改时间"没有一个人人认同的定义，按名称至少能找得到）；
 * - `mtimeOf`：拿路径查修改时间（毫秒）。查不到按 0 算，排到最后；
 * - `pinned`：置顶的路径（文件或文件夹）。置顶项排在同级最前，置顶文件夹又在置顶文件
 *   之前；其余保持「文件夹在前」。
 */
export interface TreeSortOptions {
  sort?: 'name' | 'mtime';
  mtimeOf?(path: string): number | undefined;
  pinned?: ReadonlySet<string>;
}

export function buildFileTree(
  paths: string[],
  dirs: readonly string[] = [],
  opts: TreeSortOptions = {}
): TreeNode[] {
  const root: TreeNode = { name: '', path: '', type: 'dir', children: [] };
  // 先把显式目录建出来，再让文件挂进去（顺序无所谓，find 会复用已有节点）
  for (const d of dirs) {
    let cur = root;
    const segs = d.split('/').filter(Boolean);
    for (let i = 0; i < segs.length; i++) {
      const path = segs.slice(0, i + 1).join('/');
      let next = cur.children!.find((c) => c.type === 'dir' && c.path === path);
      if (!next) {
        next = { name: segs[i], path, type: 'dir', children: [] };
        cur.children!.push(next);
      }
      cur = next;
    }
  }
  for (const p of [...paths].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))) {
    const parts = p.split('/');
    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      const isLast = i === parts.length - 1;
      const path = parts.slice(0, i + 1).join('/');
      let next = cur.children!.find((c) => c.type === (isLast ? 'file' : 'dir') && c.path === path);
      if (!next) {
        next = { name: parts[i], path, type: isLast ? 'file' : 'dir', children: isLast ? undefined : [] };
        cur.children!.push(next);
      }
      cur = next;
    }
  }
  // 排序：置顶在前 → 文件夹在前 → 文件按名称或修改时间
  const pinned = opts.pinned;
  const byMtime = opts.sort === 'mtime';
  const mtime = (n: TreeNode) => opts.mtimeOf?.(n.path) ?? 0;
  const sortNode = (n: TreeNode) => {
    n.children?.sort((a, b) => {
      const pa = pinned?.has(a.path) ? 1 : 0;
      const pb = pinned?.has(b.path) ? 1 : 0;
      if (pa !== pb) return pb - pa;
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      if (byMtime && a.type === 'file') {
        const d = mtime(b) - mtime(a);
        if (d !== 0) return d;
      }
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    n.children?.forEach(sortNode);
  };
  sortNode(root);
  return root.children ?? [];
}

/**
 * 置顶集合持久化（与折叠状态同一套姿势：localStorage、整份存取）。
 * 存的是库内相对路径，文件与文件夹混在一起——一个路径要么是文件要么是目录，不会撞。
 */
const PIN_KEY = 'ivnote.pinned';
export function loadPinned(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(PIN_KEY) ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}
export function savePinned(s: ReadonlySet<string>): void {
  localStorage.setItem(PIN_KEY, JSON.stringify([...s]));
}

/**
 * 改名 / 移动后让置顶跟着走。`ops` 是逐个**文件**的搬运对（App 的 applyMoveOps 只有这一种粒度）；
 * 置顶的**文件夹**没有自己的一条 op，要从其中任意一个文件的新旧路径把新目录反推出来：
 * `文章/a.md → 归档/文章/a.md` 说明 `文章` 搬到了 `归档/文章`。
 */
export function remapPinned(
  pinned: ReadonlySet<string>,
  ops: readonly { from: string; to: string }[]
): Set<string> {
  if (ops.length === 0) return new Set(pinned);
  const direct = new Map(ops.map((o) => [o.from, o.to]));
  const next = new Set<string>();
  for (const p of pinned) {
    const hit = direct.get(p);
    if (hit !== undefined) {
      next.add(hit);
      continue;
    }
    const prefix = `${p}/`;
    const inside = ops.find((o) => o.from.startsWith(prefix));
    if (inside) {
      const rest = inside.from.slice(prefix.length);
      // 只有整棵子树原样平移才算目录搬家；单个文件被挪出去时目录本身没动
      if (inside.to.endsWith(`/${rest}`)) {
        next.add(inside.to.slice(0, inside.to.length - rest.length - 1));
        continue;
      }
    }
    next.add(p);
  }
  return next;
}

/** 显示名：文件隐藏 .md/.markdown 后缀，其余文件连后缀一起去掉（后缀改由角标显示） */
export function displayName(name: string, isFile: boolean): string {
  if (!isFile) return name;
  const md = name.replace(/\.(md|markdown)$/i, '');
  if (md !== name) return md;
  // 非 Markdown：`报表.2026.xlsx` → `报表.2026`，后缀交给 fileBadge
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(0, i) : name;
}

/**
 * 非 Markdown 文件右侧的类型角标（`PDF` / `PNG` / `DOCX`…），Obsidian 同款。
 *
 * v0.11.1：文件树此前**只由 `.md` 构建**，PDF 被单独钉在侧栏最底下一个扁平分组里。
 * 现在全部文件都进树、待在它们真正所在的文件夹里，于是必须一眼分得出哪些不是笔记
 * ——角标就是干这个的，比给每种类型画一个图标便宜也更耐看。
 * Markdown 返回 null：库里绝大多数是笔记，给它们全挂一个 `MD` 只是噪声。
 */
export function fileBadge(name: string): string | null {
  const m = /\.([a-z0-9]{1,5})$/i.exec(name);
  if (!m) return null;
  const ext = m[1].toLowerCase();
  if (ext === 'md' || ext === 'markdown') return null;
  return ext.toUpperCase();
}

/** 拖拽载荷。用组件内 ref 传递而不是只靠 dataTransfer——后者在 WebView2/安卓
 *  WebView 里对自定义 MIME 的支持不一致，实测会拿到空串。 */
interface DragItem {
  path: string;
  isDir: boolean;
}

interface Props {
  nodes: TreeNode[];
  currentPath: string | null;
  collapsed: Set<string>;
  onToggleDir(dir: string): void;
  /**
   * 打开一个文件。
   * `newTab` 为真表示用户要求**另起一个标签**（Ctrl/⌘ 点击、中键点击）——
   * 与 Obsidian 一致：普通单击在当前标签里换，不会越点标签越多。
   */
  onSelectFile(path: string, newTab?: boolean): void;
  onNewNoteIn(folder: string): void;
  onNewFolderIn(folder: string): void;
  onDeleteFile(path: string): void;
  /** v0.7.5 E1：把 src 移动到 destDir（'' = 库根）。未传则整棵树不可拖。 */
  onMovePath?(src: string, destDir: string, isDir: boolean): void;
  /** v0.7.9 E3：右键菜单。桌面右键、移动长按都走这里，共用一套菜单定义。 */
  onContextMenu?(node: TreeNode, x: number, y: number): void;
  /** v0.11.34：置顶的路径，渲染图钉标记（排序已在 buildFileTree 里做完） */
  pinned?: ReadonlySet<string>;
}

export function FileTree(props: Props) {
  const dragRef = useRef<DragItem | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [dropDir, setDropDir] = useState<string | null>(null);
  const springTimer = useRef<number | undefined>(undefined);
  const canDrag = !!props.onMovePath;

  const clearSpring = () => {
    window.clearTimeout(springTimer.current);
    springTimer.current = undefined;
  };

  const endDrag = () => {
    clearSpring();
    dragRef.current = null;
    setDragging(null);
    setDropDir(null);
  };

  /** 目标是否合法：不能把目录拖进自己或自己的子目录 */
  const canDropInto = (destDir: string): boolean => {
    const d = dragRef.current;
    if (!d) return false;
    if (d.isDir && (destDir === d.path || destDir.startsWith(`${d.path}/`))) return false;
    // 原地拖：落点就是当前所在目录
    const parent = d.path.includes('/') ? d.path.slice(0, d.path.lastIndexOf('/')) : '';
    return parent !== destDir;
  };

  const startDrag = (e: React.DragEvent, path: string, isDir: boolean) => {
    dragRef.current = { path, isDir };
    setDragging(path);
    // Firefox 必须 setData 才会真正发起拖拽
    e.dataTransfer.setData('text/plain', path);
    e.dataTransfer.effectAllowed = 'move';
  };

  const overDir = (e: React.DragEvent, dir: string, isCollapsed: boolean) => {
    // dragRef 为空＝不是树内部发起的拖拽（比如从系统里拖文件进来）：一律不拦，
    // 让事件继续冒泡给别的接收方
    if (!canDrag || !dragRef.current) return;
    /*
     * v0.10.2：**先占住这块地盘，再判断能不能落**。
     * 此前是「不能落就直接 return」，事件于是冒泡到祖先——把一个文件拖到它
     * 自己所在的文件夹上方时，高亮的是**上一级**，松手就被移到上一级去了。
     */
    e.stopPropagation();
    if (!canDropInto(dir)) {
      if (dropDir !== null) {
        clearSpring();
        setDropDir(null);
      }
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    if (dropDir !== dir) {
      setDropDir(dir);
      clearSpring();
      // 悬停自动展开折叠的文件夹，方便拖进深层目录
      if (isCollapsed) {
        springTimer.current = window.setTimeout(() => props.onToggleDir(dir), 600);
      }
    }
  };

  const dropInto = (e: React.DragEvent, dir: string) => {
    if (!canDrag || !dragRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    const d = dragRef.current;
    if (d && canDropInto(dir)) props.onMovePath!(d.path, dir, d.isDir);
    endDrag();
  };

  /*
   * v0.10.1：缩进改成**嵌套结构**而不是按 depth 算 paddingLeft。
   * 理由是 Obsidian 那条**层级引导线**——每层一条竖线，把子项归属画出来。
   * 靠 padding 做不出来（一个元素只能有一条 ::before），而嵌套之后
   * 「左内边距 + 左边框」天然就是那条线，与层数无关。
   */
  const renderNode = (node: TreeNode): React.ReactNode => {
    if (node.type === 'dir') {
      const isOpen = !props.collapsed.has(node.path);
      const cls = [
        'ft-dir',
        isOpen ? 'open' : '',
        dropDir === node.path ? 'drop-target' : '',
        dragging === node.path ? 'dragging' : '',
      ]
        .filter(Boolean)
        .join(' ');
      return (
        /*
         * v0.10.2：外层 .ft-node 也是这个文件夹的落区。
         * 此前只有文件夹**那一行**接收拖放，展开后的内容区域是空档——
         * 拖到子文件上方松手，事件一路冒到 .ft-root，笔记被移到了**库根**，
         * 看起来就像「拖拽乱跳」。内层已 stopPropagation，最深的一层优先。
         */
        <div
          key={node.path}
          className="ft-node"
          onDragOver={(e) => overDir(e, node.path, false)}
          onDrop={(e) => dropInto(e, node.path)}
        >
          <div
            className={cls}
            data-tree-dir={node.path}
            tabIndex={-1}
            draggable={canDrag}
            onDragStart={(e) => startDrag(e, node.path, true)}
            onDragEnd={endDrag}
            onDragOver={(e) => overDir(e, node.path, !isOpen)}
            onDragLeave={() => {
              if (dropDir === node.path) {
                clearSpring();
                setDropDir(null);
              }
            }}
            onDrop={(e) => dropInto(e, node.path)}
            onClick={() => props.onToggleDir(node.path)}
            onContextMenu={(e) => {
              if (!props.onContextMenu) return;
              e.preventDefault();
              e.stopPropagation();
              props.onContextMenu(node, e.clientX, e.clientY);
            }}
          >
            <span className="ft-caret">
              <RibbonIcon name={isOpen ? 'chevron-down' : 'chevron-right'} size={14} />
            </span>
            <span className="ft-dir-name">{node.name}</span>
            {props.pinned?.has(node.path) && (
              <span className="ft-pin" title="已置顶" aria-label="已置顶">
                <RibbonIcon name="pin" size={12} />
              </span>
            )}
            <span className="ft-actions">
              <button
                title="在此新建笔记"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onNewNoteIn(node.path);
                }}
              >
                <RibbonIcon name="file-plus" size={14} />
              </button>
              <button
                title="在此新建子文件夹"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onNewFolderIn(node.path);
                }}
              >
                <RibbonIcon name="folder-plus" size={14} />
              </button>
            </span>
          </div>
          {isOpen && node.children && node.children.length > 0 && (
            <div className="ft-children">{node.children.map((c) => renderNode(c))}</div>
          )}
        </div>
      );
    }
    const cls = [
      'ft-file',
      props.currentPath === node.path ? 'active' : '',
      dragging === node.path ? 'dragging' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <div
        key={node.path}
        className={cls}
        draggable={canDrag}
        onDragStart={(e) => startDrag(e, node.path, false)}
        onDragEnd={endDrag}
        onClick={(e) => props.onSelectFile(node.path, e.ctrlKey || e.metaKey)}
        onAuxClick={(e) => {
          // 中键：浏览器/编辑器通用的"在新标签打开"
          if (e.button !== 1) return;
          e.preventDefault();
          props.onSelectFile(node.path, true);
        }}
        onContextMenu={(e) => {
          if (!props.onContextMenu) return;
          e.preventDefault();
          e.stopPropagation();
          props.onContextMenu(node, e.clientX, e.clientY);
        }}
      >
        <span className="ft-file-name" title={node.path}>
          {displayName(node.name, true)}
        </span>
        {fileBadge(node.name) && <span className="ft-badge">{fileBadge(node.name)}</span>}
        {props.pinned?.has(node.path) && (
          <span className="ft-pin" title="已置顶" aria-label="已置顶">
            <RibbonIcon name="pin" size={12} />
          </span>
        )}
        <span className="ft-actions">
          <button
            title="删除"
            onClick={(e) => {
              e.stopPropagation();
              props.onDeleteFile(node.path);
            }}
          >
            <RibbonIcon name="close" size={14} />
          </button>
        </span>
      </div>
    );
  };

  // 外层同时是「库根」落区：拖到任何文件夹之外都等于移到根目录
  return (
    <div
      className={`ft-root ${dropDir === '' ? 'drop-target' : ''}`}
      data-testid="ft-root"
      onDragOver={(e) => overDir(e, '', false)}
      onDragLeave={() => {
        if (dropDir === '') setDropDir(null);
      }}
      onDrop={(e) => dropInto(e, '')}
    >
      {props.nodes.map((n) => renderNode(n))}
    </div>
  );
}

/** 折叠状态持久化 helper */
export function loadCollapsed(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem('ivnote.collapsed') ?? '[]') as string[]);
  } catch {
    return new Set();
  }
}
export function saveCollapsed(s: Set<string>): void {
  localStorage.setItem('ivnote.collapsed', JSON.stringify([...s]));
}

/** 测试/外部构建树入口 */
export function useFileTree(paths: string[]): TreeNode[] {
  return useMemo(() => buildFileTree(paths), [paths]);
}
