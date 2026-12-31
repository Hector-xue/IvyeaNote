// @vitest-environment jsdom
/**
 * v0.11.35：手机端长按 / 选区工具的数据流。
 *
 * 用户原话：「长按复制无法滑动选中文字，会一下子选中所有文字，要么选中长按弹窗的文字」。
 * 根因是编辑区的 contextmenu 处理无条件 preventDefault——安卓 WebView 的长按先选词再派发
 * contextmenu，被取消后选词、把手、系统复制条一并没了，只剩我们那张桌面菜单。
 * 这里验证：手指来的 contextmenu 放行、鼠标来的照旧弹菜单（阳性对照）、
 * 选区非空时把复制 / 剪切 / 更多交给底部栏、「更多」弹的是底部一张纸而不是桌面菜单。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { EditorView } from '@codemirror/view';
import { imageLookup } from '../lib/images';
import { renderMarkdown, resolveImagesIn, MarkdownEditor, contextMenuFromTouch, type SelectionTools } from './MarkdownEditor';

if (!window.matchMedia) {
  window.matchMedia = (() => ({
    matches: false,
    media: '',
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

// jsdom 没有布局：CodeMirror 的 posAtCoords 会去量 Range，给它一个空的
if (!Range.prototype.getClientRects) {
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 0, 0);
}

afterEach(() => cleanup());

/** 造一个 contextmenu 事件；`pointerType` 是 Chromium 106+ 才有的字段，jsdom 没有 PointerEvent，手工贴上去 */
function contextMenuEvent(pointerType?: string) {
  const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 });
  if (pointerType !== undefined) Object.defineProperty(ev, 'pointerType', { value: pointerType });
  return ev;
}

function view(): EditorView {
  const v = EditorView.findFromDOM(document.querySelector<HTMLElement>('.cm-editor')!);
  if (!v) throw new Error('没找到 CodeMirror 实例');
  return v;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

describe('contextMenuFromTouch', () => {
  const desktop = { lastTouchAt: 0, mobileLayout: false, now: 10_000 };
  /** 把 matchMedia('(pointer: coarse)') 临时打成给定值 */
  const withCoarse = (coarse: boolean, fn: () => void) => {
    const orig = window.matchMedia;
    window.matchMedia = ((q: string) => ({ ...orig(q), matches: coarse && q.includes('coarse') })) as typeof window.matchMedia;
    try {
      fn();
    } finally {
      window.matchMedia = orig;
    }
  };

  it('pointerType 是 touch → 手指，别的条件都不用看', () => {
    expect(contextMenuFromTouch(contextMenuEvent('touch'), desktop)).toBe(true);
  });
  it('真机复现：WebView 长按送来的 contextmenu 标着 mouse，但 600ms 前刚 touchstart → 仍是手指', () => {
    expect(contextMenuFromTouch(contextMenuEvent('mouse'), { ...desktop, lastTouchAt: 9_400 })).toBe(true);
    expect(contextMenuFromTouch(contextMenuEvent(), { ...desktop, lastTouchAt: 9_400 })).toBe(true);
  });
  it('触摸是 3s 前的事 → 不算长按', () => {
    expect(contextMenuFromTouch(contextMenuEvent('mouse'), { ...desktop, lastTouchAt: 7_000 })).toBe(false);
  });
  it('桌面布局、没触摸过：mouse / pen 就是鼠标（右键菜单照常）', () => {
    expect(contextMenuFromTouch(contextMenuEvent('mouse'), desktop)).toBe(false);
    expect(contextMenuFromTouch(contextMenuEvent('pen'), desktop)).toBe(false);
  });
  it('手机布局 + 粗指针设备：不管 pointerType 写什么都当手指（手机上没有"右键"）', () => {
    withCoarse(true, () => {
      expect(contextMenuFromTouch(contextMenuEvent('mouse'), { ...desktop, mobileLayout: true })).toBe(true);
    });
    // 手机布局但设备是细指针（窄窗口的桌面）：鼠标还是鼠标
    withCoarse(false, () => {
      expect(contextMenuFromTouch(contextMenuEvent('mouse'), { ...desktop, mobileLayout: true })).toBe(false);
    });
  });
  it('老 WebView 没有 pointerType、也没触摸记录：按设备主指针判', () => {
    withCoarse(false, () => expect(contextMenuFromTouch(contextMenuEvent(), desktop)).toBe(false));
    withCoarse(true, () => expect(contextMenuFromTouch(contextMenuEvent(), desktop)).toBe(true));
  });
});

describe('MarkdownEditor 手机端长按', () => {
  const renderEditor = (extra: Partial<React.ComponentProps<typeof MarkdownEditor>> = {}) =>
    render(
      <MarkdownEditor
        mobile
        doc={'hello world\n\n[站点](https://example.com)'}
        onEdit={() => undefined}
        currentPath="a.md"
        theme="light"
        mode="edit"
        onModeChange={() => undefined}
        {...extra}
      />
    );

  it('手指长按正文：不 preventDefault、不弹任何菜单（把选词 / 把手 / 系统复制条留给系统）', async () => {
    renderEditor();
    await waitFor(() => expect(document.querySelector('.cm-content')).toBeTruthy());
    const ev = contextMenuEvent('touch');
    document.querySelector('.cm-content')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(document.querySelector('.ctx-menu')).toBeNull();
    expect(document.querySelector('.m-sheet2')).toBeNull();
  });

  it('真机复现：先 touchstart 再来一个标着 mouse 的 contextmenu → 仍按手指放行，不弹菜单', async () => {
    renderEditor();
    await waitFor(() => expect(document.querySelector('.cm-content')).toBeTruthy());
    const content = document.querySelector('.cm-content')!;
    fireEvent.touchStart(content, { touches: [{ clientX: 10, clientY: 10 }] });
    const ev = contextMenuEvent('mouse');
    content.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(document.querySelector('.m-sheet2')).toBeNull();
    expect(document.querySelector('.ctx-menu')).toBeNull();
  });

  it('鼠标右键（阳性对照，没有触摸在前）：照旧接管并弹菜单——手机上是底部一张纸而不是桌面菜单', async () => {
    renderEditor();
    await waitFor(() => expect(document.querySelector('.cm-content')).toBeTruthy());
    const ev = contextMenuEvent('mouse');
    document.querySelector('.cm-content')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(document.querySelector('.m-sheet2')).toBeTruthy());
    expect(document.querySelector('.ctx-menu')).toBeNull();
    const labels = [...document.querySelectorAll('.m-sheet2-item')].map((b) => b.textContent);
    expect(labels).toContain('复制');
    expect(labels).toContain('粘贴');
  });

  it('手指长按阅读态的链接：由我们接管，纸上第一组是「打开链接 / 复制链接地址」', async () => {
    renderEditor({ mode: 'read' });
    await waitFor(() => expect(document.querySelector('.md-preview a')).toBeTruthy());
    const ev = contextMenuEvent('touch');
    document.querySelector('.md-preview a')!.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    await waitFor(() => expect(document.querySelector('.m-sheet2')).toBeTruthy());
    const labels = [...document.querySelectorAll('.m-sheet2-item')].map((b) => b.textContent);
    expect(labels.slice(0, 2)).toEqual(['打开链接', '复制链接地址']);
  });
});

describe('MarkdownEditor 手机端选区工具桥', () => {
  let tools: SelectionTools | null | undefined;
  const expose = vi.fn((t: SelectionTools | null) => {
    tools = t;
  });
  const writeText = vi.fn(async () => undefined);
  beforeEach(() => {
    tools = undefined;
    expose.mockClear();
    writeText.mockClear();
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  });

  const setup = async () => {
    render(
      <MarkdownEditor
        mobile
        doc={'hello world'}
        onEdit={() => undefined}
        currentPath="a.md"
        theme="light"
        mode="edit"
        onModeChange={() => undefined}
        exposeSelectionTools={expose}
      />
    );
    await waitFor(() => expect(document.querySelector('.cm-content')).toBeTruthy());
    // 编辑态一上来就有工具（「更多」不要求选区），只是 hasSelection 为 false
    expect(tools).toMatchObject({ hasSelection: false });
  };

  const select = async (anchor: number, head: number) => {
    await act(async () => {
      view().dispatch({ selection: { anchor, head } });
      document.dispatchEvent(new Event('selectionchange'));
      await nextFrame();
    });
  };

  it('选区非空 → hasSelection=true、copy 复制的是选中的字；折叠 → hasSelection=false', async () => {
    await setup();
    await select(0, 5);
    expect(tools?.hasSelection).toBe(true);
    tools!.copy();
    expect(writeText).toHaveBeenCalledWith('hello');
    await select(3, 3);
    expect(tools?.hasSelection).toBe(false);
    tools!.copy();
    expect(writeText).toHaveBeenCalledTimes(1); // 没选区时 copy 什么也不做
  });

  it('阅读态 / 只读预览：回传 null（底部栏一个都不画）', async () => {
    render(
      <MarkdownEditor
        mobile
        doc={'hello world'}
        onEdit={() => undefined}
        currentPath="a.md"
        theme="light"
        mode="read"
        onModeChange={() => undefined}
        exposeSelectionTools={expose}
      />
    );
    await waitFor(() => expect(expose).toHaveBeenCalled());
    expect(tools).toBeNull();
  });

  it('cut：写进剪贴板成功后才删文字，删完 hasSelection 立刻收掉', async () => {
    await setup();
    await select(0, 6);
    tools!.cut();
    await waitFor(() => expect(view().state.doc.toString()).toBe('world'));
    expect(writeText).toHaveBeenCalledWith('hello ');
    await waitFor(() => expect(tools?.hasSelection).toBe(false));
  });

  it('cut：剪贴板写失败就不删字（否则等于把内容丢了）', async () => {
    writeText.mockRejectedValueOnce(new Error('denied'));
    await setup();
    await select(0, 6);
    tools!.cut();
    await new Promise((r) => setTimeout(r, 30));
    expect(view().state.doc.toString()).toBe('hello world');
  });

  it('more：没有选区也能开（插入表格 / 段落设置不需要选中什么），此时 复制 / 剪切 置灰', async () => {
    await setup();
    act(() => tools!.more());
    await waitFor(() => expect(document.querySelector('.m-sheet2')).toBeTruthy());
    const item = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('.m-sheet2-item')].find((b) => b.textContent === label);
    expect(item('复制')?.disabled).toBe(true);
    expect(item('插入')).toBeTruthy();
  });

  it('more：弹底部一张纸，带二级菜单的项点下去进下一层', async () => {
    await setup();
    await select(0, 5);
    act(() => tools!.more());
    await waitFor(() => expect(document.querySelector('.m-sheet2')).toBeTruthy());
    expect(document.querySelector('.ctx-menu')).toBeNull();
    const item = (label: string) =>
      [...document.querySelectorAll<HTMLButtonElement>('.m-sheet2-item')].find((b) => b.textContent === label);
    expect(item('复制')?.disabled).toBe(false);
    expect(item('文本格式')).toBeTruthy();
    fireEvent.click(item('文本格式')!);
    await waitFor(() => expect(item('加粗')).toBeTruthy());
    expect(item('文本格式')).toBeUndefined();
    fireEvent.click(item('加粗')!);
    await waitFor(() => expect(view().state.doc.toString()).toBe('**hello** world'));
    expect(document.querySelector('.m-sheet2')).toBeNull();
  });
});

describe('手机文档插图', () => {
  it('图片晚于正文到达时不需要重开笔记', async () => {
    const editor = (url: string | null) =>
      <MarkdownEditor mobile currentPath="日记/a.md" doc={'正文\n\n![[图.png]]'}
        theme="light" mode="edit" onEdit={() => undefined} resolveImage={async () => url} />;
    const view = render(editor(null));
    await waitFor(() => expect(view.container.querySelector('.cm-live-img-missing')).toBeTruthy());
    view.rerender(editor('blob:arrived'));
    await waitFor(() => expect(view.container.querySelector('.cm-live-img')?.getAttribute('src')).toBe('blob:arrived'));
  });

  it('Obsidian 嵌入支持短文件名、尺寸和空格，代码块与普通双链不变', async () => {
    const host = document.createElement('div');
    host.innerHTML = renderMarkdown('![[图 1.png|300]]\n\n![](../附件/图%202.png)\n\n[[普通笔记]]\n\n`![[代码.png]]`');
    const urls: string[] = [];
    const lookup = imageLookup([['附件/图 1.png', 1, 100], ['附件/图 2.png', 2, 200]]);
    await resolveImagesIn(host, '日记/笔记.md', async p => {
      const { path, stamp } = lookup(p);
      if (!stamp) return null;
      urls.push(path);
      return 'blob:test';
    });
    expect(urls).toEqual(['附件/图 1.png', '附件/图 2.png']);
    expect(host.querySelectorAll('img')).toHaveLength(2);
    expect(host.querySelector('img')?.getAttribute('width')).toBe('300');
    expect(host.textContent).toContain('[[普通笔记]]');
    expect(host.querySelector('code')?.textContent).toBe('![[代码.png]]');
  });

  it('同名图片只按确定的路径展示，库根优先于跨目录短名', () => {
    const lookup = imageLookup([['A/图.png', 1, 1], ['B/图.png', 2, 1]]);
    expect(lookup('图.png').stamp).toBeUndefined();
    expect(lookup('A/图.png').path).toBe('A/图.png');
    const root = imageLookup([['图.png', 1, 1], ['A/图.png', 2, 1]]);
    expect(root('图.png').path).toBe('图.png');
  });
});
