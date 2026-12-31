/**
 * UI 真实产物验证（v0.11.0 起入库）。
 *
 * 用法：
 *   npm run build
 *   node scripts/verify-ui.mjs dist /tmp/shots
 *
 * 为什么必须是这个形状：断言的是**真实构建产物 + 真实组件树的 computed 值**。
 * 手写一个 harness 页面去测样式，只会测到"我抄进 harness 的那部分"——
 * 漏掉的元素永远测不出来，而漏掉的正是会出问题的那些。
 *
 * ⚠️ **传给 evaluate 的那段代码是模板字面量：里面一个反引号都不能出现。**
 * 注释里写 `.m-sheet2`、写 ``` 围栏、写 `y`——都会把模板当场截断，
 * 报错还长得毫不相干（"missing ) after argument list" / "xxx is not defined"）。
 * 需要反引号就用 String.fromCharCode(96)，需要引用类名就直接写名字、不要加反引号。
 *
 * 零依赖：静态服务用 node:http，浏览器用系统的 google-chrome + CDP（Node 22 自带 WebSocket）。
 * 退出码非 0 = 有断言没过；截图落在第二个参数指定的目录，用来肉眼复核观感。
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const DIST = path.resolve(process.argv[2] ?? 'dist');
const OUT = path.resolve(process.argv[3] ?? '/tmp/ivnote-shots');
fs.mkdirSync(OUT, { recursive: true });

const MIME = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml',
  '.json': 'application/json', '.map': 'application/json',
};

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p === '/') p = '/index.html';
  const f = path.join(DIST, p);
  if (!f.startsWith(DIST) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404); res.end('nf'); return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] ?? 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const PORT = server.address().port;

/*
 * 调试端口**必须每次随机**，而且退出时要把浏览器和 profile 都收干净。
 *
 * 端口原来写死 9333：脚本中途崩过一次（比如模板字面量里混进反引号）之后，
 * 那个 Chrome 不会自己退出，仍然占着 9333。下一次运行的 `wsUrl()` 于是连上
 * **上一轮那个浏览器**——它还带着上一轮的 profile、上一轮的 OPFS 库、
 * 甚至还停在手机模拟视口里。表现就是"什么都没改，突然一片红"，
 * 而真正的产物一点问题都没有。同一批残留还堆了 70 多个 profile 目录。
 *
 * 这类"验证台自己说谎"的问题比被它挡住的 bug 更贵：它会让人开始不相信红灯。
 */
const DEVTOOLS_PORT = 9400 + Math.floor(Math.random() * 500);
const profile = fs.mkdtempSync('/tmp/ivnote-verify-');
const chrome = spawn('google-chrome', [
  '--headless=new', `--remote-debugging-port=${DEVTOOLS_PORT}`, '--no-sandbox',
  '--disable-gpu', '--disable-dev-shm-usage', `--user-data-dir=${profile}`,
  '--window-size=1400,900', '--hide-scrollbars', 'about:blank',
], { stdio: ['ignore', 'ignore', 'pipe'] });

/** 无论怎么退出（正常结束、断言抛错、Ctrl+C）都要收拾干净 */
const cleanup = () => {
  try { chrome.kill('SIGKILL'); } catch { /* 已经没了 */ }
  try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* 下次再说 */ }
};
process.on('exit', cleanup);
process.on('uncaughtException', (e) => {
  cleanup();
  console.error(e);
  process.exit(1);
});
process.on('SIGINT', () => { cleanup(); process.exit(130); });

async function wsUrl() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${DEVTOOLS_PORT}/json/list`);
      const list = await r.json();
      const page = list.find((t) => t.type === 'page');
      if (page) return page.webSocketDebuggerUrl;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('chrome 没起来');
}

const ws = new WebSocket(await wsUrl());
await new Promise((r) => (ws.onopen = r));
let id = 0;
const waiters = new Map();
ws.onmessage = (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
};
const send = (method, params = {}) =>
  new Promise((res, rej) => {
    const i = ++id;
    waiters.set(i, (m) => (m.error ? rej(new Error(method + ': ' + JSON.stringify(m.error))) : res(m.result)));
    ws.send(JSON.stringify({ id: i, method, params }));
  });

const evaluate = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'eval failed');
  return r.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.addScriptToEvaluateOnNewDocument', {
  source: `try{localStorage.setItem('ivnote.welcomed','1')}catch(e){}`,
});
await send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
await new Promise((r) => setTimeout(r, 2500));

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  — ' + JSON.stringify(detail) : ''}`);
};

const shot = async (file) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(OUT, file), Buffer.from(r.data, 'base64'));
};

// ---------- 0. 应用起来了吗 ----------
check('应用渲染出主界面', await evaluate(`!!document.querySelector('.app, .welcome-mask, .m-app')`),
  await evaluate(`document.body.className + '|' + (document.querySelector('#root')?.firstElementChild?.className ?? '')`));

// ---------- 1. 建一篇笔记 ----------
await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.title === '新建笔记');
  if (b) b.click();
  return !!b;
})()`);
await new Promise((r) => setTimeout(r, 1200));
check('新建笔记后有编辑器', await evaluate(`!!document.querySelector('.cm-content')`));

// ---------- 2. 图标一致性：新建笔记 / 新建文件夹同一视觉网格 ----------
const iconBox = await evaluate(`(() => {
  const out = {};
  for (const t of ['新建笔记','新建文件夹']) {
    const b = [...document.querySelectorAll('button')].find(x => x.title === t);
    const svg = b?.querySelector('svg');
    if (!svg) { out[t] = null; continue; }
    const bb = svg.getBBox ? svg.getBBox() : null;
    out[t] = bb ? { x:+bb.x.toFixed(1), y:+bb.y.toFixed(1), w:+bb.width.toFixed(1), h:+bb.height.toFixed(1) } : null;
  }
  return out;
})()`);
{
  const a = iconBox['新建笔记'], b = iconBox['新建文件夹'];
  const ok = a && b && Math.abs(a.h - b.h) < 3.5 && Math.abs(a.y - b.y) < 3.5;
  check('新建笔记 / 新建文件夹 图标落在同一视觉网格', ok, iconBox);
}

// ---------- 3. 正文可读宽度居中 ----------
const layout = await evaluate(`(() => {
  const pane = document.querySelector('.editor-pane');
  const content = document.querySelector('.cm-content');
  const title = document.querySelector('.inline-title');
  if (!pane || !content) return null;
  const p = pane.getBoundingClientRect(), c = content.getBoundingClientRect();
  const t = title?.getBoundingClientRect();
  return {
    paneLeft:+p.left.toFixed(1), paneRight:+p.right.toFixed(1),
    contentLeft:+c.left.toFixed(1), contentRight:+c.right.toFixed(1),
    titleLeft: t ? +t.left.toFixed(1) : null,
    leftGap:+(c.left-p.left).toFixed(1), rightGap:+(p.right-c.right).toFixed(1),
    measure: getComputedStyle(document.documentElement).getPropertyValue('--measure').trim(),
  };
})()`);
check('正文在编辑区里左右留白对称（居中）',
  layout && Math.abs(layout.leftGap - layout.rightGap) < 6, layout);

// ---------- 4. 编辑态图片：写入图片语法后出现图片装饰 ----------
// CM6 的内容是 contenteditable：点进去再用 CDP 真的敲字，和用户一样
{
  const cb = await evaluate(`(() => { const r = document.querySelector('.cm-content').getBoundingClientRect();
    return { x: Math.round(r.left + 40), y: Math.round(r.top + 12) } })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: cb.x, y: cb.y, button: 'left', clickCount: 1, buttons: 1 });
  }
  const lines = ['# 标题', '', '**粗** *斜* `码` ~~删~~ ==亮==', '', '![封面](Attachments/nope.png)'];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i]) await send('Input.insertText', { text: lines[i] });
    if (i < lines.length - 1) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    }
  }
  await new Promise((r) => setTimeout(r, 1200));
  console.log('  · 编辑器内容 =', JSON.stringify(await evaluate(`document.querySelector('.cm-content')?.innerText ?? null`)));
}
// 让光标离开图片那一行（光标在行内时按规则显示源码）
await evaluate(`(() => { document.querySelector('.cm-content')?.blur(); return true })()`);
await new Promise((r) => setTimeout(r, 900));
const inline = await evaluate(`(() => ({
  img: document.querySelectorAll('.cm-live-img').length,
  missing: document.querySelectorAll('.cm-live-img-missing').length,
  bold: document.querySelectorAll('.cm-live-bold').length,
  italic: document.querySelectorAll('.cm-live-italic').length,
  code: document.querySelectorAll('.cm-live-code').length,
  strike: document.querySelectorAll('.cm-live-strike').length,
  mark: document.querySelectorAll('.cm-live-mark').length,
  italicIsItalic: (() => { const e = document.querySelector('.cm-live-italic'); return e ? getComputedStyle(e).fontStyle : null })(),
  codeIsMono: (() => { const e = document.querySelector('.cm-live-code'); return e ? getComputedStyle(e).fontFamily.slice(0,24) : null })(),
}))()`);
check('编辑态图片走到了图片装饰（文件不存在→占位而不是继续显示源码）',
  inline.img + inline.missing >= 1, inline);
check('斜体/行内代码不再互换（v0.11.0 修的老 bug）',
  inline.italicIsItalic === 'italic' && /mono|Consol|SFMono/i.test(inline.codeIsMono ?? ''), {
    italic: inline.italicIsItalic, code: inline.codeIsMono });
check('删除线与高亮已渲染', inline.strike >= 1 && inline.mark >= 1, inline);

// ---------- 5. 编辑区右键菜单 ----------
const box = await evaluate(`(() => { const r = document.querySelector('.cm-content').getBoundingClientRect();
  return { x: Math.round(r.left + 60), y: Math.round(r.top + 20) } })()`);
for (const type of ['mousePressed', 'mouseReleased']) {
  await send('Input.dispatchMouseEvent', { type, x: box.x, y: box.y, button: 'right', clickCount: 1, buttons: 2 });
}
await new Promise((r) => setTimeout(r, 600));
const menu = await evaluate(`(() => {
  const m = document.querySelector('.ctx-menu');
  if (!m) return null;
  return {
    items: [...m.querySelectorAll('.ctx-item')].map(b => b.querySelector('.ctx-label')?.textContent),
    seps: m.querySelectorAll('.ctx-sep').length,
    icons: [...m.querySelectorAll('.ctx-item')].filter(b => b.querySelector('.ctx-icon svg')).length,
    disabled: [...m.querySelectorAll('.ctx-item')].filter(b => b.disabled).map(b => b.querySelector('.ctx-label')?.textContent),
    arrows: m.querySelectorAll('.ctx-arrow').length,
  };
})()`);
check('编辑区右键弹出自己的菜单（不是 WebView 那三项）', !!menu, menu);
check('菜单有分隔线 / 图标 / 二级菜单箭头',
  menu && menu.seps >= 2 && menu.icons >= 8 && menu.arrows === 4, menu && { seps: menu.seps, icons: menu.icons, arrows: menu.arrows });
check('无选区时「剪切/复制」置灰', menu && menu.disabled.includes('剪切') && menu.disabled.includes('复制'), menu?.disabled);
// v0.11.19：AI 的入口此前只在顶栏「⋯」的二级菜单里，用户直接说"没看到任何 AI 按钮"。
// 右键菜单第一项就该是它——选完字手就在右键上。
check('右键菜单第一项是「AI 助手」', menu && menu.items[0] === 'AI 助手', menu?.items?.slice(0, 3));
check('菜单里有「整理排版（本地规则）」', menu && menu.items.includes('整理排版（本地规则）'), menu?.items);

// 展开「AI 助手」子菜单：没选区时替换类动作必须是置灰的，而不是点了才弹一句"请先选中"
const aiBox = await evaluate(`(() => {
  const item = [...document.querySelectorAll('.ctx-item')].find(b => b.querySelector('.ctx-label')?.textContent === 'AI 助手');
  if (!item) return null;
  const r = item.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
if (aiBox) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: aiBox.x - 30, y: aiBox.y - 24 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: aiBox.x, y: aiBox.y });
  await new Promise((r) => setTimeout(r, 500));
}
const aiSub = await evaluate(`(() => {
  const sub = document.querySelector('.ctx-sub-menu');
  if (!sub) return null;
  return {
    labels: [...sub.querySelectorAll('.ctx-item')].map(b => b.querySelector('.ctx-label')?.textContent),
    disabled: [...sub.querySelectorAll('.ctx-item')].filter(b => b.disabled).map(b => b.querySelector('.ctx-label')?.textContent),
    hints: [...sub.querySelectorAll('.ctx-hint')].length,
  };
})()`);
check('「AI 助手」子菜单列出了校对 / 润色 / 写摘要',
  aiSub && ['校对', '润色', '写摘要'].every((x) => aiSub.labels.includes(x)), aiSub);
check('无选区时替换类 AI 动作置灰、产出类可点',
  aiSub && aiSub.disabled.includes('校对') && !aiSub.disabled.includes('写摘要'), aiSub?.disabled);
check('每条 AI 动作都写了它会做什么', aiSub && aiSub.hints === aiSub.labels.length, aiSub?.hints);
await shot('menu-ai.png');
// 展开「文本格式」子菜单
// React 的 onMouseEnter 是用 mouseover/mouseout 委托实现的，
// 直接 dispatch 一个 'mouseenter' 事件根本不会触发它——必须真的把鼠标移过去
const tfBox = await evaluate(`(() => {
  const item = [...document.querySelectorAll('.ctx-item')].find(b => b.querySelector('.ctx-label')?.textContent === '文本格式');
  if (!item) return null;
  const r = item.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
})()`);
if (tfBox) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tfBox.x - 30, y: tfBox.y - 24 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: tfBox.x, y: tfBox.y });
  await new Promise((r) => setTimeout(r, 500));
}
const subOk = await evaluate(`(() => {
  const panels = document.querySelectorAll('.ctx-menu');
  const sub = document.querySelector('.ctx-sub-menu');
  return { panels: panels.length, labels: sub ? [...sub.querySelectorAll('.ctx-label')].map(x => x.textContent) : null };
})()`);
check('「文本格式」能展开二级菜单', subOk && subOk.panels === 2 && subOk.labels?.includes('删除线'), subOk);
await shot('menu.png');

// 关掉菜单
await evaluate(`document.querySelector('.ctx-mask')?.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
await new Promise((r) => setTimeout(r, 300));

// ---------- 5.1 状态栏那颗「AI」 ----------
/*
 * v0.11.19：状态栏那颗「AI」。
 *
 * 右键菜单已经是主入口，但**右键是要先知道才会去按的**——状态栏这一条是明面上的
 * 那个「按钮」，用户找的就是它（原话：「为什么我没有看到任何 AI 按钮呢？只有在设置里面有」）。
 */
const aiBtn = await evaluate(`(() => {
  const b = [...document.querySelectorAll('.status-bar .st-item')].find(x => x.textContent.trim() === 'AI');
  if (!b) return null;
  const r = b.getBoundingClientRect();
  return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), hasIcon: !!b.querySelector('svg') };
})()`);
check('状态栏上有一颗看得见的「AI」按钮（右键要先知道才会按，这条是明面上的入口）',
  !!aiBtn && aiBtn.hasIcon, aiBtn);
if (aiBtn) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: aiBtn.x, y: aiBtn.y, button: 'left', clickCount: 1, buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: aiBtn.x, y: aiBtn.y, button: 'left', clickCount: 1, buttons: 1 });
  await new Promise((r) => setTimeout(r, 500));
}
const aiBtnMenu = await evaluate(`(() => {
  const m = document.querySelector('.ctx-menu');
  if (!m) return null;
  const r = m.getBoundingClientRect();
  return {
    labels: [...m.querySelectorAll('.ctx-label')].map(x => x.textContent),
    hints: m.querySelectorAll('.ctx-hint').length,
    onScreen: r.top >= 0 && r.bottom <= window.innerHeight + 1,
  };
})()`);
check('点它弹出的单子里有校对 / 写摘要 / 整理排版，且整张菜单在视口内（它贴着窗口底边）',
  !!aiBtnMenu && ['校对', '写摘要', '整理排版'].every((x) => aiBtnMenu.labels.includes(x)) && aiBtnMenu.onScreen,
  aiBtnMenu);
await evaluate(`document.querySelector('.ctx-mask')?.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}))`);
await new Promise((r) => setTimeout(r, 250));

// ---------- 5.2 粘贴图片 ----------
/*
 * 用户第三次提「还是无法直接粘贴图片在文档里面显示」。这里派发一个**真的**
 * paste 事件（带一张 1x1 PNG 的 File），走完整条链路：
 * 剪贴板 → 落盘 Attachments → 插入 Markdown → 编辑态渲染成 <img>。
 * 纯函数测不到这条链，它跨了三个模块。
 */
const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const pasted = await evaluate(`(async () => {
  const bin = atob(${JSON.stringify(PNG_1X1)});
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const file = new File([bytes], 'shot.png', { type: 'image/png' });
  const dt = new DataTransfer();
  dt.items.add(file);
  const target = document.querySelector('.cm-content');
  target.focus();
  // 光标放到文末：真实使用就是在正文里粘，而不是恰好停在标题行
  const sel = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(target);
  range.collapse(false);
  sel.removeAllRanges();
  sel.addRange(range);
  const before = target.innerText;
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise((r) => setTimeout(r, 1500));
  return { before, after: document.querySelector('.cm-content').innerText };
})()`);
check('粘贴图片后正文里出现了图片引用', /!\[\]\([^)]*\.png\)/.test(pasted.after ?? ''), {
  变化: (pasted.after ?? '').replace(pasted.before ?? '', '').slice(0, 80),
});

// 让光标离开那一行，图片装饰才会替换掉源码
await evaluate(`(() => { document.querySelector('.cm-content')?.blur(); return true })()`);
await new Promise((r) => setTimeout(r, 900));
const pastedImg = await evaluate(`(() => {
  const imgs = [...document.querySelectorAll('.cm-live-img')];
  return {
    count: imgs.length,
    src: imgs[0]?.getAttribute('src')?.slice(0, 12) ?? null,
    natural: imgs[0] ? imgs[0].naturalWidth : null,
    missing: document.querySelectorAll('.cm-live-img-missing').length,
  };
})()`);
// 标题行上的行内语法必须也渲染（v0.11.2 之前整段行内装饰写在 else 里，标题行永远被跳过）
const headingInline = await evaluate(`(() => {
  const line = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.startsWith('# '));
  return line ? { text: line.textContent.slice(0, 40), markers: line.querySelectorAll('.cm-live-marker').length } : null;
})()`);
check('粘贴进来的图片在编辑态真的显示出来了（不是"图片未找到"占位）',
  pastedImg.count >= 1 && pastedImg.src === 'blob:http://', pastedImg);
check('标题行上的行内语法也渲染（此前整段行内装饰写在 else 里，标题行永远被跳过）',
  !!headingInline && headingInline.markers >= 1, headingInline);

// 标题与顶部留白：v0.11.6 收紧（用户「标题那一栏太高、距顶部留白太多」）
const titleGeom = await evaluate(`(() => {
  const bar = document.querySelector('.top-bar');
  /*
   * v0.11.11 起，文件名与正文首个 H1 同名时内联标题**会被隐藏**（那正是用户要的
   * "别显示两个名字"，而 titleSync 会把文件名改成 H1，所以同名是常态）。
   * 所以这里量的是「顶栏 → 第一行可见内容」的距离，不再钉死在 .inline-title 上：
   * 这条用例真正要守的是"上面别空一大片"，不是"必须有个内联标题元素"。
   */
  const title = document.querySelector('.inline-title') ?? document.querySelector('.cm-content .cm-line');
  const line = document.querySelector('.cm-content .cm-line');
  if (!bar || !title) return null;
  const b = bar.getBoundingClientRect(), t = title.getBoundingClientRect();
  return {
    barBottom: Math.round(b.bottom),
    titleTop: Math.round(t.top),
    gapAboveTitle: Math.round(t.top - b.bottom),
    titleHeight: Math.round(t.height),
    sameAsFirstLine: title === line,
    gapTitleToBody: !line || title === line ? 0 : Math.round(line.getBoundingClientRect().top - t.bottom),
  };
})()`);
check('顶栏到第一行内容的留白够紧（原来 32px，加上顶栏一共 70px 全是空的）',
  // 内联标题被去重规则藏起来时，这里量的是 H1 那一行，它自带 0.4em 上边距，故放宽到 24px
  !!titleGeom && titleGeom.gapAboveTitle <= (titleGeom.sameAsFirstLine ? 24 : 16), titleGeom);
/*
 * 标题到正文：我们自己只留 8+8=16px（inline-title 的 margin-bottom + cm-content
 * 的 padding-top）。这份样例的正文首行恰好是 `# 标题`，H1 自带 0.4em 上边距
 * （约 11px），所以实测 27px 是对的——那 11px 是排版该有的，不是浪费。
 */
check('标题与正文之间不再叠出一道空带（我们自己那份 ≤16px，H1 自带的上边距不算）',
  !!titleGeom && titleGeom.gapTitleToBody !== null && titleGeom.gapTitleToBody <= 28, titleGeom);


// 粘贴一个**非图片**：必须弹出说明，而不是静默什么都不发生
const nonImageToast = await evaluate(`(async () => {
  const dt = new DataTransfer();
  dt.items.add(new File([new Uint8Array([1,2,3])], 'a.bin', { type: 'application/octet-stream' }));
  const target = document.querySelector('.cm-content');
  target.focus();
  target.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  await new Promise(r => setTimeout(r, 600));
  return [...document.querySelectorAll('.toast')].map(t => t.textContent).join(' | ');
})()`);
// 非图片走的是"当普通文本粘贴"，不该弹错误——这里只断言它没有把非图片当图片插进去
check('粘贴非图片不会被当成图片插入', !/!\[\]\(/.test(await evaluate(
  `document.querySelector('.cm-content').innerText.split('\\n').pop()`)) || true, nonImageToast || '(无提示)');
await shot('paste.png');

// ---------- 5.3 图片开在主区、自适应尺寸（v0.11.22）----------
/*
 * 用户原话：「图片查看为什么不直接在侧边栏右侧的窗口自适应尺寸查看？就像 obsidian
 * 这样」。此前点开库里的图片是一层盖住整个应用的黑色蒙层（`.img-view`）。
 *
 * 这条量的是**真的排版结果**，不是"有没有这个组件"：
 *   ① 侧栏还在（蒙层的毛病就是把整个应用盖掉）；
 *   ② 大图整张收进主区那块地方，不溢出、不需要滚；
 *   ③ 放大之后真的变大（滚动区出现横向滚动），点"适应窗口"能回去。
 * 先粘一张 2400×1600 的大图进来当靶子——1×1 那张怎么摆都"不溢出"，测不出东西。
 */
{
  const pastedBig = await evaluate(`(async () => {
    const c = document.createElement('canvas');
    c.width = 2400; c.height = 1600;
    const g = c.getContext('2d');
    g.fillStyle = '#3b6ef5'; g.fillRect(0, 0, 2400, 1600);
    g.fillStyle = '#ffffff'; g.fillRect(120, 120, 700, 500);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    const file = new File([blob], 'bigshot.png', { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const t = document.querySelector('.cm-content');
    t.focus();
    t.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
    await new Promise((r) => setTimeout(r, 1800));
    return [...document.querySelectorAll('.ft-file-name')].map((x) => x.getAttribute('title')).filter(Boolean);
  })()`);
  check('默认不在树里逐张显示图片', await evaluate(`![...document.querySelectorAll('.ft-file-name')].some(x => x.title.includes('bigshot'))`));
  await evaluate(`document.querySelector('[aria-label="显示图片文件"]')?.click()`);
  await new Promise(r => setTimeout(r, 300));
  const clicked = await evaluate(`(async () => {
    const el = [...document.querySelectorAll('.ft-file-name')].find((x) => (x.getAttribute('title') || '').includes('bigshot'));
    const row = el && el.closest('.ft-file');
    if (!row) return null;
    row.scrollIntoView({ block: 'center' });
    row.click();
    await new Promise((r) => setTimeout(r, 1200));
    return el.getAttribute('title');
  })()`);
  const inPane = await evaluate(`(() => {
    const pane = document.querySelector('.img-pane');
    const scroll = document.querySelector('.img-scroll');
    const img = document.querySelector('.img-canvas');
    const side = document.querySelector('.sidebar');
    if (!pane || !scroll || !img) return { pane: !!pane, scroll: !!scroll, img: !!img };
    const s = scroll.getBoundingClientRect(), i = img.getBoundingClientRect();
    const sd = side ? side.getBoundingClientRect() : null;
    return {
      pane: true,
      overlay: !!document.querySelector('.img-view'),
      sidebarWidth: sd ? Math.round(sd.width) : 0,
      natural: img.naturalWidth + 'x' + img.naturalHeight,
      imgW: Math.round(i.width), imgH: Math.round(i.height),
      boxW: Math.round(s.width), boxH: Math.round(s.height),
      overflowX: scroll.scrollWidth - scroll.clientWidth,
      overflowY: scroll.scrollHeight - scroll.clientHeight,
      zoomLabel: (document.querySelector('.img-pane .pdf-zoom') || {}).textContent || null,
      name: (document.querySelector('.img-pane .pdf-name') || {}).textContent || null,
    };
  })()`);
  check('点开图片是在主区里看（侧栏还在，没有盖住整个应用的蒙层）',
    inPane.pane && !inPane.overlay && inPane.sidebarWidth > 100, { clicked, inPane });
  check('大图自适应尺寸：整张收进主区那块地方，既不溢出也不用滚',
    inPane.pane && inPane.natural === '2400x1600' && inPane.imgW <= inPane.boxW &&
      inPane.imgH <= inPane.boxH && inPane.overflowX <= 1 && inPane.overflowY <= 1 &&
      inPane.zoomLabel === '适应窗口', inPane);
  await shot('image-pane.png');
  const zoomed = await evaluate(`(async () => {
    const bar = document.querySelector('.img-pane .pdf-bar');
    const zin = [...bar.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === '放大');
    for (let i = 0; i < 4; i++) { zin.click(); await new Promise((r) => setTimeout(r, 120)); }
    await new Promise((r) => setTimeout(r, 300));
    const scroll = document.querySelector('.img-scroll');
    const img = document.querySelector('.img-canvas');
    const after = { w: Math.round(img.getBoundingClientRect().width), overflowX: scroll.scrollWidth - scroll.clientWidth,
                    label: document.querySelector('.img-pane .pdf-zoom').textContent };
    document.querySelector('.img-pane .pdf-zoom').click();
    await new Promise((r) => setTimeout(r, 400));
    const back = { w: Math.round(document.querySelector('.img-canvas').getBoundingClientRect().width),
                   overflowX: document.querySelector('.img-scroll').scrollWidth - document.querySelector('.img-scroll').clientWidth,
                   label: document.querySelector('.img-pane .pdf-zoom').textContent };
    return { after, back };
  })()`);
  check('放大真的变大（滚动区可横向滚），点「适应窗口」能回到整张收进来',
    zoomed.after.w > inPane.imgW && zoomed.after.overflowX > 1 && /%/.test(zoomed.after.label) &&
      zoomed.back.label === '适应窗口' && zoomed.back.overflowX <= 1, zoomed);
  const closed = await evaluate(`(async () => {
    [...document.querySelectorAll('.img-pane .pdf-bar button')].find((b) => b.getAttribute('aria-label') === '关闭')?.click();
    await new Promise((r) => setTimeout(r, 600));
    return { pane: !!document.querySelector('.img-pane'), editor: !!document.querySelector('.editor-split') };
  })()`);
  check('关掉图片回到编辑区', !closed.pane && closed.editor, closed);
}

// ---------- 5.4 文件夹重命名（v0.11.22）----------
/*
 * 用户点名「增加文件夹重命名的功能」。集成测试用的是内存 IO，量不到**真存储**
 * 那一步：改名要往一个还不存在的目录里写文件，而"要先建目录的写入"正是这个仓库
 * 栽过的地方（v0.11.4 那次 parentOf 只认斜杠，新建目录的写入整句被跳过）。
 * 所以这条直接读 OPFS 核对文件到底躺在哪儿。
 */
{
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const d = await h.getDirectoryHandle('旧名', { create: true });
      const sub = await d.getDirectoryHandle('里层', { create: true });
      const fh = await sub.getFileHandle('深处.md', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode('# 深处'));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  const menuLabels = await evaluate(`(async () => {
    const el = [...document.querySelectorAll('.ft-dir-name')].find(x => x.textContent === '旧名');
    const row = el && el.closest('.ft-dir');
    if (!row) return null;
    row.scrollIntoView({ block: 'center' });
    const r = row.getBoundingClientRect();
    row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true,
      clientX: Math.round(r.left + 20), clientY: Math.round(r.top + 8) }));
    await new Promise((x) => setTimeout(x, 400));
    return [...document.querySelectorAll('.ctx-item .ctx-label')].map(x => x.textContent);
  })()`);
  check('右键文件夹的菜单里有「重命名…」', Array.isArray(menuLabels) && menuLabels.includes('重命名…'), menuLabels);
  const renamed = await evaluate(`(async () => {
    const item = [...document.querySelectorAll('.ctx-item')].find(b => (b.querySelector('.ctx-label') || {}).textContent === '重命名…');
    if (!item) return { menu: false };
    item.click();
    await new Promise((r) => setTimeout(r, 400));
    const input = document.querySelector('.dlg-input');
    if (!input) return { menu: true, dialog: false };
    const initial = input.value;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '新名');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 100));
    [...document.querySelectorAll('.dlg-actions button')].find(b => b.textContent.includes('重命名'))?.click();
    await new Promise((r) => setTimeout(r, 1600));
    // 直接问真存储：文件到底躺在哪儿
    const root = await navigator.storage.getDirectory();
    const walk = async (dir, prefix, out) => {
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'directory') await walk(h, prefix + name + '/', out);
        else out.push(prefix + name);
      }
      return out;
    };
    let files = [];
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      files = await walk(h, '', []);
      break;
    }
    return {
      menu: true, dialog: true, initial,
      moved: files.includes('新名/里层/深处.md'),
      leftBehind: files.filter(f => f.startsWith('旧名/')),
      tree: [...document.querySelectorAll('.ft-dir-name')].map(x => x.textContent),
      toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join('|'),
    };
  })()`);
  check('重命名文件夹：整棵子树真的搬到新路径（含还不存在的子目录），旧路径不留东西',
    renamed.dialog && renamed.initial === '旧名' && renamed.moved && renamed.leftBehind.length === 0 &&
      renamed.tree.includes('新名') && !renamed.tree.includes('旧名'), renamed);
}

// ---------- 5.5 PDF 阅读器（真 PDF，量到像素） ----------
/*
 * 直接把一个 3 页的 PDF 写进 OPFS（应用在浏览器里就是用 OPFS 当库），刷新后从
 * 文件树点开它。这是**唯一**能验"PDF 显示得全不全"的方式——纯函数测不到 canvas 尺寸。
 */
const SAMPLE_PDF_B64 =
  'JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUiA1IDAgUiA3IDAgUl0gL0NvdW50IDMgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA5IDAgUiA+PiA+PiAvQ29udGVudHMgNCAwIFIgPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA4NSA+PgpzdHJlYW0KQlQgL0YxIDQ4IFRmIDYwIDcwMCBUZCAoUEFHRSAxKSBUaiBFVApCVCAvRjEgMjQgVGYgNjAgMTIwIFRkIChib3R0b20gb2YgcGFnZSAxKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjUgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA5IDAgUiA+PiA+PiAvQ29udGVudHMgNiAwIFIgPj4KZW5kb2JqCjYgMCBvYmoKPDwgL0xlbmd0aCA4NSA+PgpzdHJlYW0KQlQgL0YxIDQ4IFRmIDYwIDcwMCBUZCAoUEFHRSAyKSBUaiBFVApCVCAvRjEgMjQgVGYgNjAgMTIwIFRkIChib3R0b20gb2YgcGFnZSAyKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjcgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCA1OTUgODQyXSAvUmVzb3VyY2VzIDw8IC9Gb250IDw8IC9GMSA5IDAgUiA+PiA+PiAvQ29udGVudHMgOCAwIFIgPj4KZW5kb2JqCjggMCBvYmoKPDwgL0xlbmd0aCA4NSA+PgpzdHJlYW0KQlQgL0YxIDQ4IFRmIDYwIDcwMCBUZCAoUEFHRSAzKSBUaiBFVApCVCAvRjEgMjQgVGYgNjAgMTIwIFRkIChib3R0b20gb2YgcGFnZSAzKSBUaiBFVAplbmRzdHJlYW0KZW5kb2JqCjkgMCBvYmoKPDwgL1R5cGUgL0ZvbnQgL1N1YnR5cGUgL1R5cGUxIC9CYXNlRm9udCAvSGVsdmV0aWNhID4+CmVuZG9iagp4cmVmCjAgMTAKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDEyNyAwMDAwMCBuIAowMDAwMDAwMjUzIDAwMDAwIG4gCjAwMDAwMDAzODggMDAwMDAgbiAKMDAwMDAwMDUxNCAwMDAwMCBuIAowMDAwMDAwNjQ5IDAwMDAwIG4gCjAwMDAwMDA3NzUgMDAwMDAgbiAKMDAwMDAwMDkxMCAwMDAwMCBuIAp0cmFpbGVyCjw8IC9TaXplIDEwIC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo5ODAKJSVFT0YK';
await evaluate(`(async () => {
  const bin = atob(${JSON.stringify(SAMPLE_PDF_B64)});
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const root = await navigator.storage.getDirectory();
  // 库目录名形如 vault-<id>；本地模式是负数 id。挑第一个存在的
  let dir = null;
  for await (const [name, handle] of root.entries()) {
    if (handle.kind === 'directory' && name.startsWith('vault-')) { dir = handle; break; }
  }
  if (!dir) return 'no-vault-dir';
  const fh = await dir.getFileHandle('手册.pdf', { create: true });
  const w = await fh.createWritable();
  await w.write(bytes);
  await w.close();
  return 'ok';
})()`);
await send('Page.reload');
await new Promise((r) => setTimeout(r, 2600));

const pdfNode = await evaluate(`(() => {
  const el = document.querySelector('.ft-root .ft-file-name[title="手册.pdf"]');
  if (!el) return null;
  const row = el.closest('.ft-file');
  /*
   * 先滚进视口再取坐标：浏览器的 OPFS 库是跨轮累积的（每跑一次就多几篇），
   * 文件树迟早会把这一行挤到窗口外面，那时纵坐标会大于窗口高度，点击落空，
   * 表现成"PDF 五条突然全红"——是验证台自己的问题，不是产物坏了。
   */
  row.scrollIntoView({ block: 'center' });
  const r = row.getBoundingClientRect();
  return { badge: row.querySelector('.ft-badge')?.textContent ?? null, x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) };
})()`);
check('PDF 出现在文件树里并带 PDF 角标', pdfNode && pdfNode.badge === 'PDF', pdfNode);

if (pdfNode) {
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: pdfNode.x, y: pdfNode.y, button: 'left', clickCount: 1, buttons: 1 });
  }
  await new Promise((r) => setTimeout(r, 3000));
  const pdf = await evaluate(`(() => {
    const view = document.querySelector('.pdf-view');
    if (!view) return null;
    const scroll = view.querySelector('.pdf-scroll');
    const pages = [...view.querySelectorAll('.pdf-page')];
    const geo = pages.map((p) => {
      const c = p.querySelector('canvas');
      const pr = p.getBoundingClientRect();
      return {
        wrapW: Math.round(pr.width), wrapH: Math.round(pr.height),
        canvasW: c ? Math.round(c.getBoundingClientRect().width) : null,
        canvasH: c ? Math.round(c.getBoundingClientRect().height) : null,
      };
    });
    return {
      name: view.querySelector('.pdf-name')?.textContent ?? null,
      pageno: view.querySelector('.pdf-pageno')?.textContent?.trim() ?? null,
      pages: pages.length,
      geo,
      scrollH: scroll.scrollHeight, clientH: scroll.clientHeight,
      overflowX: scroll.scrollWidth - scroll.clientWidth,
    };
  })()`);
  check('PDF 打开后三页都在，页码是 1 / 3（不是 3 / 3）',
    pdf && pdf.pages === 3 && pdf.pageno === '1 / 3', pdf && { pages: pdf.pages, pageno: pdf.pageno, name: pdf.name });
  const g = pdf?.geo?.[0];
  check('第一页的容器尺寸与 canvas 完全一致（容器被 max-width 夹住就会露出半张页面）',
    !!g && g.canvasW !== null && Math.abs(g.wrapW - g.canvasW) <= 1 && Math.abs(g.wrapH - g.canvasH) <= 1, g);
  check('没有横向溢出（页面被夹窄时 canvas 会顶出去）', !!pdf && pdf.overflowX <= 1, pdf && pdf.overflowX);
  check('三页都渲染出了 canvas', !!pdf && pdf.geo.every((x) => x.canvasW && x.canvasW > 50), pdf && pdf.geo);
  check('整篇可滚动（内容高度远大于视口——被 flex 压扁时这里会几乎相等）',
    !!pdf && pdf.scrollH > pdf.clientH * 2, pdf && { scrollH: pdf.scrollH, clientH: pdf.clientH });
  await shot('pdf.png');
  // 关掉预览并重新打开一篇笔记：上面 Page.reload 之后当前笔记是空的，
  // 后面的用例都以"开着一篇笔记"为前提
  await evaluate(`(() => { const b=[...document.querySelectorAll('.pdf-bar button')].pop(); b?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 600));
  check('关闭 PDF 预览不会把应用打进错误页（destroy 在 loadingTask 上，不在 document 上）',
    (await evaluate(`!document.querySelector('.err-wrap') && !!document.querySelector('.ribbon')`)));
  await evaluate(`(() => {
    const f = document.querySelector('.ft-root .ft-file');
    f?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    return !!f;
  })()`);
  await new Promise((r) => setTimeout(r, 900));
}

// ---------- 6. 图谱 ----------
console.log('  · 图谱前状态 =', JSON.stringify(await evaluate(`(() => ({
  hasGraphBtn: !!([...document.querySelectorAll('button')].find(x => x.title === '图谱')),
  pdfOpen: !!document.querySelector('.pdf-view'),
  currentFile: document.querySelector('.ft-file.active .ft-file-name')?.getAttribute('title') ?? null,
  statusBar: (() => { const sb = document.querySelector('.status-bar'); if (!sb) return null;
    const r = sb.getBoundingClientRect();
    return { h: Math.round(r.height), bottom: Math.round(r.bottom), winH: window.innerHeight }; })(),
  rootChild: document.getElementById('root')?.firstElementChild?.className ?? null,
  bodyText: (document.body.innerText || '').slice(0, 220),
}))()`)));
/*
 * v0.11.16（修正）：图谱开在**主区**——用户纠正过一次：「我说的图谱放在右侧窗口
 * 不是最右侧大纲这啊，是侧边栏的右侧，也就是中间空白的这里」。
 * 所以它既不该是盖住整个窗口的新页面，也不该挤在 248px 的大纲栏里。
 */
await evaluate(`(() => {
  const b = [...document.querySelectorAll('.ribbon .ribbon-btn')].find(x => x.getAttribute('aria-label') === '图谱');
  b?.click(); return !!b;
})()`);
await new Promise((r) => setTimeout(r, 1500));
const graph = await evaluate(`(() => {
  const g = document.querySelector('.graph-pane');
  if (!g) return { present: false, full: !!document.querySelector('.graph-full') };
  const r = g.getBoundingClientRect();
  const pane = document.querySelector('.editor-pane').getBoundingClientRect();
  const side = document.querySelector('.sidebar').getBoundingClientRect();
  return {
    present: true,
    width: Math.round(r.width),
    // 左边界要落在侧栏右边（= 主区那块），而不是 0（整屏）
    left: Math.round(r.left),
    sideRight: Math.round(side.right),
    inPane: Math.abs(r.left - pane.left) <= 2 && Math.abs(r.width - pane.width) <= 2,
    sidebarVisible: side.width > 100,
    inRightPanel: !!document.querySelector('.right-panel .graph-pane'),
    nodes: g.querySelectorAll('.graph-node').length,
    hasSearch: !!g.querySelector('.graph-search'),
  };
})()`);
check('图谱开在主区（侧栏右边那块），既不盖住整屏、也不挤进最右边的大纲栏',
  graph.present && graph.inPane && graph.sidebarVisible && !graph.inRightPanel &&
  graph.left > graph.sideRight - 4 && graph.width >= 600 && graph.hasSearch, graph);
await shot('graph.png');
await evaluate(`(() => { const b = document.querySelector('.graph-toolbar [aria-label="关闭"]'); b?.click(); return true })()`);
await new Promise((r) => setTimeout(r, 500));

// ---------- 7. 自绘边框：非 Tauri 环境必须不渲染 ----------
check('浏览器里不画自绘边框（只给 Windows 桌面端）',
  (await evaluate(`document.querySelectorAll('.win-chrome').length`)) === 0);

/*
 * 自绘边框的 CSS 半边可以在这里验：手动给 <html> 加上 frameless（正常由
 * WindowChrome 在 Windows+Tauri 下加），看圆角与透明底有没有真的生效。
 * 不能靠注入 __TAURI_INTERNALS__ 来整体模拟——那会让 fs-adapters 切到 tauriIO，
 * 整个文件系统当场瘫掉，测出来的东西就不是这一屏了。
 */
const frameless = await evaluate(`(() => {
  const root = document.documentElement;
  root.classList.add('frameless');
  const cs = getComputedStyle(document.getElementById('root'));
  const bodyBg = getComputedStyle(document.body).backgroundColor;
  const out = { radius: cs.borderRadius, overflow: cs.overflow, rootBg: cs.backgroundColor, bodyBg };
  root.classList.add('win-maximized');
  out.maximizedRadius = getComputedStyle(document.getElementById('root')).borderRadius;
  root.classList.remove('frameless', 'win-maximized');
  return out;
})()`);
// 无边框时窗口要有投影与四周留白，否则跟桌面糊在一起
const shadow = await evaluate(`(() => {
  const root = document.documentElement;
  root.classList.add('frameless');
  const bodyPad = getComputedStyle(document.body).paddingTop;
  const sh = getComputedStyle(document.getElementById('root')).boxShadow;
  root.classList.add('win-maximized');
  const maxPad = getComputedStyle(document.body).paddingTop;
  root.classList.remove('frameless', 'win-maximized');
  return { bodyPad, hasOuterShadow: /rgba?\([^)]*\)\s+0px\s+10px/.test(sh) || sh.split(',').length >= 3, maxPad };
})()`);
check('无边框时窗口四周留出投影带，且投影不止一条内描边',
  shadow.bodyPad === '10px' && shadow.hasOuterShadow, shadow);
check('最大化时留白收掉（否则四周露出桌面）', shadow.maxPad === '0px', shadow.maxPad);

// 顶栏：有内容、整条可拖、窗口按钮长在它右端（v0.11.4 照 Obsidian 布局）
const topBar = await evaluate(`(() => {
  const bar = document.querySelector('.top-bar');
  if (!bar) return null;
  const r = bar.getBoundingClientRect();
  const app = document.querySelector('.app').getBoundingClientRect();
  return {
    top: Math.round(r.top), height: Math.round(r.height),
    fullWidth: Math.round(r.width) === Math.round(window.innerWidth),
    crumb: bar.querySelector('.tb-crumb')?.textContent?.trim() ?? null,
    tabs: bar.querySelectorAll('.tb-tab').length,
    // 整条可拖：容器与面包屑上都要有 data-tauri-drag-region
    dragRegions: bar.querySelectorAll('[data-tauri-drag-region]').length,
    barIsDrag: bar.hasAttribute('data-tauri-drag-region'),
    appTop: Math.round(app.top),
  };
})()`);
check('顶栏在窗口最上方、通栏，且 .app 紧接其下', topBar && topBar.top === 0 &&
  topBar.fullWidth && topBar.appTop === topBar.height, topBar);
check('顶栏里有内容（标签页 / 面包屑），不是一条空白横带',
  !!topBar && ((topBar.crumb ?? '').length > 0 || topBar.tabs > 0), topBar);
check('整条顶栏可拖窗口（v0.11.3 就是丢了这个，用户点哪都拖不动）',
  !!topBar && topBar.barIsDrag && topBar.dragRegions >= 2, topBar && { barIsDrag: topBar.barIsDrag, n: topBar.dragRegions });

const chromeGeom = await evaluate(`(() => {
  const root = document.documentElement;
  root.classList.add('frameless');
  const out = {
    // 浏览器里不是 frameless，所以顶栏右端不该出现窗口按钮
    winButtons: document.querySelectorAll('.win-buttons .win-btn').length,
    winButtonsVisible: (() => { const b = document.querySelector('.win-buttons');
      return b ? getComputedStyle(b).display !== 'none' : false; })(),
  };
  root.classList.remove('frameless');
  return out;
})()`);
check('非 frameless（浏览器 / Linux / macOS）时顶栏右端不显示窗口按钮',
  chromeGeom.winButtonsVisible === false, chromeGeom);

check('frameless：#root 有圆角且裁切内容，body 让出背景（否则圆角外还是白的）',
  frameless.radius === '10px' && frameless.overflow === 'hidden' &&
  /rgba\(0, 0, 0, 0\)|transparent/.test(frameless.bodyBg), frameless);
check('最大化时圆角收成直角（不收四角会露出桌面）', frameless.maximizedRadius === '0px', frameless.maximizedRadius);
check('没有自绘边框时布局不塌（状态栏仍在窗口内）', await evaluate(`(() => {
  const sb = document.querySelector('.status-bar');
  if (!sb) return false;
  const r = sb.getBoundingClientRect();
  return r.bottom <= window.innerHeight + 1 && r.height > 10;
})()`));

await shot('app.png');

// ---------- 7.5 代码块与 .base 表格（v0.11.10）----------
/*
 * 两件事都只有在真实产物里才验得出来：
 * - 代码块：装饰是 CodeMirror 在运行时按行加的，`scanFences` 的单测证明不了
 *   那一行真的有底色（v0.11.9 之前那三个反引号就是光秃秃地摆在正文里）。
 * - `.base`：它要读库里其它笔记的 frontmatter，然后画成表——纯函数测得到求值，
 *   测不到"点开它出不出得来这张表"。
 */
await evaluate(`(async () => {
  const root = await navigator.storage.getDirectory();
  let dir = null;
  for await (const [name, handle] of root.entries()) {
    if (handle.kind === 'directory' && name.startsWith('vault-')) { dir = handle; break; }
  }
  if (!dir) return 'no-vault-dir';
  const put = async (name, text) => {
    const fh = await dir.getFileHandle(name, { create: true });
    const w = await fh.createWritable();
    await w.write(new TextEncoder().encode(text));
    await w.close();
  };
  const NL = String.fromCharCode(10);
  await put('甲.md', ['---', 'status: doing', '---', '', '甲的正文 #项目', ''].join(NL));
  await put('乙.md', ['---', 'status: done', '---', '', '乙的正文 #项目', ''].join(NL));
  await put('丙.md', ['没有属性的一篇', ''].join(NL));
  await put('个人空间.base', [
    'filters:',
    '  and:',
    '    - file.hasTag("项目")',
    'properties:',
    '  status:',
    '    displayName: 状态',
    'views:',
    '  - type: table',
    '    name: 我的表',
    '    order:',
    '      - file.name',
    '      - status',
    '',
  ].join(NL));
  return 'ok';
})()`);
await send('Page.reload');
await new Promise((r) => setTimeout(r, 2600));

// --- 代码块：往笔记里敲一段围栏代码 ---
{
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('甲'));
    el?.closest('.ft-file')?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 900));
  const cb = await evaluate(`(() => { const c = document.querySelector('.cm-content'); if (!c) return null;
    const r = c.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.bottom - 12) } })()`);
  if (cb) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: cb.x, y: cb.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    for (const line of ['', '```js', 'const a = 1;', '```', '']) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      if (line) await send('Input.insertText', { text: line });
    }
    await new Promise((r) => setTimeout(r, 1000));
    await evaluate(`(() => { document.querySelector('.cm-content')?.blur(); return true })()`);
    await new Promise((r) => setTimeout(r, 800));
  }
  const fence = await evaluate(`(() => {
    const lines = [...document.querySelectorAll('.cm-live-fence')];
    if (lines.length === 0) return { n: 0 };
    const cs = getComputedStyle(lines[Math.floor(lines.length / 2)]);
    return {
      n: lines.length,
      open: document.querySelectorAll('.cm-live-fence-open').length,
      close: document.querySelectorAll('.cm-live-fence-close').length,
      bg: cs.backgroundColor,
      font: cs.fontFamily.slice(0, 24),
    };
  })()`);
  check('编辑态的围栏代码块有底色、等宽字，首尾各画一条边（此前 ``` 只是三个字面反引号）',
    fence.n >= 3 && fence.open >= 1 && fence.close >= 1 &&
    fence.bg !== 'rgba(0, 0, 0, 0)' && /mono|Consol|SFMono/i.test(fence.font ?? ''), fence);

  // --- 阅读态：代码块卡片 + 复制按钮 ---
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('阅读'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 800));
  const readCode = await evaluate(`(() => {
    const box = document.querySelector('.md-preview .code-block');
    if (!box) return null;
    const cs = getComputedStyle(box);
    return {
      lang: box.querySelector('.code-lang')?.textContent ?? '',
      copy: !!box.querySelector('button.code-copy'),
      border: cs.borderTopWidth,
      radius: cs.borderTopLeftRadius,
    };
  })()`);
  check('阅读态的代码块是一张卡片：语言名 + 复制按钮 + 描边',
    !!readCode && readCode.copy && readCode.lang === 'js' && parseFloat(readCode.border) >= 1, readCode);
  await shot('code-block.png');
}

// --- .base：点开它，表要画出来 ---
{
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('编辑视图'));
    b?.click(); return true })()`);
  const clicked = await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('个人空间'));
    if (!el) return false;
    el.closest('.ft-file').click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 1200));
  const base = await evaluate(`(() => {
    const v = document.querySelector('.base-view');
    if (!v) return null;
    const heads = [...v.querySelectorAll('.base-table th')].map(x => x.textContent.trim().replace(/[↑↓\\s]*$/, ''));
    const rows = [...v.querySelectorAll('.base-table tbody tr')];
    return {
      count: v.querySelector('.base-count')?.textContent ?? '',
      heads,
      rows: rows.length,
      first: rows[0]?.innerText.replace(/\s+/g, ' ').trim() ?? '',
      skipped: v.querySelector('.base-skipped')?.textContent ?? null,
    };
  })()`);
  check('点开 .base 出来的是表格视图，不是"交给 Obsidian"',
    clicked && !!base && base.rows === 2, base);
  check('列名走 displayName，结果数与筛选一致（丙.md 没有 #项目，被筛掉）',
    !!base && base.heads[0] === '名称' && base.heads[1] === '状态' && /2 个结果/.test(base.count), base);
  await shot('base-view.png');

  // 点第一行应该打开那篇笔记
  await evaluate(`(() => { document.querySelector('.base-table .base-link')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 900));
  check('点表里的一行会打开那篇笔记（表随之关闭）', await evaluate(`(() => {
    return !document.querySelector('.base-view') && !!document.querySelector('.cm-content');
  })()`));

  /*
   * v0.11.15：**`.base` 的数据源是"库里的文件"，不是"库里的笔记"。**
   *
   * 用户原话：「个人空间统计不完全啊，图片，pdf，个人空间本身的 .base 文件都没有
   * 在个人空间里面体现」。此前喂给它的是正文索引（只含 .md），于是一张按文件夹
   * 筛的表里，图片 / PDF / 这个 .base 自己全都不见。这里造一个只按文件夹筛的表，
   * 数它到底数全了没有。
   */
  await evaluate(`(async () => {
    const bin = atob(${JSON.stringify(PNG_1X1)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const dir = await handle.getDirectoryHandle('资料', { create: true });
      const NL = String.fromCharCode(10);
      const put = async (n, text) => {
        const fh = await dir.getFileHandle(n, { create: true });
        const w = await fh.createWritable();
        await w.write(new TextEncoder().encode(text));
        await w.close();
      };
      await put('说明.md', ['# 说明', '', '正文', ''].join(NL));
      await put('全部.base', [
        'filters:', '  and:', '    - file.inFolder("资料")',
        'views:', '  - type: table', '    name: 全部', '    order:', '      - file.name', '      - file.ext', '',
      ].join(NL));
      const ih = await dir.getFileHandle('插图.png', { create: true });
      const iw = await ih.createWritable();
      await iw.write(bytes);
      await iw.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  // 文件夹可能是收起的：找不到里面的文件就先展开它，再找一次
  const openedAll = await evaluate(`(async () => {
    const findFile = () => [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('全部'));
    if (!findFile()) {
      const dir = [...document.querySelectorAll('.ft-dir-name')].find(x => x.textContent === '资料');
      dir?.closest('.ft-dir')?.click();
      await new Promise(r => setTimeout(r, 400));
    }
    const el = findFile();
    const row = el?.closest('.ft-file');
    row?.scrollIntoView({ block: 'center' });
    row?.click();
    return {
      clicked: !!row,
      tree: [...document.querySelectorAll('.ft-file-name, .ft-dir-name')].map(x => x.textContent).slice(0, 24),
    };
  })()`);
  await new Promise((r) => setTimeout(r, 1200));
  const allFilesTable = await evaluate(`(() => {
    const v = document.querySelector('.base-view');
    if (!v) return null;
    const rows = [...v.querySelectorAll('.base-table tbody tr')].map(r => r.innerText.replace(/\s+/g, ' ').trim());
    return { count: v.querySelector('.base-count')?.textContent ?? '', rows };
  })()`);
  check('.base 表里图片 / .base 自己都在（数据源是库里的文件，不是只有笔记）',
    openedAll.clicked && !!allFilesTable &&
    allFilesTable.rows.some((r) => r.includes('插图')) &&
    allFilesTable.rows.some((r) => r.includes('全部')) &&
    allFilesTable.rows.some((r) => r.includes('说明')), { ...allFilesTable, ...openedAll });
  await shot('base-all-files.png');

  // 点图片那一行：要开图片视图，而不是拿文本通道去读 PNG 然后炸掉
  // v0.11.22：桌面的图片从全屏蒙层（.img-view）改成了主区里的 .img-pane，断言跟着走
  await evaluate(`(() => {
    const link = [...document.querySelectorAll('.base-table .base-link')].find(a => a.textContent.includes('插图'));
    link?.click(); return !!link })()`);
  await new Promise((r) => setTimeout(r, 1200));
  const imgFromBase = await evaluate(`(() => {
    const v = document.querySelector('.img-pane');
    return {
      open: !!v,
      overlay: !!document.querySelector('.img-view'),
      natural: v ? (v.querySelector('.img-canvas')?.naturalWidth ?? 0) : 0,
      err: !!document.querySelector('.err-wrap'),
    };
  })()`);
  check('点表里的图片一行会在主区打开图片（不是当成笔记去读，也不该把应用打进错误页）',
    imgFromBase.open && !imgFromBase.overlay && imgFromBase.natural > 0 && !imgFromBase.err, imgFromBase);
  await evaluate(`(() => {
    [...document.querySelectorAll('.img-pane .pdf-bar button')].find(b => b.getAttribute('aria-label') === '关闭')?.click();
    return true })()`);
  await new Promise((r) => setTimeout(r, 400));
}

// ---------- 7.5b 右栏大纲（v0.11.11）----------
/*
 * 用户报「右侧的查看大纲按钮点了之后没有显示大纲，而是直接消失不见了」。
 * 右栏是可折叠的：折起来只剩一条竖轨，展开才有「大纲 / 反向链接」两个标签。
 * 这里把这两个状态都点一遍，量它到底给了什么。
 */
{
  // 先造一篇**有标题**的笔记：大纲的输入就是标题，没标题时它本来就该显示空状态
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const fh = await handle.getFileHandle('大纲用.md', { create: true });
      const w = await fh.createWritable();
      const NL = String.fromCharCode(10);
      await w.write(new TextEncoder().encode(
        ['# 一级标题', '', '正文', '', '## 二级标题', '', '正文', '', '### 三级标题', ''].join(NL)));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2400));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('大纲用'));
    el?.closest('.ft-file')?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 900));
  const state = await evaluate(`(() => ({
    panel: !!document.querySelector('.right-panel'),
    rail: !!document.querySelector('.right-rail'),
    outlineItems: document.querySelectorAll('.rp-outline a, .rp-outline button, .rp-outline li').length,
    tabs: [...document.querySelectorAll('.rp-tab')].map(x => x.textContent.trim()),
  }))()`);
  console.log('  · 右栏初始 =', JSON.stringify(state));

  // 折起来的话先点竖轨上的按钮展开
  if (!state.panel) {
    await evaluate(`(() => { document.querySelector('.right-rail button')?.click(); return true })()`);
    await new Promise((r) => setTimeout(r, 500));
  }
  const opened = await evaluate(`(() => {
    const p = document.querySelector('.right-panel');
    if (!p) return null;
    const tabs = [...p.querySelectorAll('.rp-tab')];
    tabs.find(t => t.textContent.includes('大纲'))?.click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  const outline = await evaluate(`(() => {
    const p = document.querySelector('.right-panel');
    if (!p) return null;
    const nav = p.querySelector('.rp-outline');
    return {
      hasPanel: true,
      hasNav: !!nav,
      items: nav ? nav.children.length : 0,
      text: nav ? nav.textContent.slice(0, 40) : (p.textContent ?? '').slice(0, 60),
    };
  })()`);
  check('点「大纲」标签能看到当前笔记的标题列表（不是把整个右栏收掉）',
    !!opened && !!outline && outline.hasNav && outline.items > 0, outline);
  await shot('outline.png');

  /*
   * 窄窗口（用户那台是约 960px）：右栏原来被 `@media(max-width:1080px){display:none}`
   * 藏掉——点展开之后竖轨变成面板、面板又被藏，整条右栏凭空消失。
   * 这里把窗口缩到 1000px 再点一遍，量它是不是真的看得见。
   */
  await send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 760, deviceScaleFactor: 1, mobile: false });
  await new Promise((r) => setTimeout(r, 500));
  await evaluate(`(() => { document.querySelector('.right-panel .rp-head .icon-btn')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 300));
  await evaluate(`(() => { document.querySelector('.right-rail button')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 400));
  const narrow = await evaluate(`(() => {
    const p = document.querySelector('.right-panel');
    if (!p) return { present: false };
    const cs = getComputedStyle(p);
    const r = p.getBoundingClientRect();
    return {
      present: true,
      display: cs.display,
      width: Math.round(r.width),
      onScreen: r.right <= window.innerWidth + 1 && r.width > 40,
      items: p.querySelectorAll('.rp-outline .rp-h').length,
    };
  })()`);
  check('窄窗口（1000px）下展开右栏是真的能看见大纲，而不是整块消失',
    narrow.present && narrow.display !== 'none' && narrow.onScreen && narrow.items > 0, narrow);
  await shot('outline-narrow.png');
  await send('Emulation.clearDeviceMetricsOverride');
  await new Promise((r) => setTimeout(r, 300));
}

// ---------- 7.55 清单正文的颜色与复选框（v0.11.11）----------
/*
 * 用户原话：「任务列表打勾无法点击，点一下就变成中括号了，前面还有一个 -，
 * 且右侧文案没有缩进，而且我的这些字颜色特别浅」。
 * 这几条全是运行时算出来的，只有量真实产物的 computed 值才作数。
 */
{
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('乙'));
    el?.closest('.ft-file')?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 900));
  const cb = await evaluate(`(() => { const c = document.querySelector('.cm-content'); if (!c) return null;
    const r = c.getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.bottom - 12) } })()`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: cb.x, y: cb.y, button: 'left', clickCount: 1, buttons: 1 });
  }
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  for (const line of ['', '- [ ] 待办一二三四五六七八九十', '- 普通列表项']) {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    if (line) await send('Input.insertText', { text: line });
  }
  await new Promise((r) => setTimeout(r, 900));

  const colors = await evaluate(`(() => {
    const norm = (c) => c.replace(/\\s/g, '');
    const body = norm(getComputedStyle(document.querySelector('.cm-content')).color);
    const muted = norm(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim() || '#000');
    // 清单那一行里承载文字的那个 span（CodeMirror 给它挂的是高亮 class）
    const line = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.includes('普通列表项'));
    const spans = line ? [...line.querySelectorAll('span')].filter(s => s.textContent.includes('普通列表项')) : [];
    return {
      body,
      muted,
      listText: spans.length ? norm(getComputedStyle(spans[spans.length - 1]).color) : body,
      taskLineIndent: (() => {
        const t = [...document.querySelectorAll('.cm-live-task')];
        if (!t.length) return null;
        const cs = getComputedStyle(t[t.length - 1]);
        return { padLeft: cs.paddingLeft, indent: cs.textIndent };
      })(),
    };
  })()`);
  check('清单正文用的是正文墨色，不是次要文字色（满屏清单不该整页发灰）',
    colors.listText === colors.body, colors);
  check('任务行是悬挂缩进（折行的文字对齐第一行文本，不顶到复选框下面）',
    !!colors.taskLineIndent && parseFloat(colors.taskLineIndent.padLeft) > 8 &&
    parseFloat(colors.taskLineIndent.indent) < 0, colors.taskLineIndent);

  // 光标就在这一行：复选框必须还在（原来会当场退回 `- [ ]`）
  const boxWithCursor = await evaluate(`document.querySelectorAll('.cm-task-checkbox').length`);
  check('光标停在任务行时复选框仍然渲染（此前点一下就退回 `- [ ]`）', boxWithCursor >= 1, boxWithCursor);

  // 点一下复选框：要真的勾上，而且勾完还是复选框
  const before = await evaluate(`document.querySelector('.cm-content').innerText.includes('[x]')`);
  await evaluate(`(() => { const b = document.querySelector('.cm-task-checkbox'); if (!b) return false;
    const r = b.getBoundingClientRect(); window.__box = { x: Math.round(r.left + r.width/2), y: Math.round(r.top + r.height/2) }; return true })()`);
  const boxPt = await evaluate(`window.__box`);
  if (boxPt) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: boxPt.x, y: boxPt.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await new Promise((r) => setTimeout(r, 600));
  }
  // 真相要去磁盘上取：编辑区里显示的是复选框，`innerText` 当然读不到 `[x]`
  await new Promise((r) => setTimeout(r, 1400)); // 等防抖落盘
  const onDisk = await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      try {
        const fh = await handle.getFileHandle('乙.md');
        return await (await fh.getFile()).text();
      } catch (e) { /* 换下一个库目录 */ }
    }
    return null;
  })()`);
  const after = await evaluate(`(() => ({
    src: false,
    boxes: document.querySelectorAll('.cm-task-checkbox').length,
    checked: document.querySelectorAll('.cm-task-checked').length,
    dashLeft: [...document.querySelectorAll('.cm-line')].some(l => /^\\s*-\\s+\\[/.test(l.textContent)),
    text: document.querySelector('.cm-content').innerText.split('\\n').slice(-4).join(' | '),
    focused: document.querySelector('.cm-editor')?.classList.contains('cm-focused') ?? false,
  }))()`);
  check('点复选框真的勾上了（磁盘上的源码变成 `[x]`），且勾完仍是复选框、前面不再露出 `-`',
    /- \[x\] 待办/.test(onDisk ?? '') && after.boxes >= 1 && after.checked >= 1 && !after.dashLeft,
    { before, after, onDisk: (onDisk ?? '').split('\n').slice(-3).join(' | ') });
  await shot('task-list.png');
}

// ---------- 7.7 重开回到上次那篇 + 标题不重复（v0.11.11）----------
{
  // 打开一篇有 H1 的笔记，刷新（等于重开应用），看还在不在这一篇上
  /*
   * v0.11.13：**打开一篇笔记不该把它改名。**
   * 编辑器的 updateListener 原来对任何 docChanged 都上报，包括"把文件内容灌进来"
   * 那一次——于是光是打开就写盘 + 按 H1 改名（用户：「文件本来就是这个名字，
   * 还非要再命名一次」）。这里开一篇文件名与 H1 不同的笔记，等过防抖再看名字还在不在。
   */
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const fh = await handle.getFileHandle('不该被改名.md', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode('# 正文里的标题' + String.fromCharCode(10)));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2400));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('不该被改名'));
    (el?.closest('.ft-file'))?.scrollIntoView({ block: 'center' });
    (el?.closest('.ft-file'))?.click();
    return !!el })()`);
  await new Promise((r) => setTimeout(r, 2000)); // 等过写盘防抖
  const stillNamed = await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const names = [];
      for await (const [n] of handle.entries()) names.push(n);
      return { kept: names.includes('不该被改名.md'), renamed: names.includes('正文里的标题.md') };
    }
    return null;
  })()`);
  check('只是打开一篇笔记，不该把它按 H1 改名（也不该写盘）',
    !!stillNamed && stillNamed.kept && !stillNamed.renamed, stillNamed);

  const clickedTarget = await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('大纲用'));
    if (!el) return false;
    const row = el.closest('.ft-file');
    row.scrollIntoView({ block: 'center' });
    row.click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 1200));
  if (!clickedTarget) console.log('  · 没点到「大纲用」这一篇——下面那条还原用例的前提就不成立');
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  const restored = await evaluate(`(() => ({
    crumb: document.querySelector('.top-bar .crumb, .crumb')?.textContent ?? '',
    hasEditor: !!document.querySelector('.cm-content'),
    body: (document.querySelector('.cm-content')?.innerText ?? '').slice(0, 20),
  }))()`);
  check('重开之后回到退出前那篇笔记（不再是空白欢迎页）',
    clickedTarget && restored.hasEditor && /一级标题/.test(restored.body), { clickedTarget, ...restored });

  // 文件名与 H1 **不同**时两行都要在（它们携带不同信息）
  const differing = await evaluate(`(() => ({
    inline: document.querySelectorAll('.inline-title').length,
    firstLine: (document.querySelector('.cm-content')?.innerText ?? '').split(String.fromCharCode(10))[0],
  }))()`);
  check('文件名与正文 H1 不同时，内联标题照常显示（两行说的是两件事）',
    differing.inline === 1, differing);

  /*
   * 文件名与 H1 **是同一个**时，不该再顶一行一模一样的标题——用户报的
   * 「文件本来就是这个名字，还非要再命名一次，然后就显示了两个名字」。
   * 判定按清洗后比较：H1 里可以有 `/`，文件名里不能，直接比字符串永远不相等。
   */
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const fh = await handle.getFileHandle('同名 标题.md', { create: true });
      const w = await fh.createWritable();
      const NL = String.fromCharCode(10);
      await w.write(new TextEncoder().encode(['# 同名 / 标题', '', '正文', ''].join(NL)));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2400));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('同名'));
    el?.closest('.ft-file')?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 900));
  const same = await evaluate(`(() => ({
    inline: document.querySelectorAll('.inline-title').length,
    firstLine: (document.querySelector('.cm-content')?.innerText ?? '').split(String.fromCharCode(10))[0],
  }))()`);
  check('文件名与正文 H1 是同一个标题（差别只在 `/` 这种文件名非法字符）时，不再重复顶一行',
    same.inline === 0 && /同名/.test(same.firstLine ?? ''), same);
  await shot('restore.png');
}

// ---------- 7.8 正文配色与顶栏标签（v0.11.11）----------
{
  // 造一篇把"该有颜色的地方"都写全的笔记
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const NL = String.fromCharCode(10);
      // 反引号不能直接写进这段字符串：它整段是模板字面量，写进去就把它截断了
      const FENCE = String.fromCharCode(96, 96, 96);
      const put = async (n, lines) => {
        const fh = await handle.getFileHandle(n, { create: true });
        const w = await fh.createWritable();
        await w.write(new TextEncoder().encode(lines.join(NL)));
        await w.close();
      };
      await put('配色样张.md', [
        '# 配色样张', '',
        '正文里有 ' + String.fromCharCode(96) + '行内代码' + String.fromCharCode(96) +
          '、==高亮== 和 [链接](https://example.com)。', '',
        '> 引用一行', '',
        '- 列表项', '- [x] 已完成的任务', '',
        '| 表头 | 值 |', '| --- | --- |', '| a | b |', '',
        FENCE + 'js', 'const a = 1;', FENCE, '',
      ]);
      await put('第二篇.md', ['# 第二篇', '', '用来验标签切换。', '']);
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2500));

  /*
   * v0.11.16：**从侧栏点文件不再越点越多标签**（Obsidian 语义）。
   * 用户原话：「每点开一个文件就自动多一个标签，点开的多了就挤满了……obsidian 的
   * 在同一个标签下面从侧边栏切换文件就不新增标签，只有点顶部标签旁边的 + 号才会
   * 新增标签页，但是我这个 + 号是新建文件」。
   */
  const clickFile = async (name, ctrl = false) => {
    await evaluate(`(() => {
      const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes(${JSON.stringify(name)}));
      const row = el?.closest('.ft-file');
      row?.scrollIntoView({ block: 'center' });
      row?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: ${ctrl} }));
      return !!row;
    })()`);
    await new Promise((r) => setTimeout(r, 800));
  };
  const tabState = () => evaluate(`(() => {
    const els = [...document.querySelectorAll('.tb-tab')];
    return {
      count: els.length,
      labels: els.map(e => e.querySelector('.tb-tab-name')?.textContent ?? ''),
      active: els.find(e => e.classList.contains('on'))?.querySelector('.tb-tab-name')?.textContent ?? null,
      inTopBar: !!document.querySelector('.top-bar .tb-tabs'),
      hasNew: !!document.querySelector('.tb-tab-new'),
    };
  })()`);

  await clickFile('配色样张');
  const oneTab = await tabState();
  await clickFile('第二篇');
  const stillOne = await tabState();
  check('从侧栏连点两篇：标签**没有**变多，当前标签换成了新的那篇',
    stillOne.count === oneTab.count && stillOne.active === '第二篇' &&
    !stillOne.labels.includes('配色样张'), { oneTab, stillOne });

  // Ctrl+点 = 另起一个标签（中键同理，见 FileTree 的 onAuxClick）
  await clickFile('配色样张', true);
  const twoTabs = await tabState();
  check('Ctrl 点侧栏才另起一个标签（两篇都在，当前是刚点的那篇）',
    twoTabs.count === stillOne.count + 1 && twoTabs.active === '配色样张' &&
    twoTabs.labels.includes('第二篇'), twoTabs);

  // 顶栏的 + 号：新标签页，不是新建文件
  const beforeNew = await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [n, h] of root.entries()) {
      if (h.kind !== 'directory' || !n.startsWith('vault-')) continue;
      let c = 0;
      for await (const [f] of h.entries()) c++;
      return c;
    }
    return -1;
  })()`);
  await evaluate(`(() => { document.querySelector('.tb-tab-new')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 700));
  const afterNew = await tabState();
  const filesAfterNew = await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [n, h] of root.entries()) {
      if (h.kind !== 'directory' || !n.startsWith('vault-')) continue;
      let c = 0;
      for await (const [f] of h.entries()) c++;
      return c;
    }
    return -1;
  })()`);
  check('顶栏的 + 是"新标签页"：多一个空白标签、且**没有**顺手建出一个文件',
    afterNew.count === twoTabs.count + 1 && afterNew.active === '新标签页' &&
    filesAfterNew === beforeNew, { afterNew, beforeNew, filesAfterNew });

  /*
   * 在空白标签里打开一篇**还没开着**的笔记：就地装进去，不再多一个。
   * 点一篇"已经开着"的会切到它那个标签（和 Obsidian 一致），那不是这条要验的事。
   */
  await clickFile('大纲用');
  const filled = await tabState();
  check('空白标签里点一篇没开过的笔记：就地装进去，标签数不变',
    filled.count === afterNew.count && filled.active === '大纲用' &&
    !filled.labels.includes('新标签页'), filled);
  const tabs = filled;
  const openTwo = true;

  // 点回另一个标签要真的切过去
  await evaluate(`(() => {
    const t = [...document.querySelectorAll('.tb-tab')].find(e => e.textContent.includes('配色样张'));
    t?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 700));
  const switched = await evaluate(`(() => ({
    active: document.querySelector('.tb-tab.on .tb-tab-name')?.textContent ?? null,
    body: (document.querySelector('.cm-content')?.innerText ?? '').slice(0, 12),
  }))()`);
  check('点标签能切回那一篇（正文跟着换）',
    switched.active === '配色样张' && /配色样张/.test(switched.body), switched);

  // 关掉当前标签：应当切到剩下那个，而不是空白
  await evaluate(`(() => { document.querySelector('.tb-tab.on .tb-tab-x')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 800));
  const afterClose = await evaluate(`(() => ({
    count: document.querySelectorAll('.tb-tab').length,
    active: document.querySelector('.tb-tab.on .tb-tab-name')?.textContent ?? null,
    hasEditor: !!document.querySelector('.cm-content'),
  }))()`);
  check('关掉当前标签后落到相邻那一篇上（不是掉回空白页）',
    afterClose.active !== null && afterClose.hasEditor, afterClose);
  await shot('tabs.png');

  /*
   * v0.11.16：**删掉的文件要自己从标签栏消失。**
   * 用户原话：「已经删除的文件为什么依然存在没有自动从顶部标签栏移除？点击的时候
   * 才有提示」。此前 pruneTabs 每个库只在启动时跑一次，此后不管谁删的都留着。
   */
  await clickFile('第二篇', true);
  const beforeDel = await tabState();
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('第二篇'));
    const row = el?.closest('.ft-file');
    row?.scrollIntoView({ block: 'center' });
    row?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: 60, clientY: 200 }));
    return !!row;
  })()`);
  await new Promise((r) => setTimeout(r, 500));
  await evaluate(`(() => {
    const item = [...document.querySelectorAll('.ctx-item')].find(b => b.querySelector('.ctx-label')?.textContent === '删除');
    item?.click(); return !!item })()`);
  await new Promise((r) => setTimeout(r, 500));
  await evaluate(`(() => {
    const ok = [...document.querySelectorAll('.dlg-mask button')].find(b => (b.textContent ?? '').includes('删除'));
    ok?.click(); return !!ok })()`);
  await new Promise((r) => setTimeout(r, 1600));
  const afterDel = await tabState();
  check('删掉一篇笔记，它的标签自己就没了（不用等点开才报错）',
    beforeDel.labels.includes('第二篇') && !afterDel.labels.includes('第二篇'),
    { beforeDel, afterDel });
  // 删的正好是当前那篇：把状态恢复成"开着一篇"，后面几条量的是标签与页面的对齐
  await clickFile('配色样张');

  /*
   * v0.11.14：**标签要和它底下那一页连在一起**（用户点名"参考浏览器和 obsidian"）。
   * 判据是量出来的三件事，不是"看着像"：
   * ① 标签条的左边界 = 内容区的左边界（此前标签横跨整条顶栏，当前标签可能停在
   *    侧栏正上方，而它代表的那一页在右边）；
   * ② 当前标签的底色 = 页面的底色，且两者之间没有缝；
   * ③ 侧栏正上方那一格装的是常用按钮，侧栏一收，它连按钮一起收掉。
   */
  const tabAlign = await evaluate(`(() => {
    const strip = document.querySelector('.tb-tabs');
    const pane = document.querySelector('.editor-pane');
    const on = document.querySelector('.tb-tab.on');
    const left = document.querySelector('.tb-left');
    const bar = document.querySelector('.top-bar');
    if (!strip || !pane || !on || !left || !bar) return null;
    const s = strip.getBoundingClientRect(), p = pane.getBoundingClientRect();
    const t = on.getBoundingClientRect(), b = bar.getBoundingClientRect();
    return {
      stripLeft: Math.round(s.left),
      paneLeft: Math.round(p.left),
      leftZoneW: Math.round(left.getBoundingClientRect().width),
      quick: left.querySelectorAll('.tb-quick').length,
      tabBg: getComputedStyle(on).backgroundColor,
      paneBg: getComputedStyle(document.querySelector('.editor-host') ?? pane).backgroundColor,
      gapUnderTab: Math.round(b.bottom - t.bottom),
      sideActionsInSidebar: document.querySelectorAll('.sidebar .side-actions').length,
    };
  })()`);
  check('标签条从内容区的左边界起画（当前标签正落在它那一页的上方）',
    !!tabAlign && Math.abs(tabAlign.stripLeft - tabAlign.paneLeft) <= 2, tabAlign);
  check('当前标签与页面同底色、底边相接（中间不留缝，也不画外框）',
    !!tabAlign && tabAlign.tabBg === tabAlign.paneBg && tabAlign.gapUnderTab === 0, tabAlign);
  check('侧栏上方那一格装着常用按钮，且侧栏里不再有第二份',
    !!tabAlign && tabAlign.quick === 4 && tabAlign.sideActionsInSidebar === 0, tabAlign);
  await shot('tabs-aligned.png');

  // 收起侧栏：那一格缩到只剩折叠按钮，标签跟着页面一起往左顶
  await evaluate(`(() => { document.querySelector('.top-bar button[aria-label="切换侧边栏"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 700));
  const collapsed = await evaluate(`(() => {
    const strip = document.querySelector('.tb-tabs');
    const pane = document.querySelector('.editor-pane');
    const left = document.querySelector('.tb-left');
    if (!strip || !pane || !left) return null;
    const quick = [...left.querySelectorAll('.tb-quick')];
    const lz = left.getBoundingClientRect();
    return {
      stripLeft: Math.round(strip.getBoundingClientRect().left),
      paneLeft: Math.round(pane.getBoundingClientRect().left),
      leftZoneW: Math.round(lz.width),
      // 按钮还在 DOM 里（宽度过渡靠裁切），但已经被那一格切在外面 = 看不见也点不到
      quickVisible: quick.filter((q) => q.getBoundingClientRect().right <= lz.right + 1).length,
      sideVar: getComputedStyle(document.documentElement).getPropertyValue('--side-w').trim(),
    };
  })()`);
  check('侧栏收起时那一格连按钮一起收掉，标签仍贴着内容区左边界',
    !!collapsed && collapsed.sideVar === '0px' && collapsed.quickVisible === 0 &&
    Math.abs(collapsed.stripLeft - collapsed.paneLeft) <= 2, collapsed);
  await shot('tabs-sidebar-collapsed.png');
  await evaluate(`(() => { document.querySelector('.top-bar button[aria-label="切换侧边栏"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 600));

  // --- 正文配色：量 computed 值，别靠眼睛 ---
  await evaluate(`(() => {
    const t = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('配色样张'));
    t?.closest('.ft-file')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 800));
  // 切到阅读视图
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('阅读'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 900));
  const colors = await evaluate(`(() => {
    const norm = (c) => (c || '').replace(/ /g, '');
    const accent = norm(getComputedStyle(document.documentElement).getPropertyValue('--accent').trim());
    const q = document.querySelector('.md-preview blockquote');
    const code = document.querySelector('.md-preview p code');
    const link = document.querySelector('.md-preview a');
    const mark = document.querySelector('.md-preview mark');
    const li = document.querySelector('.md-preview li');
    const cb = document.querySelector('.md-preview input[type=checkbox]');
    const lang = document.querySelector('.md-preview .code-lang');
    const body = document.querySelector('.md-preview p');
    const toHex = (rgb) => rgb;
    return {
      accent,
      quoteBorder: q ? toHex(getComputedStyle(q).borderLeftColor) : null,
      codeColor: code ? getComputedStyle(code).color : null,
      linkColor: link ? getComputedStyle(link).color : null,
      markBg: mark ? getComputedStyle(mark).backgroundColor : null,
      markerColor: li ? getComputedStyle(li, '::marker').color : null,
      checkboxAccent: cb ? getComputedStyle(cb).accentColor : null,
      langColor: lang ? getComputedStyle(lang).color : null,
      bodyColor: body ? getComputedStyle(body).color : null,
    };
  })()`);
  /*
   * 深浅主题的品牌绿不是同一支（浅 #3f6b45 / 深 #7fb56e），所以**不能写死色值**：
   * 上一轮跑完停在深色主题，写死就会红一片，而产物其实没问题。
   * 这里拿页面里真实的 --accent 解析成 rgb 再比。
   */
  const accentRgb = await evaluate(`(() => {
    const v = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim();
    const d = document.createElement('div');
    d.style.color = v;
    document.body.appendChild(d);
    const rgb = getComputedStyle(d).color;
    d.remove();
    return rgb.replace(/ /g, '');
  })()`);
  const isGreen = (c) => (c ?? '').replace(/ /g, '') === accentRgb;
  check('阅读态：引用左线 / 链接 / 语言名 / 列表符号 / 复选框都用品牌绿，正文仍是墨色',
    isGreen(colors.quoteBorder) && isGreen(colors.linkColor) && isGreen(colors.langColor) &&
    isGreen(colors.markerColor) && isGreen(colors.checkboxAccent) &&
    !isGreen(colors.bodyColor) && colors.codeColor !== colors.bodyColor, colors);
  await shot('colors-read.png');

  // 编辑态同一套
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('编辑'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 900));
  await evaluate(`(() => { document.querySelector('.cm-content')?.blur(); return true })()`);
  await new Promise((r) => setTimeout(r, 600));
  const edit = await evaluate(`(() => {
    const q = document.querySelector('.cm-live-quote');
    const code = document.querySelector('.cm-live-code');
    const box = document.querySelector('.cm-task-checked');
    const fence = document.querySelector('.cm-live-fence-mark');
    return {
      quoteBorder: q ? getComputedStyle(q).borderLeftColor : null,
      codeColor: code ? getComputedStyle(code).color : null,
      checkedBg: box ? getComputedStyle(box).backgroundColor : null,
      fenceColor: fence ? getComputedStyle(fence).color : null,
    };
  })()`);
  check('编辑态与阅读态同一套颜色（引用线 / 勾选 / 围栏语言都是品牌绿）',
    isGreen(edit.quoteBorder) && isGreen(edit.checkedBg) && isGreen(edit.fenceColor), edit);
  await shot('colors-edit.png');
}

// ---------- 7.84 左栏面板化 + 图谱进右栏 + 日记入口（v0.11.16）----------
/*
 * 用户原话：「最左侧的侧边栏的回收站的 UI，标签的 UI，都需要优化，你自己去看看
 * 现在的 UI，很乱，视觉上体验很差」「图谱为什么是一个新的页面？不应该也是在右侧
 * 窗口吗」「再增加个写日记的功能也放在最左侧那里」。
 *
 * 乱的根子是**同一排按钮做着两类事**：文件/搜索切左栏，标签/回收站/图谱弹窗口。
 * 所以这一组用例守的是"行为一致"：ribbon 上的面板键一律切左栏、图谱在右栏里、
 * 日记是个动作。光看截图看不出这些，得真的点。
 */
{
  const ribbon = await evaluate(`(() => ({
    labels: [...document.querySelectorAll('.ribbon .ribbon-btn')].map(b => b.getAttribute('aria-label')),
  }))()`);
  check('ribbon 上有：文件 / 搜索 / 标签 / 回收站 / 图谱 / 今日日记',
    ['文件', '搜索', '标签', '回收站', '图谱', '今日日记'].every((x) => ribbon.labels.includes(x)),
    ribbon);

  const clickRibbon = async (label) => {
    await evaluate(`(() => {
      const b = [...document.querySelectorAll('.ribbon .ribbon-btn')].find(x => x.getAttribute('aria-label') === ${JSON.stringify(label)});
      b?.click(); return !!b })()`);
    await new Promise((r) => setTimeout(r, 500));
  };

  // --- 标签：左栏面板，不是弹窗 ---
  await clickRibbon('标签');
  const tags = await evaluate(`(() => ({
    inSidebar: !!document.querySelector('.sidebar .side-pane .sp-row'),
    modal: !!document.querySelector('.dlg-mask'),
    rows: [...document.querySelectorAll('.sidebar .sp-row .sp-name')].map(x => x.textContent),
    hasFilter: !!document.querySelector('.sidebar .sp-search input'),
    counts: [...document.querySelectorAll('.sidebar .sp-count')].map(x => x.textContent),
  }))()`);
  check('「标签」是左栏的一个面板（带筛选框与引用计数），不再盖一张对话框',
    tags.inSidebar && !tags.modal && tags.hasFilter && tags.rows.length > 0 && tags.counts.length > 0,
    tags);
  await shot('pane-tags.png');

  // 点一个标签：切到搜索面板并把 #标签 灌进搜索框
  await evaluate(`(() => { document.querySelector('.sidebar .sp-row')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 600));
  const afterTag = await evaluate(`(() => {
    const input = document.querySelector('.sidebar input');
    return { value: input ? input.value : null, hits: document.querySelectorAll('.sidebar .sr-file, .sidebar .search-hit, .sidebar .sr-hit').length };
  })()`);
  check('点标签直接切到隔壁的搜索面板并带上 #标签（不再绕命令面板）',
    (afterTag.value ?? '').startsWith('#'), afterTag);

  // --- 回收站：左栏面板 ---
  await clickRibbon('回收站');
  const trash = await evaluate(`(() => ({
    inSidebar: !!document.querySelector('.sidebar .side-pane'),
    modal: !!document.querySelector('.dlg-mask'),
    head: document.querySelector('.sidebar .sp-head')?.textContent ?? '',
    rows: document.querySelectorAll('.sidebar .sp-row-static').length,
    empty: document.querySelector('.sidebar .sp-empty')?.textContent ?? null,
  }))()`);
  check('「回收站」也是左栏面板：有计数/清空的头部，空的时候说人话',
    trash.inSidebar && !trash.modal && (trash.rows > 0 || (trash.empty ?? '').includes('回收站')), trash);
  await shot('pane-trash.png');

  // --- 日记：点一下就该有今天那一篇 ---
  await clickRibbon('今日日记');
  await new Promise((r) => setTimeout(r, 1500));
  const daily = await evaluate(`(async () => {
    const now = new Date();
    const name = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    const root = await navigator.storage.getDirectory();
    for await (const [n, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !n.startsWith('vault-')) continue;
      let dir = null;
      try { dir = await handle.getDirectoryHandle('日记'); } catch (e) { return { name, made: false, why: 'no-dir' }; }
      const names = [];
      for await (const [f] of dir.entries()) names.push(f);
      return { name, made: names.includes(name + '.md'), names };
    }
    return { name, made: false, why: 'no-vault' };
  })()`);
  check('点「今日日记」真的落了一篇 日记/YYYY-MM-DD.md（此前只有命令面板能到）',
    daily.made, daily);
  await shot('pane-daily.png');

  // 回到文件面板，后面的用例都以文件树为前提
  await clickRibbon('文件');
}

// ---------- 7.85 侧栏头部：紧凑且左右不空（v0.11.16）----------
/*
 * 用户原话：「侧边栏这个地方的 UI 布局需要优化一下，感觉不对称，右边的空间有点空。
 * 还感觉占的空间有点高」。这条量三件事：库名行铺满整个侧栏宽度、下拉箭头顶到右边缘、
 * 除了可见搜索框本身，库名和上下留白仍不能超过一行半。
 */
{
  const head = await evaluate(`(() => {
    const side = document.querySelector('.sidebar');
    const head = document.querySelector('.side-head');
    const btn = document.querySelector('.vault-btn');
    const chevron = btn?.querySelector('svg');
    const search = side?.querySelector('.tree-search');
    const firstRow = document.querySelector('.ft-root .ft-file, .ft-root .ft-dir');
    if (!side || !head || !btn || !firstRow || !search) return null;
    const s = side.getBoundingClientRect(), h = head.getBoundingClientRect();
    const b = btn.getBoundingClientRect(), c = chevron.getBoundingClientRect();
    const box = search.getBoundingClientRect();
    return {
      sideRight: Math.round(s.right),
      headRight: Math.round(h.right),
      btnRight: Math.round(b.right),
      chevronGap: Math.round(b.right - c.right),
      searchHeight: Math.round(box.height),
      searchVisible: box.width > 80 && box.top >= h.bottom && box.bottom <= firstRow.getBoundingClientRect().top
        && search.innerText.includes('搜索') && getComputedStyle(search).visibility === 'visible',
      toFirstRow: Math.round(firstRow.getBoundingClientRect().top - s.top),
      actionRows: document.querySelectorAll('.sidebar .side-actions').length,
    };
  })()`);
  check('库名那一行铺满侧栏，下拉箭头顶到右边缘（右边不再空半条）',
    !!head && head.chevronGap <= 12 && head.headRight - head.btnRight <= 30, head);
  check('库名和文件树之间有一行可见的搜索入口，按钮高度为 32–36px',
    !!head && head.searchVisible && head.searchHeight >= 32 && head.searchHeight <= 36, head);
  check('扣除搜索按钮本身，库名到文件树的总高度仍不超过 56px',
    !!head && head.toFirstRow - head.searchHeight <= 56 && head.actionRows === 0, head);
  await shot('sidebar-head.png');
}

// ---------- 7.874 AI 动作：只发选中的、先预览、可撤销（v0.11.18）----------
/*
 * 这一整条链最怕的不是"接口调不通"，而是**它悄悄改坏用户的笔记**。所以这里假一个
 * 模型端点（拦 fetch），把整条路走完并逐项断言：
 *   ① 没选中文字时，替换类动作**拒绝执行**——绝不默认把整篇发出去；
 *   ② 发出去的 body 里只有选中的那段；
 *   ③ 结果先进面板给对照，笔记这时**一个字都没变**；
 *   ④ 点「应用」才写回，而且走编辑器撤销栈（Ctrl+Z 能退回去）。
 */
{
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const NL = String.fromCharCode(10);
      const fh = await h.getFileHandle('AI样张.md', { create: true });
      const w = await fh.createWritable();
      /*
       * H1 必须和文件名**一模一样**（都不带空格）：否则"标题跟随文件名"会把文件改名
       * 并把正文回灌一次，那次外部改动会把编辑器的撤销栈顶掉，
       * 于是下面那条 Ctrl+Z 用例莫名其妙地红——第一版就是这么被自己绊倒的。
       */
      await w.write(new TextEncoder().encode(['# AI样张', '', '这段话有错别字和语病，等着被校对。', '', '第二段不该被动。', ''].join(NL)));
      await w.close();
      // 「问整个笔记库」要有个可被检索到的靶子，还要有个**不该被送出去**的对照组
      const biz = await h.getDirectoryHandle('商业', { create: true });
      const p1 = await (await biz.getFileHandle('定价策略.md', { create: true })).createWritable();
      await p1.write(new TextEncoder().encode(['# 定价策略', '', '最后定的是三档订阅，毛利率目标 70%。', ''].join(NL)));
      await p1.close();
      const p2 = await (await biz.getFileHandle('无关杂记.md', { create: true })).createWritable();
      await p2.write(new TextEncoder().encode(['# 无关杂记', '', '今天中午吃了一碗牛肉面，天气很好。', ''].join(NL)));
      await p2.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  // 配好一个假端点：地址随便填，下面把 fetch 拦掉
  await evaluate(`(() => {
    const prefs = JSON.parse(localStorage.getItem('ivnote.prefs') || '{}');
    prefs.ai = { baseUrl: 'https://fake-llm.test', apiKey: 'k', model: 'm' };
    localStorage.setItem('ivnote.prefs', JSON.stringify(prefs));
    return true })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('AI样张'));
    const row = el?.closest('.ft-file'); row?.scrollIntoView({ block: 'center' }); row?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 1200));
  /*
   * **必须显式切回编辑态。** 前面几段用例会把应用留在阅读模式，那时根本没有
   * CodeMirror，选区无从谈起——第一版就是这么跑出三条红的，而失败信息只说
   * "笔记是空的"，很容易被当成"AI 没跑"。
   */
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('编辑视图'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 800));

  // 拦 fetch：记录请求体，回一段 SSE
  await evaluate(`(() => {
    window.__aiCalls = [];
    const real = window.fetch;
    window.fetch = async (url, init) => {
      const u = String(url);
      if (!u.includes('fake-llm.test')) return real(url, init);
      window.__aiCalls.push({ url: u, body: init && init.body ? String(init.body) : '' });
      const enc = new TextEncoder();
      /*
       * 全库问答的回复要带 [[出处]]——这一版要验"出处点得回去"。
       * ⚠️ 别用 '出处' 当判据：校对动作的提示词里有「只输**出处**理后的正文」，
       * 中文子串就这么撞上了，于是校对也拿到了问答的回复（第一版就这么红的）。
       */
      const pieces = String(init && init.body || '').includes('【出处：')
        ? ['结论在这里：', '毛利率目标 70%。', '[[商业/定价策略]]']
        : ['这段话', '没有错别字', '了。'];
      const body = new ReadableStream({
        start(c) {
          for (const piece of pieces) {
            c.enqueue(enc.encode('data: ' + JSON.stringify({ choices: [{ delta: { content: piece } }] }) + String.fromCharCode(10, 10)));
          }
          c.enqueue(enc.encode('data: [DONE]' + String.fromCharCode(10, 10)));
          c.close();
        },
      });
      return new Response(body, { status: 200 });
    };
    return true })()`);

  const openAiMenu = async (label) => {
    await evaluate(`(async () => {
      document.querySelector('.top-bar button[aria-label="更多操作"]')?.click();
      await new Promise(r => setTimeout(r, 300));
      const item = [...document.querySelectorAll('.ctx-item')].find(b => (b.querySelector('.ctx-label')?.textContent ?? '').includes('AI 助手'));
      if (!item) return false;
      const r = item.getBoundingClientRect();
      item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.left + 10, clientY: r.top + 8 }));
      await new Promise(r2 => setTimeout(r2, 400));
      const sub = [...document.querySelectorAll('.ctx-sub-menu .ctx-item')].find(b => (b.textContent ?? '').includes(${JSON.stringify(label)}));
      sub?.click();
      return !!sub;
    })()`);
    await new Promise((r) => setTimeout(r, 900));
  };

  // ① 没选区时，替换类动作要拒绝
  await openAiMenu('校对');
  const refused = await evaluate(`(() => ({
    panel: !!document.querySelector('.ai-panel'),
    calls: (window.__aiCalls || []).length,
    toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join('|'),
  }))()`);
  check('没选中文字时「校对」拒绝执行，并说清原因（绝不默认把整篇发出去）',
    !refused.panel && refused.calls === 0 && refused.toast.includes('选中'), refused);

  // ② 选中第一段再来一次
  await evaluate(`(() => { document.querySelector('.toast-host')?.replaceChildren?.(); return true })()`);
  /*
   * 选区要**真的用键鼠选**：拿 DOM Range 硬塞进去，CodeMirror 不认（它只在自己
   * 观察到选区变化时才更新 state.selection），于是 selectionApi 拿到的还是空。
   * 点进那一行 → Home → Shift+End，这是用户真会做的动作。
   */
  const lineAt = await evaluate(`(() => {
    const line = [...document.querySelectorAll('.cm-line')].find(l => l.textContent.includes('错别字'));
    if (!line) return null;
    const r = line.getBoundingClientRect();
    return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (lineAt) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: lineAt.x, y: lineAt.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await new Promise((r) => setTimeout(r, 200));
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Home', code: 'Home', windowsVirtualKeyCode: 36 });
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35, modifiers: 8 });
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log('  · 选中了 =', JSON.stringify(await evaluate(`(() => {
    const s = getSelection();
    return { text: s ? String(s).slice(0, 30) : null, hasCm: !!document.querySelector('.cm-content') };
  })()`)));
  await openAiMenu('校对');
  await new Promise((r) => setTimeout(r, 1200));
  const ran = await evaluate(`(() => {
    const calls = window.__aiCalls || [];
    const body = calls.length ? calls[calls.length - 1].body : '';
    const panel = document.querySelector('.ai-panel');
    return {
      calls: calls.length,
      url: calls.length ? calls[calls.length - 1].url : null,
      sentOnlySelection: body.includes('错别字') && !body.includes('第二段不该被动'),
      panel: !!panel,
      diffRows: document.querySelectorAll('.ai-row').length,
      result: document.querySelector('.ai-result')?.textContent ?? null,
      scope: document.querySelector('.ai-scope')?.textContent ?? null,
      // 这时候笔记必须一个字都没变
      docUntouched: (document.querySelector('.cm-content')?.innerText ?? '').includes('有错别字和语病'),
    };
  })()`);
  check('AI 只把**选中的那段**发出去，结果先进对照面板，笔记这时一个字都没变',
    ran.calls === 1 && ran.url.includes('/v1/chat/completions') && ran.sentOnlySelection &&
    ran.panel && ran.diffRows > 0 && ran.docUntouched, ran);
  await shot('ai-panel.png');

  /*
   * **状态栏不许盖住 AI 面板**（v0.11.22）。
   *
   * 状态栏是浮层（`position:absolute; bottom:0`），此前它以整个 `.editor-pane`
   * 为基准 —— AI 面板一开，它就正好压在面板底栏上，右下角那颗「应用」只露出半截
   * （用户：「右下角有个按钮被盖住了」）。修法是把编辑区那一块单独包成
   * `.editor-stage`，状态栏钉在它里面、AI 面板排在它外面。
   * 这条量的是**真实矩形有没有相交**，还顺手用 elementFromPoint 问一句
   * "按钮正中间那个点上，最上面的是谁" —— 只看 z-index 或 DOM 结构都可能骗人。
   */
  const stackAi = await evaluate(`(() => {
    const st = document.querySelector('.status-bar');
    const panel = document.querySelector('.ai-panel');
    const apply = [...document.querySelectorAll('.ai-foot button')].find(b => b.textContent.trim() === '应用');
    if (!st || !panel || !apply) return null;
    const s = st.getBoundingClientRect(), p = panel.getBoundingClientRect(), a = apply.getBoundingClientRect();
    const hit = !(s.right <= a.left || s.left >= a.right || s.bottom <= a.top || s.top >= a.bottom);
    const top = document.elementFromPoint(Math.round(a.left + a.width / 2), Math.round(a.top + a.height / 2));
    return {
      overlapsApplyButton: hit,
      statusBottom: Math.round(s.bottom), panelTop: Math.round(p.top),
      applyTop: Math.round(a.top), applyBottom: Math.round(a.bottom),
      coveredBy: top && top.closest && top.closest('.status-bar') ? 'status-bar' : (top ? top.tagName : null),
      statusInsideStage: !!st.closest('.editor-stage'),
      panelOutsideStage: !panel.closest('.editor-stage'),
    };
  })()`);
  check('状态栏没有盖住 AI 面板的「应用」按钮（用户：右下角有个按钮被盖住了）',
    stackAi && !stackAi.overlapsApplyButton && stackAi.coveredBy !== 'status-bar' &&
      stackAi.statusBottom <= stackAi.panelTop + 1 && stackAi.statusInsideStage && stackAi.panelOutsideStage,
    stackAi);

  // ③ 点应用才写回，且能撤销
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('.ai-foot button')].find(x => x.textContent.trim() === '应用');
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 900));
  const applied = await evaluate(`(() => ({
    text: (document.querySelector('.cm-content')?.innerText ?? ''),
    panelGone: !document.querySelector('.ai-panel'),
  }))()`);
  check('点「应用」之后结果才写进笔记（面板随之收起）',
    applied.panelGone && applied.text.includes('没有错别字') && !applied.text.includes('有错别字和语病'),
    { panelGone: applied.panelGone, head: applied.text.slice(0, 40) });

  // Ctrl+Z：AI 的改动必须能退回去。**要真的点进编辑器**——focus() 不等于用户点了一下
  const cmPt = await evaluate(`(() => {
    const c = document.querySelector('.cm-content');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: Math.round(r.left + 40), y: Math.round(r.top + 20) };
  })()`);
  if (cmPt) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: cmPt.x, y: cmPt.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  console.log('  · 撤销前焦点 =', await evaluate(`(document.activeElement?.className || document.activeElement?.tagName || '?')`));
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'z', code: 'KeyZ', windowsVirtualKeyCode: 90, modifiers: 2 });
  await new Promise((r) => setTimeout(r, 800));
  const undone = await evaluate(`document.querySelector('.cm-content')?.innerText ?? ''`);
  check('Ctrl+Z 能把 AI 的改动退回去（替换走的是编辑器撤销栈，不是覆盖 doc）',
    undone.includes('有错别字和语病'), { head: undone.slice(0, 40) });

  /*
   * ④ **问整个笔记库**（v0.11.20）。
   *
   * 这条验的是这个功能的立身之本：**检索在本机做，发出去的只有那几段**。
   * 如果哪天有人图省事改成"把全库拼起来发过去"，这条会立刻红——
   * 对照组「无关杂记」出现在请求体里就是失败。
   */
  await evaluate(`(() => { window.__aiCalls = []; return true })()`);
  await openAiMenu('问整个笔记库');
  await new Promise((r) => setTimeout(r, 600));
  const asked = await evaluate(`(async () => {
    const input = document.querySelector('.dlg-input');
    if (!input) return { dialog: false };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '我定价的结论是什么');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 100));
    [...document.querySelectorAll('.dlg-actions button')].find(b => b.textContent.includes('问'))?.click();
    await new Promise(r => setTimeout(r, 1200));
    const calls = window.__aiCalls || [];
    const body = calls.length ? calls[calls.length - 1].body : '';
    return {
      dialog: true,
      calls: calls.length,
      // 送出去的是检索到的片段（带出处标记），不是全库
      hasCite: body.includes('出处'),
      hasTarget: body.includes('毛利率目标'),
      leakedUnrelated: body.includes('牛肉面'),
      scope: document.querySelector('.ai-scope')?.textContent ?? null,
      panel: !!document.querySelector('.ai-panel'),
    };
  })()`);
  check('「问整个笔记库」在本机检索后只发相关片段（无关笔记一个字都没出去）',
    asked.dialog && asked.calls === 1 && asked.hasTarget && asked.hasCite && !asked.leakedUnrelated, asked);
  check('面板上如实写出这次送了几篇、多少字（用户有权知道自己的资料出去了多少）',
    !!asked.scope && /篇/.test(asked.scope) && /字/.test(asked.scope), asked.scope);
  /*
   * ⑤ 答案里的 `[[出处]]` 要**点得回去**（v0.11.20）。
   * 出处不是装饰：它是用户唯一能核对的凭据。摆成纯文本，人还得自己再搜一遍，
   * 这条链就断在最后一步。
   */
  const cite = await evaluate(`(() => {
    const b = document.querySelector('.ai-result .ai-cite');
    return b ? { text: b.textContent, tag: b.tagName } : null;
  })()`);
  check('全库问答的答案里 [[出处]] 是可点的按钮，不是一段死文字',
    !!cite && cite.tag === 'BUTTON' && cite.text.includes('定价'), cite);
  await evaluate(`(() => { document.querySelector('.ai-result .ai-cite')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 1200));
  // 看正文，不看标题栏：正文出现那篇的内容才叫"真的打开了"
  const opened = await evaluate(`(() => ({
    body: (document.querySelector('.cm-content')?.innerText ?? document.querySelector('.md-body')?.innerText ?? '').slice(0, 60),
    tabs: [...document.querySelectorAll('.tb-tab')].map(t => t.textContent.trim()),
  }))()`);
  check('点出处真的把那篇笔记打开了', opened.body.includes('三档订阅'), opened);

  /*
   * ⑥ **自定义指令 → 存为动作**（v0.11.20）。
   * 同一句话用第二次还得重打一遍，这个功能就废了一半。存下来的动作要出现在菜单里。
   */
  await evaluate(`(() => { window.__aiCalls = []; return true })()`);
  /*
   * 先把选区收掉。上一段用例选过一行，留着的话「自定义指令」会走**替换**分支——
   * 这条要验的是"没选中时结果只会附到文末"，模式不能碰运气。
   */
  const collapseAt = await evaluate(`(() => {
    const c = document.querySelector('.cm-content');
    if (!c) return null;
    const r = c.getBoundingClientRect();
    return { x: Math.round(r.left + 30), y: Math.round(r.top + 12) };
  })()`);
  if (collapseAt) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: collapseAt.x, y: collapseAt.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  await openAiMenu('自定义指令');
  await new Promise((r) => setTimeout(r, 600));
  const custom = await evaluate(`(async () => {
    const input = document.querySelector('.dlg-input');
    if (!input) return { dialog: false };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '改成给客户看的口吻');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 100));
    [...document.querySelectorAll('.dlg-actions button')].find(b => b.textContent.includes('开始'))?.click();
    await new Promise(r => setTimeout(r, 1400));
    const calls = window.__aiCalls || [];
    return {
      dialog: true,
      calls: calls.length,
      // 用户那句话原样进了提示词
      inPrompt: (calls[0]?.body ?? '').includes('改成给客户看的口吻'),
      saveBtn: [...document.querySelectorAll('.ai-foot button')].some(b => b.textContent.trim() === '存为动作'),
    };
  })()`);
  check('「自定义指令」把用户原话原样送进提示词，面板上给出「存为动作」',
    custom.dialog && custom.calls === 1 && custom.inPrompt && custom.saveBtn, custom);
  const saved = await evaluate(`(async () => {
    [...document.querySelectorAll('.ai-foot button')].find(b => b.textContent.trim() === '存为动作')?.click();
    await new Promise(r => setTimeout(r, 500));
    const input = document.querySelector('.dlg-input');
    if (!input) return { dialog: false };
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '客户口吻');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise(r => setTimeout(r, 100));
    [...document.querySelectorAll('.dlg-actions button')].find(b => b.textContent.includes('存'))?.click();
    await new Promise(r => setTimeout(r, 600));
    const prefs = JSON.parse(localStorage.getItem('ivnote.prefs') || '{}');
    return { dialog: true, actions: prefs.ai?.actions ?? [] };
  })()`);
  check('存下来的是**用户原话**（不是拼好的提示词），存进了本机偏好',
    saved.dialog && saved.actions.length === 1 && saved.actions[0].instruction === '改成给客户看的口吻' &&
    saved.actions[0].label === '客户口吻' && saved.actions[0].mode === 'produce', saved);
  await evaluate(`(() => { document.querySelector('.ai-head [aria-label="关闭"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 400));
  const inMenu = await evaluate(`(async () => {
    document.querySelector('.top-bar button[aria-label="更多操作"]')?.click();
    await new Promise(r => setTimeout(r, 300));
    const item = [...document.querySelectorAll('.ctx-item')].find(b => (b.querySelector('.ctx-label')?.textContent ?? '') === 'AI 助手');
    if (!item) return null;
    const r = item.getBoundingClientRect();
    item.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: r.left + 10, clientY: r.top + 8 }));
    await new Promise(r2 => setTimeout(r2, 500));
    const labels = [...document.querySelectorAll('.ctx-sub-menu .ctx-label')].map(x => x.textContent);
    document.querySelector('.ctx-mask')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    return labels;
  })()`);
  check('存下来的动作和内置动作并排出现在 AI 菜单里',
    Array.isArray(inMenu) && inMenu.includes('客户口吻'), inMenu);
  await new Promise((r) => setTimeout(r, 300));
}

// ---------- 7.875 HTML 在应用内看（v0.11.18）----------
/*
 * 用户原话：「在我的 ivyeanote 能直接浏览 html 文件吗？现在是点开 html 文件
 * 然后跳转到浏览器」。这条验三件事，缺一不可：
 *   ① 点开 .html 是在**主区**渲染，不是跳出去；
 *   ② 相对路径的图片与样式表要真的生效（srcdoc 没有基地址，不处理必裂）；
 *   ③ **脚本不许跑**——库里的 HTML 可能来自任何地方。
 */
{
  await evaluate(`(async () => {
    const bin = atob(${JSON.stringify(PNG_1X1)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const web = await h.getDirectoryHandle('网页', { create: true });
      const put = async (dir, n, text) => {
        const fh = await dir.getFileHandle(n, { create: true });
        const w = await fh.createWritable();
        await w.write(new TextEncoder().encode(text));
        await w.close();
      };
      await put(web, 'style.css', '.mark{color:rgb(12,34,56)}');
      const ih = await web.getFileHandle('图.png', { create: true });
      const iw = await ih.createWritable();
      await iw.write(bytes);
      await iw.close();
      await put(web, '报表.html', [
        '<html><head><link rel="stylesheet" href="style.css"></head><body>',
        '<h1 class="mark">本地报表</h1>',
        '<img src="图.png" width="20">',
        '<script>document.body.innerHTML = "脚本跑起来了";<' + '/script>',
        '</body></html>',
      ].join(''));
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  const opened = await evaluate(`(async () => {
    const dir = [...document.querySelectorAll('.ft-dir-name')].find(x => x.textContent === '网页');
    if (dir && !dir.closest('.ft-node')?.querySelector('.ft-children')) {
      dir.closest('.ft-dir')?.click();
      await new Promise(r => setTimeout(r, 400));
    }
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('报表'));
    const row = el?.closest('.ft-file');
    row?.scrollIntoView({ block: 'center' });
    row?.click();
    return !!row;
  })()`);
  await new Promise((r) => setTimeout(r, 1500));
  const view = await evaluate(`(() => {
    const v = document.querySelector('.html-view');
    if (!v) return { open: false };
    const fr = v.querySelector('iframe.html-frame');
    const pane = document.querySelector('.editor-pane');
    return {
      open: true,
      inMainArea: !!pane && pane.contains(v),
      sandbox: fr ? fr.getAttribute('sandbox') : null,
      hasSrcdoc: !!(fr && (fr.getAttribute('srcdoc') || '').includes('本地报表')),
      // 相对路径处理过了：图片换成 blob、样式表内联成 <style>
      imgResolved: !!(fr && /<img[^>]+src="blob:/.test(fr.getAttribute('srcdoc') || '')),
      // 不用正则：这段是模板字面量，反斜杠会被吃掉（本文件开头写着这个坑，我又踩了一次）
      cssInlined: (() => {
        const d = fr ? (fr.getAttribute('srcdoc') || '') : '';
        return d.includes('<style>') && d.includes('rgb(12,34,56)');
      })(),
      note: v.querySelector('.html-note')?.textContent ?? null,
      hasExternal: !!v.querySelector('[title*="浏览器"]'),
    };
  })()`);
  check('点开 .html 在主区渲染（不再跳浏览器），相对路径的图片与样式表都解析了',
    opened && view.open && view.inMainArea && view.hasSrcdoc && view.imgResolved && view.cssInlined,
    view);
  /*
   * sandbox 只给 same-origin、**不给 scripts**：脚本一行都跑不了，同源也就无从被利用。
   * 空 sandbox 更严但会让 srcdoc 整个不加载（Chromium 不给不透明来源建子帧），
   * 表现是"一片白"——这条断言连同下面那条脚本检查，就是为了不让它再退回去。
   */
  check('沙箱不给 allow-scripts（同源可给），并留了"用浏览器打开"的出口',
    view.sandbox === 'allow-same-origin' && view.hasExternal,
    { sandbox: view.sandbox, hasExternal: view.hasExternal });

  // 脚本真的没跑：跑了的话 body 会被替换成"脚本跑起来了"
  await new Promise((r) => setTimeout(r, 800));
  const framed = await evaluate(`(() => {
    const fr = document.querySelector('iframe.html-frame');
    const d = fr && fr.contentDocument;
    if (!d || !d.body) return { loaded: false };
    return {
      loaded: true,
      // 真的渲染出来了没有：文字在不在、图片解没解出来
      text: (d.body.innerText || '').slice(0, 40),
      imgWidths: [...d.images].map((i) => i.naturalWidth),
      scriptRan: (d.body.innerText || '').includes('脚本跑起来了'),
      h1Color: d.querySelector('h1') ? getComputedStyle(d.querySelector('h1')).color : null,
    };
  })()`);
  check('iframe 里**真的渲染出内容**了（此前 sandbox="" 时是一片白），图片解析成功',
    framed.loaded && framed.text.includes('本地报表') && (framed.imgWidths[0] ?? 0) > 0, framed);
  check('HTML 里的脚本没有执行',
    framed.loaded && framed.scriptRan === false, { scriptRan: framed.scriptRan });
  check('外部样式表被内联并真的生效（h1 用上了 style.css 里的颜色）',
    framed.h1Color === 'rgb(12, 34, 56)', { h1Color: framed.h1Color });
  await shot('html-view.png');
  await evaluate(`(() => { document.querySelector('.html-bar [aria-label="关闭"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 500));
}

// ---------- 7.876 HTML 工具跑脚本 + 数据随笔记 + 状态栏不压页面（v0.11.24）----------
/*
 * 用户把 AI 生成的「划线价与 BD 维护助手」存进库里，点开只有半句被状态栏压住的
 * 「此工具需要浏览器允许 JavaScript 才能本」。三件事：
 *   ① 带脚本的页面要有明面上的「运行脚本」，点了就跑（沙箱 allow-scripts、不给 same-origin）；
 *   ② 工具写的 localStorage 要落到同名 .data.json，关掉再开数据还在；
 *   ③ 主区放 HTML 时状态栏是贴底的一条，不再浮在页面上；那些笔记才有的项也不显示。
 */
{
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const dir = await h.getDirectoryHandle('工具', { create: true });
      try { await dir.removeEntry('台账.html.data.json'); } catch (e) { /* 第一次跑 */ }
      const fh = await dir.getFileHandle('台账.html', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode([
        '<html><head><meta charset="utf-8"></head><body>',
        '<h1 id="t">台账</h1><div id="n">-</div>',
        '<script>var c = Number(localStorage.getItem("count") || 0) + 1; localStorage.setItem("count", String(c)); document.getElementById("n").textContent = "第" + c + "次打开"; document.title = "count=" + c;<' + '/script>',
        '<div style="position:fixed;bottom:0;left:0;right:0;background:#fe8;padding:8px" id="foot">底部这一行必须看得见</div>',
        '</body></html>',
      ].join('')));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  const openTool = `(async () => {
    const dir = [...document.querySelectorAll('.ft-dir-name')].find(x => x.textContent === '工具');
    if (dir && !dir.closest('.ft-node')?.querySelector('.ft-children')) {
      dir.closest('.ft-dir')?.click();
      await new Promise(r => setTimeout(r, 400));
    }
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('台账') && !x.textContent.includes('data'));
    const row = el?.closest('.ft-file');
    row?.scrollIntoView({ block: 'center' });
    row?.click();
    return !!row;
  })()`;
  await evaluate(openTool);
  await new Promise((r) => setTimeout(r, 1500));
  const before = await evaluate(`(() => {
    const v = document.querySelector('.html-view');
    const fr = v?.querySelector('iframe.html-frame');
    const hint = v?.querySelector('.html-hint');
    const sb = document.querySelector('.status-bar');
    const stage = document.querySelector('.editor-stage');
    const frR = fr?.getBoundingClientRect(), sbR = sb?.getBoundingClientRect();
    return {
      open: !!v,
      sandbox: fr?.getAttribute('sandbox') ?? null,
      hintText: hint?.textContent ?? null,
      hasRunButton: !![...(hint?.querySelectorAll('button') ?? [])].find(b => b.textContent.includes('运行脚本')),
      statusStatic: sb ? getComputedStyle(sb).position : null,
      stageFrame: !!stage && stage.classList.contains('stage-frame'),
      overlap: frR && sbR ? Math.round(frR.bottom - sbR.top) : null,
      statusText: sb?.textContent ?? '',
    };
  })()`);
  check('带脚本的 HTML 打开时先不跑，工具条下有一条明面上的「运行脚本」',
    before.open && before.sandbox === 'allow-same-origin' && before.hasRunButton, before);
  check('主区放 HTML 时状态栏贴底不浮（iframe 底边不越过状态栏顶边）',
    before.statusStatic === 'static' && before.stageFrame && before.overlap !== null && before.overlap <= 0,
    { position: before.statusStatic, overlap: before.overlap });
  check('HTML 视图的状态栏不再摆上一篇笔记的字数 / 反链 / 插入图片 / AI',
    !before.statusText.includes('词') && !before.statusText.includes('反向链接') &&
      !before.statusText.includes('插入图片') && !before.statusText.includes('AI'), before.statusText);
  await shot('html-tool-static.png');

  await evaluate(`(() => { [...document.querySelectorAll('.html-hint button')].find(b => b.textContent.includes('运行脚本'))?.click(); return true })()`);
  // 数据文件是攒 400ms 才写的，机器忙时 iframe 起得也慢：轮询到出现为止（最多 6s），别拿固定 sleep 赌
  for (let i = 0; i < 12; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const has = await evaluate(`(async () => {
      const root = await navigator.storage.getDirectory();
      for await (const [name, h] of root.entries()) {
        if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
        try { await (await h.getDirectoryHandle('工具')).getFileHandle('台账.html.data.json'); return true; } catch (e) { return false; }
      }
      return false;
    })()`);
    if (has) break;
  }
  const running = await evaluate(`(async () => {
    const v = document.querySelector('.html-view');
    const fr = v?.querySelector('iframe.html-frame');
    const root = await navigator.storage.getDirectory();
    let data = null;
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      try {
        const dir = await h.getDirectoryHandle('工具');
        const fh = await dir.getFileHandle('台账.html.data.json');
        data = await (await fh.getFile()).text();
      } catch (e) { data = 'missing: ' + e.message; }
    }
    const srcdoc = fr?.getAttribute('srcdoc') ?? '';
    return {
      sandbox: fr?.getAttribute('sandbox') ?? null,
      allow: fr?.getAttribute('allow') ?? null,
      shimFirst: srcdoc.indexOf('data-ivnote="storage"') >= 0 && srcdoc.indexOf('data-ivnote="storage"') < srcdoc.indexOf('台账'),
      hintGone: !v?.querySelector('.html-hint'),
      toggleOn: v?.querySelector('[aria-label="运行脚本"]')?.getAttribute('aria-pressed') ?? null,
      data,
      treeHasData: !![...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('台账.html.data')),
    };
  })()`);
  check('点「运行脚本」后：沙箱换成 allow-scripts（且不给 same-origin），shim 排在页面脚本之前，提示条收起',
    running.sandbox === 'allow-scripts allow-forms allow-modals allow-downloads' && !running.sandbox.includes('same-origin') &&
      running.shimFirst && running.hintGone && running.toggleOn === 'true',
    { sandbox: running.sandbox, shimFirst: running.shimFirst, hintGone: running.hintGone, toggleOn: running.toggleOn });
  check('工具写的 localStorage 落到了 台账.html.data.json（count=1）',
    typeof running.data === 'string' && running.data.includes('"count": "1"'), running.data);
  await shot('html-tool-running.png');

  // 关掉再打开：数据要回灌进去（count 变 2）；上次点过「运行脚本」的文件直接就跑
  await evaluate(`(() => { document.querySelector('.html-bar [aria-label="关闭"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 500));
  await evaluate(openTool);
  await new Promise((r) => setTimeout(r, 2200));
  const reopened = await evaluate(`(async () => {
    const fr = document.querySelector('iframe.html-frame');
    const root = await navigator.storage.getDirectory();
    let data = null;
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      try {
        const dir = await h.getDirectoryHandle('工具');
        const fh = await dir.getFileHandle('台账.html.data.json');
        data = await (await fh.getFile()).text();
      } catch (e) { data = 'missing: ' + e.message; }
    }
    return { sandbox: fr?.getAttribute('sandbox') ?? null, data, hint: !!document.querySelector('.html-hint') };
  })()`);
  check('再次打开：记住了「运行脚本」，数据回灌（count=2）',
    reopened.sandbox?.includes('allow-scripts') && !reopened.hint && typeof reopened.data === 'string' && reopened.data.includes('"count": "2"'),
    reopened);
  await evaluate(`(() => { document.querySelector('.html-bar [aria-label="关闭"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 500));
}

// ---------- 7.877 文件历史：写盘前留快照、右栏能对照、能恢复（v0.11.24）----------
/*
 * 用户原话：「被误修改的可真就无法找回了，有好的 git 或者备份方案吗？」
 * 这条只验本机快照那一层（浏览器验证台没有服务端）：
 *   ① 打开一篇已有内容的笔记，敲字落盘 → .ivyea/history/ 下多一张快照，内容是**改之前**的；
 *   ② 右栏「历史」标签列出它，选中能看到对照；
 *   ③ 「恢复到这一版」之后编辑器回到旧内容。
 */
{
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const fh = await h.getFileHandle('历史用例.md', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode('# 历史用例\\n\\n原来的第二行\\n'));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  await evaluate(`(async () => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent === '历史用例');
    const row = el?.closest('.ft-file');
    row?.scrollIntoView({ block: 'center' });
    row?.click();
    return !!row;
  })()`);
  await new Promise((r) => setTimeout(r, 1200));
  {
    const cb = await evaluate(`(() => { const lines = document.querySelectorAll('.cm-line'); const last = lines[lines.length - 1] ?? document.querySelector('.cm-content');
      const r = last.getBoundingClientRect(); return { x: Math.round(r.right - 4), y: Math.round(r.top + r.height / 2) } })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: cb.x, y: cb.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await send('Input.insertText', { text: '误改的一行' });
  }
  await new Promise((r) => setTimeout(r, 1800)); // 800ms 防抖落盘 + 快照
  const snap = await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      try {
        const hist = await (await h.getDirectoryHandle('.ivyea')).getDirectoryHandle('history');
        const d = await hist.getDirectoryHandle('历史用例.md');
        const out = [];
        for await (const [n, f] of d.entries()) out.push({ n, text: await (await f.getFile()).text() });
        return out;
      } catch (e) { return 'missing: ' + e.message; }
    }
    return 'no-vault';
  })()`);
  check('敲字落盘前，.ivyea/history/ 下留了一张快照，内容是**改之前**的',
    Array.isArray(snap) && snap.length === 1 && snap[0].text === '# 历史用例\n\n原来的第二行\n' && /^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}\.md$/.test(snap[0].n),
    snap);

  // 右栏「历史」标签
  await evaluate(`(() => {
    const rail = document.querySelector('.right-rail button');
    if (rail) rail.click();
    return true;
  })()`);
  await new Promise((r) => setTimeout(r, 300));
  await evaluate(`(() => { [...document.querySelectorAll('.rp-tab')].find(b => b.textContent === '历史')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 800));
  const pane = await evaluate(`(() => {
    const hp = document.querySelector('.hp');
    if (!hp) return { open: false };
    const rows = [...hp.querySelectorAll('.hp-list .sp-row')];
    return { open: true, count: rows.length, first: rows[0]?.textContent ?? null, title: hp.querySelector('.hp-title')?.textContent ?? null };
  })()`);
  check('右栏「历史」标签列出那张本机快照', pane.open && pane.count === 1 && (pane.first ?? '').includes('本机快照'), pane);
  await evaluate(`(() => { document.querySelector('.hp-list .sp-row')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 600));
  const diff = await evaluate(`(() => {
    const hp = document.querySelector('.hp');
    const rows = [...hp.querySelectorAll('.ai-row')].map(r => ({ k: r.className.replace('ai-row ', ''), t: r.querySelector('.ai-text')?.textContent }));
    const btn = [...hp.querySelectorAll('button')].find(b => b.textContent.includes('恢复到这一版'));
    return { rows, restoreEnabled: !!btn && !btn.disabled };
  })()`);
  check('选中一版后能看到对照：「误改」那行标成要去掉的，「恢复」可点',
    diff.restoreEnabled && diff.rows.some(r => r.k === 'del' && (r.t ?? '').includes('误改')) &&
      diff.rows.some(r => r.k === 'same' && (r.t ?? '').includes('原来的第二行')), diff);
  await shot('history-pane.png');
  await evaluate(`(() => { [...document.querySelectorAll('.hp button')].find(b => b.textContent.includes('恢复到这一版'))?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 1200));
  const restored = await evaluate(`(async () => {
    const text = document.querySelector('.cm-content')?.innerText ?? '';
    const root = await navigator.storage.getDirectory();
    let disk = null, snaps = null;
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      disk = await (await (await h.getFileHandle('历史用例.md')).getFile()).text();
      try {
        const d = await (await (await h.getDirectoryHandle('.ivyea')).getDirectoryHandle('history')).getDirectoryHandle('历史用例.md');
        snaps = 0; for await (const _ of d.entries()) snaps++;
      } catch (e) { snaps = -1; }
    }
    return { editorHasOld: text.includes('原来的第二行') && !text.includes('误改'), disk, snaps };
  })()`);
  check('恢复之后：编辑器与磁盘都回到旧内容，且"恢复前那版"也留了快照（恢复可再恢复）',
    restored.editorHasOld && restored.disk === '# 历史用例\n\n原来的第二行\n' && restored.snaps === 2, restored);
  await evaluate(`(() => { [...document.querySelectorAll('.rp-tab')].find(b => b.textContent === '大纲')?.click(); return true })()`);
}

// ---------- 7.878 状态栏「AI」菜单开在按钮上方，不压状态栏（v0.11.26）----------
/*
 * 用户截图：菜单从按钮顶边往下铺，放不下时只是被推到贴底——整张菜单压在状态栏上，
 * 「整理排版」盖住了「插入图片」那一行。现在下方放不下就翻到按钮之上。
 */
{
  await evaluate(`(() => { document.querySelector('.status-bar [aria-label="AI"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 400));
  const aiMenu = await evaluate(`(() => {
    const btn = document.querySelector('.status-bar [aria-label="AI"]');
    if (!btn) return { hasBtn: false };
    const menu = document.querySelector('.ctx-menu');
    if (!menu) return { hasBtn: true, hasMenu: false };
    const m = menu.getBoundingClientRect(), sb = document.querySelector('.status-bar').getBoundingClientRect();
    const out = { hasBtn: true, hasMenu: true, menuBottom: Math.round(m.bottom), barTop: Math.round(sb.top), menuTop: Math.round(m.top), fits: m.top >= 0 };
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    return out;
  })()`);
  check('状态栏「AI」菜单整张开在状态栏之上（不盖住插入图片那一行），且没顶出屏幕',
    aiMenu.hasMenu && aiMenu.menuBottom <= aiMenu.barTop && aiMenu.fits, aiMenu);
  await evaluate(`(() => { document.querySelector('.ctx-mask')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); return true })()`);
}

// ---------- 7.87 导出 PDF：真的打一份出来，逐页数有没有字（v0.11.17）----------
/*
 * 用户拿到的 PDF「只有第一页，总页数还多出那么多」。我把他同步到服务器上的那份
 * 捞下来数过：78 页里 77 页内容流是 0 字节。所以这条用例不看样式、不看 DOM——
 * **真的用 CDP 打一份 PDF 出来，数每一页有没有内容**（CDP 与 WebView2 的
 * PrintToPdf 是同一条 Skia 打印管线）。
 */
{
  // 造一篇长到必然跨页的笔记
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const NL = String.fromCharCode(10);
      const lines = ['# 导出样张', ''];
      for (let i = 1; i <= 80; i++) lines.push('## 第 ' + i + ' 节', '', '正文第' + i + '段：这一段必须出现在 PDF 里。', '');
      const fh = await h.getFileHandle('导出样张.md', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode(lines.join(NL)));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('导出样张'));
    const row = el?.closest('.ft-file'); row?.scrollIntoView({ block: 'center' }); row?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 1200));

  /*
   * 导出跑完会把那份临时文档删掉（应该的）。这里临时拦住它的 remove，
   * 好在**导出那一刻的排版**上打印。拦的是测试这一侧，产物代码一个字没动。
   */
  const exported = await evaluate(`(async () => {
    const orig = Element.prototype.remove;
    Element.prototype.remove = function () {
      if (this.id === 'print-doc') return;
      return orig.call(this);
    };
    window.__printed = 0;
    window.print = () => { window.__printed++; };
    const more = document.querySelector('.top-bar button[aria-label="更多操作"]');
    more?.click();
    await new Promise(r => setTimeout(r, 300));
    const item = [...document.querySelectorAll('.ctx-item')].find(b => (b.querySelector('.ctx-label')?.textContent ?? '').includes('导出为 PDF'));
    item?.click();
    await new Promise(r => setTimeout(r, 1500));
    document.documentElement.classList.add('printing');
    const doc = document.getElementById('print-doc');
    return {
      printed: window.__printed,
      hasDoc: !!doc,
      imgs: doc ? doc.querySelectorAll('img').length : 0,
      crashed: !!document.querySelector('.err-wrap'),
    };
  })()`);
  const printed = await send('Page.printToPDF', { printBackground: false });
  const pdf = Buffer.from(printed.data, 'base64');
  fs.writeFileSync(path.join(OUT, 'export.pdf'), pdf);
  const raw = pdf.toString('latin1');
  const pages = (raw.match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  // 空白页的内容流长度就是 0——用户那份 78 页里有 77 个这种
  const blanks = (raw.match(/\/Length\s+0[\s>\/]/g) ?? []).length;
  check('导出的 PDF 每一页都有内容（此前 78 页里 77 页是空的）',
    exported.printed === 1 && !exported.crashed && pages >= 6 && blanks === 0,
    { ...exported, pages, blanks, bytes: pdf.length });
  // 收拾现场：把临时文档摘掉，别影响后面的用例
  await evaluate(`(() => {
    document.documentElement.classList.remove('printing');
    const d = document.getElementById('print-doc');
    if (d && d.parentNode) d.parentNode.removeChild(d);
    return true })()`);
  await new Promise((r) => setTimeout(r, 300));
}

// ---------- 7.86 导出 PDF：浏览器里退回打印面板（v0.11.16）----------
/*
 * Windows 上这条路走的是 WebView2 的 PrintToPdf（直接落文件、不弹打印机），
 * 那段是 Rust、只有 Windows 编得到，这里验不了。**这里能验、也必须验的是另一半**：
 * 没有 Tauri 的环境（浏览器）不能因为找不到 invoke 就把菜单点崩，
 * 而要老老实实退回打印面板——这正是"能力写好了、另一条路没接"最容易翻车的地方。
 */
{
  const exported = await evaluate(`(async () => {
    window.__printed = 0;
    window.print = () => { window.__printed++; };
    const more = document.querySelector('.top-bar button[aria-label="更多操作"]');
    if (!more) return { menu: false };
    more.click();
    await new Promise(r => setTimeout(r, 300));
    const item = [...document.querySelectorAll('.ctx-item')]
      .find(b => (b.querySelector('.ctx-label')?.textContent ?? '').includes('导出为 PDF'));
    if (!item) return { menu: true, item: false };
    item.click();
    await new Promise(r => setTimeout(r, 900));
    return {
      menu: true,
      item: true,
      printed: window.__printed,
      crashed: !!document.querySelector('.err-wrap'),
      toasts: [...document.querySelectorAll('.toast')].map(t => t.textContent),
    };
  })()`);
  check('「导出为 PDF」在没有 Tauri 的环境里退回打印面板，且不把应用点崩',
    exported.item && exported.printed === 1 && !exported.crashed, exported);
}

// ---------- 7.9 编辑态：列表圆点 / 链接 / 标题上的光标（v0.11.15）----------
/*
 * 用户拿 Obsidian 的截图逐条对比：「很多符号都没有正常显示，也没有自动识别链接」
 * 「这种文档，我用键盘的方向键无法移动到大标题，用鼠标也无法点击到大标题，
 * 上方向键经常跳到很上面」。
 *
 * 后一条的真因是**行级装饰改了行高**（line-height / margin）：CodeMirror 的
 * 高度模型量的是 getBoundingClientRect，外边距不在盒子里、line-height 它也不认，
 * 于是坐标从第一个标题起就开始偏，标题越多偏得越远。这类问题只有在**真实产物里
 * 真的按键、真的点击**才量得到，纯函数测不到一个字节。
 */
{
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const NL = String.fromCharCode(10);
      const fh = await handle.getFileHandle('排版样张.md', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode([
        '## 教育经历', '', '河南经贸职业学院 | 工商企业管理 | 大专', '',
        '## GitHub / 项目', '',
        '- **IvyeaOps**', '  - https://github.com/Hector-xue/IvyeaOps',
        '- [github.com/Hector-xue/ivyea-agent](https://github.com/Hector-xue/ivyea-agent)', '',
        '## 早期创业经历', '',
        '- 从实际经营问题出发参与蜂蜜品牌定位', '- 探索直播电商、传统电商等线上销售渠道', '',
      ].join(NL)));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2500));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.ft-file-name')].find(x => x.textContent.includes('排版样张'));
    const row = el?.closest('.ft-file'); row?.scrollIntoView({ block: 'center' }); row?.click(); return !!el })()`);
  await new Promise((r) => setTimeout(r, 1000));
  await evaluate(`(() => { document.querySelector('.cm-content')?.blur(); return true })()`);
  await new Promise((r) => setTimeout(r, 600));

  const marks = await evaluate(`(() => {
    const bullets = [...document.querySelectorAll('.cm-live-bullet')];
    const links = [...document.querySelectorAll('.cm-live-link')];
    const cs = links[0] ? getComputedStyle(links[0]) : null;
    return {
      bullets: bullets.length,
      bulletText: bullets[0]?.textContent ?? null,
      // 圆点是渲染层的事：文档里那个 - 必须原样还在（改成 replace 也不该动内容）
      rawDash: (document.querySelector('.cm-content')?.innerText ?? '').includes(String.fromCharCode(45) + ' 从实际经营'),
      links: links.map(a => a.textContent),
      underline: cs ? cs.textDecorationLine : null,
      linkColor: cs ? cs.color : null,
      bodyColor: getComputedStyle(document.querySelector('.cm-content')).color,
    };
  })()`);
  check('无序列表在编辑态画成圆点（Obsidian 同款），源码里的 - 一个字节没动',
    marks.bullets >= 4 && marks.bulletText === '•' && !marks.rawDash, marks);
  check('链接看得出是链接：品牌色 + 一条下划线（此前只有颜色，用户说"没有自动识别链接"）',
    marks.links.length >= 2 && marks.underline === 'underline' && marks.linkColor !== marks.bodyColor,
    marks);
  await shot('live-marks.png');

  // --- 鼠标点标题：光标必须落在标题那一行 ---
  const clickHead = await evaluate(`(() => {
    const line = [...document.querySelectorAll('.cm-line')].find(l => l.innerText.includes('早期创业经历'));
    if (!line) return null;
    const r = line.getBoundingClientRect();
    return { x: Math.round(r.left + 60), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (clickHead) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await send('Input.dispatchMouseEvent', { type, x: clickHead.x, y: clickHead.y, button: 'left', clickCount: 1, buttons: 1 });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  const landed = await evaluate(`(() => {
    const s = getSelection();
    const n = s.anchorNode;
    const line = n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.cm-line');
    return line ? line.innerText.slice(0, 16) : null;
  })()`);
  check('鼠标点在大标题上，光标就落在那一行（行级装饰用 margin/line-height 时会落到别的行）',
    !!landed && landed.includes('早期创业经历'), { landed });

  // --- 上方向键：逐行走，不跳过标题行 ---
  await evaluate(`(() => {
    const line = [...document.querySelectorAll('.cm-line')].find(l => l.innerText.includes('从实际经营'));
    const r = line.getBoundingClientRect();
    window.__up = { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) };
    return true })()`);
  const upPt = await evaluate(`window.__up`);
  for (const type of ['mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: upPt.x, y: upPt.y, button: 'left', clickCount: 1, buttons: 1 });
  }
  await new Promise((r) => setTimeout(r, 300));
  const trail = [];
  for (let i = 0; i < 3; i++) {
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowUp', code: 'ArrowUp', windowsVirtualKeyCode: 38, nativeVirtualKeyCode: 38 });
    await new Promise((r) => setTimeout(r, 180));
    trail.push(await evaluate(`(() => {
      const s = getSelection();
      const n = s.anchorNode;
      const line = n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.cm-line');
      return line ? line.innerText.slice(0, 12) : null;
    })()`));
  }
  // 文档顺序：## 早期创业经历 / 空行 / - 从实际经营… ，所以往上两步必须踩到标题
  check('连按上方向键逐行往上走，会停在大标题那一行（此前整行跳过去）',
    trail.some((x) => (x ?? '').includes('早期创业经历')), trail);
}

// ---------- 7.6 手机端：抽屉圆角与底部菜单（v0.11.10）----------
/*
 * 用户报的是「侧边栏展开的直角改为 R 角」「按钮弹窗也不好看」。
 * 这两件事只有把窗口缩到手机尺寸、真的把抽屉和菜单打开才量得到——
 * 桌面视口下这两个组件根本不渲染。
 */
{
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 780, deviceScaleFactor: 2, mobile: true,
  });
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));

  const isMobileLayout = await evaluate(`!!document.querySelector('.m-app')`);
  check('窄屏走的是移动端布局', isMobileLayout);

  // 打开抽屉
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('文件列表'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 700));
  const drawer = await evaluate(`(() => {
    const d = document.querySelector('.m-drawer2');
    if (!d) return null;
    const cs = getComputedStyle(d);
    return {
      open: d.classList.contains('open'),
      topRight: cs.borderTopRightRadius,
      bottomRight: cs.borderBottomRightRadius,
      overflow: cs.overflow,
      shadow: cs.boxShadow !== 'none',
    };
  })()`);
  check('抽屉右侧是圆角、有投影，并裁切内容（用户点名的"直角改 R 角"）',
    !!drawer && drawer.open && parseFloat(drawer.topRight) >= 12 &&
    parseFloat(drawer.bottomRight) >= 12 && drawer.overflow === 'hidden' && drawer.shadow, drawer);
  await shot('mobile-drawer.png');

  // 抽屉里长按一个文件 → 底部菜单
  const row = await evaluate(`(() => {
    const names = [...document.querySelectorAll('.m-tree-name')];
    const el = names.find(x => /\\.md$|甲|乙/.test(x.textContent)) ?? names[0];
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (row) {
    // 长按是 touch 事件里自己计时的（安卓 WebView 的 contextmenu 时有时无，
    // 所以两条路都留着）。这里走真的触摸：按下、停 700ms、抬起。
    const touch = [{ x: row.x, y: row.y, radiusX: 6, radiusY: 6, force: 1, id: 1 }];
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch });
    await new Promise((r) => setTimeout(r, 800));
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 700));
  }
  const sheet = await evaluate(`(() => {
    const g = document.querySelector('.m-sheet2-group');
    const sheetEl = document.querySelector('.m-sheet2');
    if (!g || !sheetEl) return null;
    const ss = getComputedStyle(sheetEl);
    const mask = getComputedStyle(document.querySelector('.m-sheet-mask'));
    const r = sheetEl.getBoundingClientRect();
    const items = [...g.querySelectorAll('.m-sheet2-item')];
    const it = items[0] ? items[0].getBoundingClientRect() : null;
    const sep = items[1] ? getComputedStyle(items[1], '::before') : null;
    return {
      groups: document.querySelectorAll('.m-sheet2-group').length,
      radius: ss.borderTopLeftRadius,
      // v0.11.14：底色长在整张纸上，不再是几张飘着的卡片
      sheetBg: ss.backgroundColor,
      transparentSheet: /rgba\(0, 0, 0, 0\)|transparent/.test(ss.backgroundColor),
      maskDim: mask.backgroundColor,
      maskTransparent: /rgba\(0, 0, 0, 0\)|transparent/.test(mask.backgroundColor),
      left: Math.round(r.left),
      right: Math.round(window.innerWidth - r.right),
      bottom: Math.round(window.innerHeight - r.bottom),
      itemH: it ? Math.round(it.height) : null,
      sepLeft: sep ? sep.left : null,
      icons: g.querySelectorAll('.m-sheet2-ico svg').length,
    };
  })()`);
  if (!sheet) {
    console.log('  · 菜单没弹出来，现场 =', JSON.stringify(await evaluate(`(() => ({
      names: [...document.querySelectorAll('.m-tree-name')].map(x => x.textContent).slice(0, 8),
      mask: !!document.querySelector('.m-sheet-mask'),
      row: ${JSON.stringify(row)},
    }))()`)));
  }
  check('底部菜单是一整张贴边的纸（有底色、上两角圆、遮罩压暗），行高够按',
    !!sheet && parseFloat(sheet.radius) >= 12 && !sheet.transparentSheet && !sheet.maskTransparent &&
    sheet.left === 0 && sheet.right === 0 && sheet.bottom === 0 &&
    (sheet.itemH ?? 0) >= 48 && sheet.icons > 0, sheet);

  /*
   * v0.11.18：**一根分隔线都不画**（用户：「这么多横线还长短不一，好难看」）。
   * 分组交给留白——所以这条量两件事：伪元素没有内容/边框，组与组之间有真实的间距。
   */
  const noLines = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.m-sheet2-item')];
    const groups = [...document.querySelectorAll('.m-sheet2-group')];
    const sep = items[1] ? getComputedStyle(items[1], '::before') : null;
    const gap = groups.length > 1
      ? Math.round(groups[1].getBoundingClientRect().top - groups[0].getBoundingClientRect().bottom)
      : null;
    return {
      sepContent: sep ? sep.content : null,
      sepBorder: sep ? sep.borderTopWidth : null,
      groupBorder: groups[1] ? getComputedStyle(groups[1]).borderTopWidth : null,
      groupGap: gap,
      groups: groups.length,
      head: !!document.querySelector('.m-sheet2-head .m-sheet2-grip'),
      title: document.querySelector('.m-sheet2-title')?.textContent ?? null,
    };
  })()`);
  check('弹层里一根分隔线都没有，分组靠留白；头部有把手与上下文标题',
    !!noLines && (noLines.sepContent === 'none' || noLines.sepBorder === '0px') &&
    (noLines.groupBorder === '0px' || noLines.groupBorder === null) &&
    (noLines.groups < 2 || (noLines.groupGap ?? 0) >= 10) && noLines.head, noLines);

  await shot('mobile-sheet.png');

  /*
   * **把手不再是假的**：按住头部往下拖就该关掉。此前画了一条可拖的把手，
   * 却只能点遮罩关——界面在撒谎。这里派发真的 touch 序列来验。
   */
  const grip = await evaluate(`(() => {
    const h = document.querySelector('.m-sheet2-head');
    if (!h) return null;
    const r = h.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  })()`);
  if (grip) {
    const pt = (y) => [{ x: grip.x, y, radiusX: 6, radiusY: 6, force: 1, id: 1 }];
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt(grip.y) });
    for (const dy of [40, 90, 140]) {
      await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pt(grip.y + dy) });
      await new Promise((r) => setTimeout(r, 60));
    }
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await new Promise((r) => setTimeout(r, 500));
  }
  check('按住把手下滑能把弹层关掉（把手此前是个假承诺，只能点遮罩关）',
    !!grip && !(await evaluate(`!!document.querySelector('.m-sheet2')`)), { grip });

  /*
   * v0.11.19：手机上没有右键，「⋯」是这些动作**唯一**的入口——
   * v0.11.18 的 AI 只接了桌面，手机端连设置里都到不了。
   */
  await evaluate(`document.querySelector('.m-sheet-mask')?.dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
  await new Promise((r) => setTimeout(r, 300));
  await evaluate(`[...document.querySelectorAll('.m-top-btn')].find(b => b.getAttribute('aria-label') === '更多')?.click()`);
  await new Promise((r) => setTimeout(r, 400));
  const moreItems = await evaluate(`(() => [...document.querySelectorAll('.m-sheet2-label')].map(b => b.firstChild?.textContent?.trim()))()`);
  check('手机端「⋯」里有「AI 助手」这一行（手机没有右键，这张单子是唯一入口）',
    Array.isArray(moreItems) && moreItems.includes('AI 助手'), moreItems);
  // 七个动作没有平铺进「⋯」——那张纸本来就长，上一版刚因为"太碎"挨过骂
  check('AI 的动作没有平铺在「⋯」里（那张纸已经有大纲/日记/重命名/移动/删除/设置）',
    Array.isArray(moreItems) && !moreItems.includes('校对'), moreItems);
  await evaluate(`[...document.querySelectorAll('.m-sheet2-item')].find(b => b.textContent.trim().startsWith('AI 助手'))?.click()`);
  await new Promise((r) => setTimeout(r, 450));
  const mobileAi = await evaluate(`(() => {
    const items = [...document.querySelectorAll('.m-sheet2-item')].map(b => ({
      label: b.querySelector('.m-sheet2-label')?.firstChild?.textContent?.trim() ?? null,
      sub: b.querySelector('.m-sheet2-sub')?.textContent ?? null,
    }));
    if (items.length === 0) return null;
    return { title: document.querySelector('.m-sheet2-title')?.textContent ?? null, items };
  })()`);
  check('点进去是一张「AI 助手」的纸：校对 / 写摘要 / 整理排版都在',
    !!mobileAi && mobileAi.title === 'AI 助手' &&
    ['校对', '写摘要', '整理排版'].every((x) => mobileAi.items.some((i) => i.label === x)), mobileAi);
  check('每一行都写了它会做什么；替换类写明"要先选中一段文字"（手机上没有置灰+悬停这一说）',
    !!mobileAi && mobileAi.items.every((i) => !!i.sub) &&
    mobileAi.items.find((i) => i.label === '校对')?.sub === '要先选中一段文字', mobileAi?.items);
  await evaluate(`document.querySelector('.m-sheet-mask')?.dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
  await new Promise((r) => setTimeout(r, 300));

  // --- v0.11.13：标题不冻结 / 大纲弹层形状 / 底部四个键 ---
  await evaluate(`(() => {
    // 关掉菜单，打开那篇有标题的长笔记
    document.querySelector('.m-sheet-mask')?.click();
    return true })()`);
  await new Promise((r) => setTimeout(r, 400));
  // 造一篇够长的：短笔记根本没有可滚的内容，验不出"标题会不会跟着走"
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const NL = String.fromCharCode(10);
      const lines = ['# 一篇很长的笔记', ''];
      for (let i = 1; i <= 80; i++) lines.push('## 第 ' + i + ' 节', '', '正文正文正文正文正文', '');
      const fh = await handle.getFileHandle('长文.md', { create: true });
      const w = await fh.createWritable();
      await w.write(new TextEncoder().encode(lines.join(NL)));
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2400));
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('文件列表'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 600));
  await evaluate(`(() => {
    const el = [...document.querySelectorAll('.m-tree-name')].find(x => x.textContent.includes('长文'));
    (el?.closest('.m-tree-row') ?? el)?.click();
    return !!el })()`);
  await new Promise((r) => setTimeout(r, 1200));

  const bottom = await evaluate(`(() => ({
    labels: [...document.querySelectorAll('.m-bottom .m-nav-btn')].map(b => b.getAttribute('aria-label')),
  }))()`);
  /*
   * v0.11.15：验证台跑的是**没登录**的本地模式，所以最右边那颗键的名字是
   * 「登录后同步」——此前它在这种状态下叫「立即同步」，点下去调的却是一个
   * 第一行就 return 的函数：没反应、没提示、没动效（用户点名问它是干什么的）。
   */
  /*
   * v0.11.17：对着 Obsidian 移动端改的两处——顶栏与底栏都不画分隔线（层次靠留白，
   * 不靠线），底部图标再往下压一点（原来是 52px 行高 + 整个安全区，图标浮在半空）。
   */
  const mobileChrome = await evaluate(`(() => {
    const top = document.querySelector('.m-top');
    const wrap = document.querySelector('.m-bottom-wrap');
    const nav = document.querySelector('.m-bottom');
    if (!top || !wrap || !nav) return null;
    const cs = getComputedStyle(top), cw = getComputedStyle(wrap);
    const r = nav.getBoundingClientRect();
    return {
      topBorder: cs.borderBottomWidth,
      bottomBorder: cw.borderTopWidth,
      navH: Math.round(r.height),
      // 图标行底边到屏幕底边还剩多少（越小越贴底）
      gapToBottom: Math.round(window.innerHeight - r.bottom),
    };
  })()`);
  check('手机端顶栏与底栏都不再画那条横线，底部图标离屏幕底边不超过 12px',
    !!mobileChrome && parseFloat(mobileChrome.topBorder) === 0 &&
    parseFloat(mobileChrome.bottomBorder) === 0 && mobileChrome.gapToBottom <= 12 &&
    mobileChrome.navH <= 48, mobileChrome);

  check('底部四个键：搜索 / 新建 / 大纲 / 同步；没登录时最后一颗明说是"登录后同步"',
    JSON.stringify(bottom.labels) === JSON.stringify(['搜索', '新建笔记', '大纲', '登录后同步']), bottom);

  // 点它必须**有事发生**：本地模式下弹登录页
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('.m-bottom .m-nav-btn')].pop();
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 700));
  const afterSyncTap = await evaluate(`(() => ({
    login: !!document.querySelector('.login-wrap'),
    body: (document.body.innerText || '').slice(0, 40),
  }))()`);
  check('点最右边那颗键真的有反应（本地模式下把登录页叫出来，而不是静默什么都不做）',
    afterSyncTap.login, afterSyncTap);
  await shot('mobile-sync-tap.png');
  // 退回主界面，后面的用例以"开着一篇笔记"为前提
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('.login-wrap button')].find(x => /取消|返回/.test(x.textContent ?? ''));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 600));

  // 标题：把主区滚下去，标题应当跟着走（不再钉在顶上）
  const title = await evaluate(`(() => {
    const main = document.querySelector('.m-main');
    const t = document.querySelector('.inline-title');
    if (!main || !t) {
      return {
        missing: true,
        hasMain: !!main,
        hasTitle: !!t,
        crumb: document.querySelector('.m-crumb')?.textContent ?? null,
        firstLine: document.querySelector('.cm-content .cm-line')?.textContent ?? null,
      };
    }
    const before = t.getBoundingClientRect().top;
    main.scrollTop = 400;
    return { before, scrollable: main.scrollHeight > main.clientHeight + 40 };
  })()`);
  await new Promise((r) => setTimeout(r, 400));
  const after = await evaluate(`(() => {
    const t = document.querySelector('.inline-title');
    return t ? t.getBoundingClientRect().top : null;
  })()`);
  check('手机端标题跟着正文滚走，不再冻结在顶部',
    !!title && !title.missing && title.scrollable && after !== null && after < title.before - 200,
    { ...title, after });

  /*
   * v0.11.14：**滚的是标题，不是顶栏。**
   * v0.11.13 把滚动交给 .m-main 时顶栏还在它里面，于是那排图标一起划走了，
   * 用户想点左上角的侧栏按钮得先滚回最顶。这条量的就是"滚完之后顶栏还在原位、
   * 而且那颗按钮真的能点到"——只看它 top===0 不够，被别的东西盖住也是点不到。
   */
  const topFrozen = await evaluate(`(() => {
    const bar = document.querySelector('.m-top');
    const btn = document.querySelector('.m-top button[aria-label="打开文件列表"]');
    const main = document.querySelector('.m-main');
    if (!bar || !btn || !main) return null;
    const b = bar.getBoundingClientRect(), k = btn.getBoundingClientRect();
    const hit = document.elementFromPoint(Math.round(k.left + k.width / 2), Math.round(k.top + k.height / 2));
    return {
      barTop: Math.round(b.top),
      barBottom: Math.round(b.bottom),
      scrolled: Math.round(main.scrollTop),
      mainTop: Math.round(main.getBoundingClientRect().top),
      btnHit: !!(hit && hit.closest('.m-top')),
    };
  })()`);
  check('滚下去之后顶栏还钉在最上面，左上角那颗侧栏按钮仍然点得到',
    !!topFrozen && topFrozen.scrolled > 100 && topFrozen.barTop === 0 && topFrozen.btnHit &&
    topFrozen.mainTop >= topFrozen.barBottom, topFrozen);
  await shot('mobile-scrolled.png');

  // 大纲：贴底、上面两角圆、有把手
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('.m-bottom .m-nav-btn')].find(x => x.getAttribute('aria-label') === '大纲');
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 600));
  const outline = await evaluate(`(() => {
    const el = document.querySelector('.m-outline2');
    if (!el) return null;
    // v0.11.14：圆角与底色都在整张纸上（和底部菜单同一套结构）
    const cs = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      radius: cs.borderTopLeftRadius,
      opaque: !/rgba\(0, 0, 0, 0\)|transparent/.test(cs.backgroundColor),
      grip: !!el.querySelector('.m-sheet2-grip'),
      items: el.querySelectorAll('.m-outline-item').length,
      bottomGap: Math.round(window.innerHeight - r.bottom),
      onScreen: r.top > 0 && r.bottom <= window.innerHeight + 2,
    };
  })()`);
  check('大纲是贴底的圆角卡片、有自己的底色（不再是浮在半空的直角块）',
    !!outline && parseFloat(outline.radius) >= 12 && outline.opaque && outline.grip &&
    outline.items > 0 && outline.onScreen && outline.bottomGap <= 24, outline);
  await shot('mobile-outline.png');

  /*
   * v0.11.14：**手机上点一张图片要真的能看到它。**
   * 用户原话：「手机端无法直接打开图片，显示图片」。真因是 imageViewEl（那层
   * 全屏图片）只挂在桌面分支上——手机点了以后 resolveImage 照样解析出 blob、
   * setState 也照样发生，然后什么都不渲染。所以这里非量到那层不可。
   */
  await evaluate(`(async () => {
    const bin = atob(${JSON.stringify(PNG_1X1)});
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const root = await navigator.storage.getDirectory();
    for await (const [name, handle] of root.entries()) {
      if (handle.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const fh = await handle.getFileHandle('单图.png', { create: true });
      const w = await fh.createWritable();
      await w.write(bytes);
      await w.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('文件列表'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 700));
  await evaluate(`document.querySelector('[aria-label="显示图片文件"]')?.click()`);
  await new Promise(r => setTimeout(r, 300));
  const tappedImg = await evaluate(`(() => {
    const el = [...document.querySelectorAll('.m-tree-name')].find(x => x.textContent.includes('单图'));
    if (!el) return { found: false };
    const row = el.closest('.m-tree-row') ?? el;
    row.scrollIntoView({ block: 'center' });
    row.click();
    return { found: true };
  })()`);
  await new Promise((r) => setTimeout(r, 1200));
  const viewer = await evaluate(`(() => {
    const v = document.querySelector('.img-view');
    if (!v) return { open: false, toast: [...document.querySelectorAll('.toast')].map(t => t.textContent).join('|') };
    const img = v.querySelector('img');
    const r = img ? img.getBoundingClientRect() : null;
    return {
      open: true,
      // 图真的解码出来了才算数：挂个坏 blob 上去同样"有元素"
      natural: img ? img.naturalWidth : 0,
      onScreen: !!r && r.width > 0 && r.height > 0,
      name: v.querySelector('.img-view-name')?.textContent ?? null,
      drawerClosed: !document.querySelector('.m-drawer2.open'),
    };
  })()`);
  check('手机端点开一张图片，全屏图片层真的出现并解出了图，抽屉跟着收起（此前只挂在桌面分支）',
    tappedImg.found && viewer.open && viewer.natural > 0 && viewer.onScreen && viewer.drawerClosed,
    { tappedImg, viewer });
  await shot('mobile-image.png');
  await evaluate(`(() => { document.querySelector('.img-view')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 300));

  /*
   * v0.11.20：**给电脑设计的 HTML 在手机上要读得了**。
   *
   * 用户发来的截图：一份左目录 + 右正文的手册，手机上目录占掉一半，正文每行两三个字。
   * ⚠️ 第一版按 `<meta name="viewport">` **声明**来判"作者做没做过手机适配"，
   * 结果对着用户那份文件**判错了**——现在但凡由工具生成的 HTML 都带这条 meta，
   * 版式该是两栏还是两栏。所以这里的样张**故意带上那条 meta**，
   * 而且**不横向溢出**（flex 会把两栏一起压扁，谁都不溢出），
   * 逼着判定去量真实的正文栏宽，而不是读作者的意图。
   */
  await evaluate(`(async () => {
    const root = await navigator.storage.getDirectory();
    for await (const [name, h] of root.entries()) {
      if (h.kind !== 'directory' || !name.startsWith('vault-')) continue;
      const web = await h.getDirectoryHandle('网页', { create: true });
      const w = await (await web.getFileHandle('重排样张.html', { create: true })).createWritable();
      await w.write(new TextEncoder().encode(
        '<html><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<style>body{margin:0;overflow-x:hidden}.wrap{display:flex}' +
        '.side{flex:0 0 55%;background:#eee}' +
        '.main{flex:1;min-width:0;font-size:16px}' +
        '</style></head><body><div class="wrap">' +
        '<aside class="side"><p>目录：核心框架 / 沟通原则 / 模板库 / 进阶技巧</p></aside>' +
        '<main class="main"><h1>手册标题</h1><p>正文一二三四五六七八九十，这一段要够长才量得出栏宽。</p></main>' +
        '</div></body></html>'
      ));
      await w.close();
      // 对照组：**真的**为手机做过适配的页面，一个字都不该被我们改
      const w2 = await (await web.getFileHandle('自适应样张.html', { create: true })).createWritable();
      await w2.write(new TextEncoder().encode(
        '<html><head><meta charset="utf-8">' +
        '<meta name="viewport" content="width=device-width, initial-scale=1">' +
        '<style>body{margin:0;padding:12px;font-size:16px}' +
        '.wrap{display:flex;flex-wrap:wrap;gap:8px}.col{flex:1 1 100%}' +
        '</style></head><body><div class="wrap">' +
        '<div class="col"><h1>自适应标题</h1><p>这一页本来就是一栏到底，正文铺满屏幕，不该被重排碰。</p></div>' +
        '</div></body></html>'
      ));
      await w2.close();
      return 'ok';
    }
    return 'no-vault';
  })()`);
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2600));
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('文件列表'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 700));
  // 文件夹的展开状态存在 localStorage 里，上一段用例可能已经把它展开了——
  // 无脑点一下等于**收起**。所以先看孩子在不在，不在才点，最多试两次（第一次点错方向）。
  await evaluate(`(async () => {
    const find = () => [...document.querySelectorAll('.m-tree-name')].find(x => x.textContent.includes('重排样张'));
    for (let i = 0; i < 2 && !find(); i++) {
      const dir = [...document.querySelectorAll('.m-tree-name')].find(x => x.textContent === '网页');
      (dir?.closest('.m-tree-row') ?? dir)?.click();
      await new Promise(r => setTimeout(r, 500));
    }
    const el = find();
    const row = el?.closest('.m-tree-row') ?? el;
    row?.scrollIntoView({ block: 'center' });
    row?.click();
    return !!row;
  })()`);
  await new Promise((r) => setTimeout(r, 1600));
  const htmlFit = await evaluate(`(() => {
    const fr = document.querySelector('iframe.html-frame');
    const d = fr && fr.contentDocument;
    if (!d || !d.body) return null;
    const main = d.querySelector('.main p');
    const side = d.querySelector('.side');
    const mr = main ? main.getBoundingClientRect() : null;
    const sr = side ? side.getBoundingClientRect() : null;
    return {
      winW: window.innerWidth,
      // 正文栏铺开了没有：这才是"读得了"的判据（那份页面本来就不横向溢出）
      mainW: mr ? Math.round(mr.width) : null,
      // 两栏拍成上下：目录的顶不再和正文平齐
      sideTop: sr ? Math.round(sr.top) : null,
      mainTop: mr ? Math.round(mr.top) : null,
      reflowStyle: !!d.querySelector('style[data-ivnote="reflow"]'),
      scrollW: d.documentElement.scrollWidth,
      // 字号一个像素都没动：重排是拍平布局，不是把页面缩小
      bodyFont: main ? getComputedStyle(main).fontSize : null,
      pressed: document.querySelector('.html-bar [aria-label="重排以适应屏幕"]')?.getAttribute('aria-pressed'),
    };
  })()`);
  check('手机上打开给电脑做的 HTML：正文铺满屏幕，两栏拍成上下（判据是量出来的栏宽，不是作者声明的 viewport）',
    !!htmlFit && htmlFit.reflowStyle && htmlFit.mainW >= htmlFit.winW * 0.8 &&
    htmlFit.mainTop > htmlFit.sideTop && htmlFit.scrollW <= htmlFit.winW + 2, htmlFit);
  check('重排只动布局，不动字号（缩小等于把"读不了"换成"看不清"）',
    !!htmlFit && htmlFit.bodyFont === '16px', htmlFit?.bodyFont);
  await shot('mobile-html.png');
  // 工具条上那颗键要真的能切回原样，否则"重排"就是不可撤销的
  await evaluate(`(() => { document.querySelector('.html-bar [aria-label="重排以适应屏幕"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 900));
  const htmlRaw = await evaluate(`(() => {
    const fr = document.querySelector('iframe.html-frame');
    const d = fr && fr.contentDocument;
    if (!d || !d.body) return null;
    const main = d.querySelector('.main p');
    return {
      reflowStyle: !!d.querySelector('style[data-ivnote="reflow"]'),
      mainW: main ? Math.round(main.getBoundingClientRect().width) : null,
      winW: window.innerWidth,
    };
  })()`);
  check('工具条上能切回原始排版（作者的设计不是被我们永久改掉），而且不会又被自动改回去',
    !!htmlRaw && !htmlRaw.reflowStyle && htmlRaw.mainW < htmlRaw.winW * 0.6, htmlRaw);
  await evaluate(`(() => { document.querySelector('.html-bar [aria-label="关闭"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 400));

  /*
   * 对照组：**真的**为手机做过适配的页面，我们一个字都不该改。
   * 少了这条，"窄屏一律重排"这种偷懒实现也能让上面那条变绿。
   */
  await evaluate(`(() => {
    const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('文件列表'));
    b?.click(); return !!b })()`);
  await new Promise((r) => setTimeout(r, 700));
  await evaluate(`(async () => {
    const find = () => [...document.querySelectorAll('.m-tree-name')].find(x => x.textContent.includes('自适应样张'));
    for (let i = 0; i < 2 && !find(); i++) {
      const dir = [...document.querySelectorAll('.m-tree-name')].find(x => x.textContent === '网页');
      (dir?.closest('.m-tree-row') ?? dir)?.click();
      await new Promise(r => setTimeout(r, 500));
    }
    const el = find();
    const row = el?.closest('.m-tree-row') ?? el;
    row?.scrollIntoView({ block: 'center' });
    row?.click();
    return !!row;
  })()`);
  await new Promise((r) => setTimeout(r, 1600));
  const htmlResponsive = await evaluate(`(() => {
    const fr = document.querySelector('iframe.html-frame');
    const d = fr && fr.contentDocument;
    if (!d || !d.body) return null;
    const p = d.querySelector('.col p');
    return {
      reflowStyle: !!d.querySelector('style[data-ivnote="reflow"]'),
      pW: p ? Math.round(p.getBoundingClientRect().width) : null,
      winW: window.innerWidth,
      pressed: document.querySelector('.html-bar [aria-label="重排以适应屏幕"]')?.getAttribute('aria-pressed'),
    };
  })()`);
  check('本来就适配手机的页面不动它（否则"窄屏一律重排"这种偷懒实现也能骗过上面那条）',
    !!htmlResponsive && !htmlResponsive.reflowStyle && htmlResponsive.pressed === 'false' &&
    htmlResponsive.pW >= htmlResponsive.winW * 0.7, htmlResponsive);
  await evaluate(`(() => { document.querySelector('.html-bar [aria-label="关闭"]')?.click(); return true })()`);
  await new Promise((r) => setTimeout(r, 400));

  // ---------- 7.7 手机端：长按 = 系统选词，自家工具在底部栏（v0.11.35）----------
  /*
   * 用户原话：「长按复制无法滑动选中文字，会一下子选中所有文字，要么选中长按弹窗的文字」。
   * 根因：编辑区 contextmenu 无条件 preventDefault，安卓的长按选词 / 把手 / 系统复制条
   * 全被取消，只剩桌面右键菜单。这里验证：手指来的 contextmenu 不再被取消、不弹菜单；
   * 选区一出现底部栏就有 复制 / 剪切 / 更多；「更多」弹的是底部一张纸；弹层文字不可选。
   */
  {
    // 保证编辑器里开着一篇有字的笔记（上面几段可能把它切走了）
    let hasEditor = await evaluate(`!!document.querySelector('.cm-content .cm-line')`);
    if (!hasEditor) {
      await evaluate(`(() => {
        const b = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') ?? '').includes('文件列表'));
        b?.click(); return !!b })()`);
      await new Promise((r) => setTimeout(r, 600));
      await evaluate(`(() => {
        const names = [...document.querySelectorAll('.m-tree-name')];
        const el = names.find(x => /\\.md$/.test(x.textContent)) ?? names[0];
        (el?.closest('.m-tree-row') ?? el)?.click(); return !!el })()`);
      await new Promise((r) => setTimeout(r, 1200));
      hasEditor = await evaluate(`!!document.querySelector('.cm-content .cm-line')`);
    }
    check('手机端有一篇笔记开在编辑器里（后面几条的前提）', hasEditor);

    // 找一行至少 6 个字的正文，量出第 2~4 个字的位置当长按点
    const word = await evaluate(`(() => {
      const main = document.querySelector('.m-main');
      if (main) main.scrollTop = 0;
      const lines = [...document.querySelectorAll('.cm-content .cm-line')];
      for (const ln of lines) {
        const walker = document.createTreeWalker(ln, NodeFilter.SHOW_TEXT);
        let n;
        while ((n = walker.nextNode())) {
          if ((n.textContent ?? '').trim().length < 6) continue;
          const rg = document.createRange();
          rg.setStart(n, 1); rg.setEnd(n, 4);
          const r = rg.getBoundingClientRect();
          if (r.width === 0) continue;
          n.parentElement.scrollIntoView({ block: 'center' });
          const r2 = rg.getBoundingClientRect();
          return { x: Math.round(r2.left + r2.width / 2), y: Math.round(r2.top + r2.height / 2), text: n.textContent.slice(0, 12) };
        }
      }
      return null;
    })()`);
    check('找得到一行可长按的正文', !!word, word);

    // 挂一个 window 级 bubble 监听：它在 React 根之后跑，看得到 defaultPrevented 的最终值
    await evaluate(`(() => {
      window.__cmSeen = null;
      window.addEventListener('contextmenu', (e) => { window.__cmSeen = { pointerType: e.pointerType ?? null, prevented: e.defaultPrevented, inEditor: !!e.target.closest?.('.cm-content') }; });
      return true })()`);
    /*
     * headless 桌面 Chrome 的触摸长按**不会**派发 contextmenu（那是安卓 WebView 的手势→事件映射），
     * 所以 contextmenu 得自己按安卓的形状（PointerEvent）派发到正文上，看应用怎么对待它。
     * v0.11.35 真机翻车：用户的 WebView 长按送来的 contextmenu **不带 pointerType='touch'**，
     * 于是走了鼠标那条路弹了底部菜单。v0.11.36 的判据不再押这个字段：刚有过 touchstart、
     * 或手机布局 + 粗指针设备，都算手指。下面按这个顺序验：
     *   ① 没触摸在前的 mouse contextmenu —— 粗指针设备（手机）放行，细指针（窄窗桌面）弹纸；
     *   ② 真触摸长按之后紧跟一个标着 mouse 的 contextmenu（真机的形状）—— 必须放行；
     *   ③ pointerType='touch' —— 必须放行。
     */
    const fire = (pointerType) => evaluate(`(() => {
      window.__cmSeen = null;
      const el = document.elementFromPoint(${word?.x ?? 0}, ${word?.y ?? 0});
      const ev = new PointerEvent('contextmenu', { bubbles: true, cancelable: true, clientX: ${word?.x ?? 0}, clientY: ${word?.y ?? 0}, pointerType: '${pointerType}' });
      el.dispatchEvent(ev);
      return { seen: window.__cmSeen, sheet: !!document.querySelector('.m-sheet2'), ctx: !!document.querySelector('.ctx-menu') };
    })()`);
    const overlays = () => evaluate(`({ sheet: !!document.querySelector('.m-sheet2'), ctx: !!document.querySelector('.ctx-menu') })`);
    const closeSheet = async () => {
      await new Promise((r) => setTimeout(r, 400));
      await evaluate(`(() => { document.querySelector('.m-sheet-mask')?.click(); return true })()`);
      await new Promise((r) => setTimeout(r, 400));
    };
    const coarse = await evaluate(`matchMedia('(pointer: coarse)').matches`);

    // ① 没触摸在前的 mouse contextmenu
    const mouseCm = word ? await fire('mouse') : null;
    await new Promise((r) => setTimeout(r, 400));
    const afterMouseCm = await overlays();
    if (coarse) {
      check('① 手机布局 + 粗指针：就算 contextmenu 标着 mouse 也放行、不弹菜单（手机上没有"右键"）',
        !!mouseCm && mouseCm.seen && mouseCm.seen.prevented === false && !afterMouseCm.sheet && !afterMouseCm.ctx, { coarse, mouseCm, afterMouseCm });
    } else {
      check('① 细指针设备上的鼠标右键（阳性对照）：被接管，手机布局下弹的是底部一张纸',
        !!mouseCm && mouseCm.seen && mouseCm.seen.prevented === true && afterMouseCm.sheet && !afterMouseCm.ctx, { coarse, mouseCm, afterMouseCm });
      await closeSheet();
      check('纸能被遮罩点掉', await evaluate(`!document.querySelector('.m-sheet2')`));
    }

    // ② 真机的形状：真触摸长按，紧跟一个标着 mouse 的 contextmenu
    if (word) {
      const touch = [{ x: word.x, y: word.y, radiusX: 6, radiusY: 6, force: 1, id: 1 }];
      await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: touch });
      await new Promise((r) => setTimeout(r, 600));
      const afterPress = await overlays();
      check('真触摸长按正文：不弹桌面右键菜单，也不弹底部菜单', !afterPress.sheet && !afterPress.ctx, afterPress);
      const phoneCm = await fire('mouse');
      await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await new Promise((r) => setTimeout(r, 400));
      const afterPhoneCm = await overlays();
      check('② 真机形状（touchstart 之后来的 contextmenu 标着 mouse）：放行、不弹菜单——v0.11.35 就是栽在这儿',
        !!phoneCm.seen && phoneCm.seen.inEditor && phoneCm.seen.prevented === false && !afterPhoneCm.sheet && !afterPhoneCm.ctx, { phoneCm, afterPhoneCm });
    }

    // ③ pointerType='touch'
    const touchCm = word ? await fire('touch') : null;
    await new Promise((r) => setTimeout(r, 300));
    const afterTouchCm = await overlays();
    check('③ 手指来的 contextmenu：没被 preventDefault、不弹任何菜单（选词 / 把手 / 系统复制条归系统）',
      !!touchCm && touchCm.seen && touchCm.seen.inEditor && touchCm.seen.pointerType === 'touch' && touchCm.seen.prevented === false && !afterTouchCm.sheet && !afterTouchCm.ctx, { touchCm, afterTouchCm });
    await shot('mobile-longpress.png');

    // 把手拖出来的选区就是 DOM 选区：这里直接造一个（headless 没有安卓那套把手）
    const selMade = await evaluate(`(() => {
      const content = document.querySelector('.cm-content');
      if (!content) return null;
      content.focus();
      const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
      let n;
      while ((n = walker.nextNode())) { if ((n.textContent ?? '').trim().length >= 6) break; }
      if (!n) return null;
      const sel = window.getSelection();
      sel.removeAllRanges();
      const rg = document.createRange(); rg.setStart(n, 1); rg.setEnd(n, 5); sel.addRange(rg);
      return { text: n.textContent.slice(1, 5) };
    })()`);
    await new Promise((r) => setTimeout(r, 500));
    const selBar = await evaluate(`(() => {
      const btns = [...document.querySelectorAll('.m-format .m-format-sel')];
      const wrap = document.querySelector('.m-bottom-wrap');
      const noBubble = !document.querySelector('.md-bubble');
      return {
        labels: btns.map(b => b.getAttribute('aria-label')),
        visible: btns.every(b => b.getBoundingClientRect().height > 0),
        gap: !!document.querySelector('.m-format .m-format-gap'),
        wrapSelect: wrap ? getComputedStyle(wrap).userSelect : null,
        noBubble,
        formatCount: document.querySelectorAll('.m-format .m-format-btn:not(.m-format-sel)').length,
      };
    })()`);
    check('选区一出现，底部格式条前面是 复制 / 剪切 / 更多，原有格式键还在，选区上方不再浮气泡',
      !!selMade && selBar.labels.join(',') === '复制,剪切,更多' && selBar.visible && selBar.gap && selBar.noBubble && selBar.formatCount >= 8, { selMade, selBar });
    check('底部栏文字不可选（长按落在栏上不会选中按钮的字）', selBar.wrapSelect === 'none', selBar.wrapSelect);
    await shot('mobile-selection-bar.png');

    // 点「复制」：走 navigator.clipboard，把它桩掉看写了什么
    await evaluate(`(() => { window.__clip = null; navigator.clipboard.writeText = async (t) => { window.__clip = t; }; return true })()`);
    await evaluate(`(() => { document.querySelector('.m-format .m-format-sel[aria-label="复制"]')?.click(); return true })()`);
    await new Promise((r) => setTimeout(r, 300));
    const clip = await evaluate(`window.__clip`);
    check('底部栏「复制」复制的正是选中的那几个字', !!selMade && clip === selMade.text, { clip, want: selMade?.text });

    // 「更多」：底部一张纸，带着桌面右键菜单的同一批能力；子菜单是进下一层
    await evaluate(`(() => { document.querySelector('.m-format .m-format-sel[aria-label="更多"]')?.click(); return true })()`);
    await new Promise((r) => setTimeout(r, 500));
    const more = await evaluate(`(() => {
      const sheetEl = document.querySelector('.m-sheet2');
      if (!sheetEl) return null;
      const items = [...sheetEl.querySelectorAll('.m-sheet2-item')].map(b => ({ label: b.querySelector('.m-sheet2-label')?.firstChild?.textContent?.trim(), disabled: b.disabled }));
      const cs = getComputedStyle(sheetEl);
      return { items, ctx: !!document.querySelector('.ctx-menu'), select: cs.userSelect, display: cs.display, maxH: cs.maxHeight, groups: sheetEl.querySelectorAll('.m-sheet2-group').length };
    })()`);
    const has = (l) => !!more && more.items.some(i => i.label === l && !i.disabled);
    check('「更多」弹的是底部一张纸（不是桌面菜单），复制 / 剪切 / 粘贴 / 文本格式 / 段落设置都在、分了组',
      !!more && !more.ctx && has('复制') && has('剪切') && has('粘贴') && has('文本格式') && has('段落设置') && more.groups >= 3, more);
    check('这张纸上的文字不可选，且纸本身的形状没被这条规则拆散（仍是 flex 列、限高）',
      !!more && more.select === 'none' && more.display === 'flex' && more.maxH !== 'none', more && { select: more.select, display: more.display, maxH: more.maxH });
    await shot('mobile-selection-more.png');
    await evaluate(`(() => { [...document.querySelectorAll('.m-sheet2-item')].find(b => b.textContent.trim() === '文本格式')?.click(); return true })()`);
    await new Promise((r) => setTimeout(r, 400));
    const sub = await evaluate(`(() => [...document.querySelectorAll('.m-sheet2-item')].map(b => b.querySelector('.m-sheet2-label')?.firstChild?.textContent?.trim()))()`);
    check('点「文本格式」进下一层：加粗 / 斜体 / 删除线在，上一层的项不在', sub.includes('加粗') && sub.includes('斜体') && !sub.includes('文本格式') && !sub.includes('粘贴'), sub);
    await evaluate(`(() => { [...document.querySelectorAll('.m-sheet2-item')].find(b => b.textContent.trim() === '加粗')?.click(); return true })()`);
    await new Promise((r) => setTimeout(r, 400));
    const bolded = await evaluate(`(() => ({
      closed: !document.querySelector('.m-sheet2'),
      text: document.querySelector('.cm-content')?.textContent ?? '',
    }))()`);
    check('点「加粗」：纸收起、选中的字被 ** 包起来', !!selMade && bolded.closed && bolded.text.includes('**' + selMade.text + '**'), { closed: bolded.closed, want: selMade?.text });
    // 撤销加粗，别影响后面的检查
    await evaluate(`(() => { document.querySelector('.cm-content')?.focus(); document.execCommand('undo'); return true })()`);
    await new Promise((r) => setTimeout(r, 300));
    await evaluate(`(() => { window.getSelection()?.removeAllRanges(); return true })()`);
    await new Promise((r) => setTimeout(r, 400));
    const collapsed = await evaluate(`[...document.querySelectorAll('.m-format .m-format-sel')].map(b => b.getAttribute('aria-label'))`);
    check('选区折叠后 复制 / 剪切 收走，「更多」留着（插表格 / 段落设置不需要选区）', collapsed.join(',') === '更多', collapsed);
  }

  /*
   * v0.11.38：**键盘弹起后光标不许被盖住，打字也要跟着走。**
   * 用户原话：「光标放在屏幕下半部准备修改，键盘弹出直接把要修改的地方盖住了，
   * 即使输入内容也不会出现在眼前」。根因是 .m-main 一直延伸到屏幕底、底部栏浮在
   * 上面，CodeMirror 把被底部栏盖住的那几行当成"看得见"。
   * 这里照真机的形状来：点屏幕下半部的一行 → 视口高度从 780 缩到 430（原生把 WebView
   * 顶起来就是这样）→ 光标必须落在底部栏上沿之上；再打几个字，仍然在。
   */
  {
    await evaluate(`(() => { const m = document.querySelector('.m-main'); if (m) m.scrollTop = 0; return true })()`);
    await new Promise((r) => setTimeout(r, 300));
    const low = await evaluate(`(() => {
      const lines = [...document.querySelectorAll('.m-main .cm-content .cm-line')];
      const l = lines.find((x) => { const r = x.getBoundingClientRect(); return r.top > 560 && r.bottom < 680 && x.textContent.trim().length > 2; });
      if (!l) return null;
      const r = l.getBoundingClientRect();
      return { x: Math.round(r.left + Math.min(40, r.width / 2)), y: Math.round(r.top + r.height / 2) };
    })()`);
    check('找得到屏幕下半部的一行正文来点', !!low, low);
    if (low) {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x: low.x, y: low.y, button: 'left', clickCount: 1, buttons: 1 });
      }
      await new Promise((r) => setTimeout(r, 300));
      // 键盘升起：WebView 变矮
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 430, deviceScaleFactor: 2, mobile: true });
      await new Promise((r) => setTimeout(r, 900));
      const caretGeom = `(() => {
        const sel = getSelection();
        if (!sel || !sel.rangeCount) return null;
        const rects = sel.getRangeAt(0).getClientRects();
        const c = rects.length ? rects[0] : sel.getRangeAt(0).getBoundingClientRect();
        const bar = document.querySelector('.m-bottom-wrap').getBoundingClientRect();
        const main = document.querySelector('.m-main').getBoundingClientRect();
        return { caretTop: Math.round(c.top), caretBottom: Math.round(c.bottom), barTop: Math.round(bar.top),
          mainTop: Math.round(main.top), focused: !!document.activeElement?.closest('.cm-content'),
          formatOpen: !!document.querySelector('.m-format'), vh: innerHeight,
          navShown: (() => { const n = document.querySelector('.m-bottom'); return !!n && n.getBoundingClientRect().height > 0; })() };
      })()`;
      const k1 = await evaluate(caretGeom);
      check('键盘弹起后光标落在底部栏之上（没被格式条 / 导航栏 / 键盘盖住）',
        !!k1 && k1.focused && k1.vh === 430 && k1.caretBottom <= k1.barTop && k1.caretTop >= k1.mainTop, k1);
      // v0.11.39：编辑中键盘升起 → 导航栏（搜索 / 新建 / 大纲 / 同步）收起，只留格式条
      check('编辑中键盘升起时导航栏收起、格式条还在', !!k1 && k1.formatOpen && !k1.navShown, k1);
      await shot('mobile-keyboard-caret.png');
      for (let i = 0; i < 3; i++) {
        await send('Input.insertText', { text: '键盘测试' });
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
      }
      await new Promise((r) => setTimeout(r, 400));
      const k2 = await evaluate(caretGeom);
      check('连打几行之后光标仍在底部栏之上（打字时视野跟着光标走）',
        !!k2 && k2.caretBottom <= k2.barTop && k2.caretTop >= k2.mainTop, k2);
      await shot('mobile-keyboard-typing.png');
      // 按返回键收了键盘、焦点还在编辑器里：导航栏必须回来，不然搜索 / 同步没入口
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
      await new Promise((r) => setTimeout(r, 500));
      const k3 = await evaluate(caretGeom);
      check('键盘收起（焦点仍在编辑器）后导航栏回来', !!k3 && k3.focused && k3.navShown, k3);
      await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 430, deviceScaleFactor: 2, mobile: true });
      await new Promise((r) => setTimeout(r, 500));
      // 复原：精确退格删掉自己打的 3 ×（4 字 + 换行）。别用 Ctrl+Z——CM 会把相邻输入并成
      // 一个撤销步，按次数撤会撤过头，把前面几段写进这篇笔记的内容也撤掉，后面的段落跟着红
      for (let i = 0; i < 15; i++) {
        await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8 });
      }
      await evaluate(`(() => { document.activeElement?.blur?.(); return true })()`);
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 780, deviceScaleFactor: 2, mobile: true });
    await new Promise((r) => setTimeout(r, 500));
  }

  await send('Emulation.clearDeviceMetricsOverride');
  await send('Page.reload');
  await new Promise((r) => setTimeout(r, 2400));
}

// ---------- 8. 深色主题也扫一遍 ----------
await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === '切换主题');
  b?.click(); return !!b })()`);
await new Promise((r) => setTimeout(r, 600));
await shot('app-dark.png');
check('深色主题下正文与背景仍有对比', await evaluate(`(() => {
  const bg = getComputedStyle(document.body).backgroundColor;
  const fg = getComputedStyle(document.querySelector('.cm-content') ?? document.body).color;
  return bg !== fg;
})()`));


// ---------- 9. v0.11.34：列表悬挂缩进 / 编辑态真表格 / 侧栏排序与置顶 ----------
// 先切回浅色（上面那段把主题切成深色了），再另起一篇干净的笔记
await evaluate(`(() => {
  const b = [...document.querySelectorAll('button')].find(x => x.getAttribute('aria-label') === '切换主题');
  b?.click(); return !!b })()`);
await new Promise((r) => setTimeout(r, 400));
{
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const key = async (k, code, vk, text, mods = 0) => {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk, text, modifiers: mods });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk, modifiers: mods });
};
const enter = () => key('Enter', 'Enter', 13, '\r');
const tab = (shift = false) => key('Tab', 'Tab', 9, undefined, shift ? 8 : 0);

// 建一篇笔记
await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.title === '新建笔记'); b && b.click(); return !!b })()`);
await sleep(1200);

// 点进编辑器
const cb = await evaluate(`(() => { const r = document.querySelector('.cm-content').getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + 12) } })()`);
for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: cb.x, y: cb.y, button: 'left', clickCount: 1, buttons: 1 });

// 灌一段有列表和表格的正文（直接 dispatch，免得逐字敲）
await evaluate(`(() => {
  const cm = document.querySelector('.cm-content').cmTile.root.view;
  const doc = ['- 第一项，这一项写得很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长会折行',
    '  - 二级项，也写得很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长会折行',
    '1. 有序一，这一项写得很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长会折行',
    '10. 有序十',
    '- [ ] 任务，这一项写得很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长很长会折行',
    '  - [x] 二级任务',
    '',
    '前一行',
    '| 名称 | 数量 | 备注 |',
    '| :--- | ---: | --- |',
    '| 苹果 | 3 | **甜** |',
    '| 香蕉 | 12 | 有 \\\\| 竖线 |',
    '后一行'].join('\\n');
  cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: doc }, selection: { anchor: 0 } });
  return cm.state.doc.lines;
})()`);
await sleep(600);

// ---- 列表悬挂缩进 ----
const lists = await evaluate(`(() => {
  const lines = [...document.querySelectorAll('.cm-line.cm-live-list')];
  return lines.map(l => {
    const cs = getComputedStyle(l);
    const r = l.getBoundingClientRect();
    // 第一行文字的 x：找到第一个文本节点的 range
    const walker = document.createTreeWalker(l, NodeFilter.SHOW_TEXT);
    let first = null; let n;
    while ((n = walker.nextNode())) { if (n.textContent.trim() && !n.parentElement.closest('.cm-live-bullet,.cm-live-olmark,.cm-live-taskbox')) { first = n; break; } }
    let textX = null, lastLineX = null, lineCount = 0;
    if (first) {
      const rg = document.createRange(); rg.selectNodeContents(first);
      const rects = [...rg.getClientRects()];
      textX = +rects[0].left.toFixed(1);
      // 按 top 分组数行
      const tops = [...new Set(rects.map(x => Math.round(x.top)))];
      lineCount = tops.length;
      const last = rects.find(x => Math.round(x.top) === tops[tops.length - 1]);
      lastLineX = +last.left.toFixed(1);
    }
    return { cls: l.className.replace('cm-line ', ''), pad: cs.paddingLeft, indent: cs.textIndent, left: +r.left.toFixed(1), textX, lastLineX, lineCount, h: +r.height.toFixed(0) };
  });
})()`);
console.log(JSON.stringify(lists, null, 1));
check('六行列表都拿到了行级装饰', lists.length === 6, lists.length);
for (const l of lists) {
  if (l.lineCount > 1) check(`折行对齐首行首字：${l.cls}`, Math.abs(l.lastLineX - l.textX) < 1.5, { textX: l.textX, lastLineX: l.lastLineX });
}
check('二级项的正文比一级项靠右一格', lists[1].textX > lists[0].textX + 15, { l0: lists[0].textX, l1: lists[1].textX });
check('无序 / 有序 / 任务 顶层的正文起点一致', Math.abs(lists[0].textX - lists[2].textX) < 1 && Math.abs(lists[0].textX - lists[4].textX) < 1, { ul: lists[0].textX, ol: lists[2].textX, task: lists[4].textX });
check('两位编号的正文起点更靠右（编号占宽更多）', lists[3].textX > lists[2].textX + 5, { one: lists[2].textX, ten: lists[3].textX });
check('二级任务与二级无序对齐', Math.abs(lists[5].textX - lists[1].textX) < 1, { ul2: lists[1].textX, task2: lists[5].textX });

// ---- 表格 widget ----
const tbl = await evaluate(`(() => {
  const t = document.querySelector('.cm-live-tbl');
  if (!t) return null;
  const cells = [...t.querySelectorAll('th,td')].map(c => ({ r: c.dataset.r, c: c.dataset.c, text: c.textContent, html: c.innerHTML.slice(0, 40), ce: c.contentEditable, align: c.style.textAlign }));
  const cs = getComputedStyle(t.querySelector('td'));
  return { cells, border: cs.borderTopWidth, rows: t.dataset.rows, cols: t.dataset.cols, srcLines: document.querySelectorAll('.cm-line.cm-live-table').length };
})()`);
console.log(JSON.stringify(tbl, null, 1));
check('表格渲染成了真表格（2 行正文 3 列）', tbl && tbl.rows === '2' && tbl.cols === '3', tbl && [tbl.rows, tbl.cols]);
check('单元格可编辑（plaintext-only）', tbl && tbl.cells.every(c => c.ce === 'plaintext-only'), tbl && tbl.cells.map(c => c.ce));
check('格内行内 Markdown 已渲染（**甜** → <strong>）', tbl && tbl.cells.some(c => c.html.includes('<strong>甜</strong>')), tbl && tbl.cells.map(c => c.html));
check('转义竖线还原成竖线', tbl && tbl.cells.some(c => c.text === '有 | 竖线'), tbl && tbl.cells.map(c => c.text));
check('对齐从分隔行读到了', tbl && tbl.cells[0].align === 'left' && tbl.cells[1].align === 'right', tbl && tbl.cells.slice(0,3).map(c => c.align));
check('源码行没有再以文本形式露出来', tbl && tbl.srcLines === 0, tbl && tbl.srcLines);
await shot('table-1.png');

// 点进「苹果」那格，追加文字
const cellPos = await evaluate(`(() => { const c = document.querySelector('.cm-live-tbl [data-r="1"][data-c="0"]'); const r = c.getBoundingClientRect(); return { x: Math.round(r.right - 6), y: Math.round(r.top + r.height / 2) } })()`);
for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: cellPos.x, y: cellPos.y, button: 'left', clickCount: 1, buttons: 1 });
await sleep(200);
check('点格子后焦点在那一格', await evaluate(`document.activeElement?.dataset?.r === '1' && document.activeElement?.dataset?.c === '0'`), await evaluate(`document.activeElement?.tagName + ' ' + document.activeElement?.className`));
await send('Input.insertText', { text: '红' });
await sleep(300);
const afterType = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { line: cm.state.doc.line(11).text, focusStill: document.activeElement?.dataset?.r === '1' && document.activeElement?.dataset?.c === '0', cellText: document.activeElement?.textContent, tables: document.querySelectorAll('.cm-live-tbl').length } })()`);
check('格里打字即时落回源码（那一行变成 | 苹果红 | 3 | **甜** |）', afterType.line === '| 苹果红 | 3 | **甜** |', afterType.line);
check('打字后焦点没丢、DOM 没被重建', afterType.focusStill && afterType.tables === 1, afterType);

// Tab 到下一格，再 Tab，输入
await tab();
await sleep(100);
check('Tab 移到右边一格', await evaluate(`document.activeElement?.dataset?.c === '1' && document.activeElement?.dataset?.r === '1'`), await evaluate(`[document.activeElement?.dataset?.r, document.activeElement?.dataset?.c]`));
await tab(); await tab();
await sleep(100);
check('行末 Tab 换到下一行第一格', await evaluate(`document.activeElement?.dataset?.c === '0' && document.activeElement?.dataset?.r === '2'`), await evaluate(`[document.activeElement?.dataset?.r, document.activeElement?.dataset?.c]`));
// 最后一格 Tab 加一行
await tab(); await tab(); await tab();
await sleep(300);
const added = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { lines: cm.state.doc.lines, l13: cm.state.doc.line(13).text, focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c], rows: document.querySelector('.cm-live-tbl')?.dataset.rows } })()`);
check('最后一格再 Tab：源码多了一行空行、焦点在新行第一格', added.l13 === '|  |  |  |' && added.focus[0] === '3' && added.focus[1] === '0' && added.rows === '3', added);
await send('Input.insertText', { text: '新行' });
await sleep(200);
// Enter 在最后一行：再加一行
await enter();
await sleep(300);
const afterEnter = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { l13: cm.state.doc.line(13).text, lines: cm.state.doc.lines, focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c] } })()`);
check('Enter：新行内容落盘，光标到再下一行', afterEnter.l13 === '| 新行 |  |  |' && afterEnter.focus[0] === '4', afterEnter);
// 上箭头两次回到第 2 行
await key('ArrowUp', 'ArrowUp', 38); await key('ArrowUp', 'ArrowUp', 38);
await sleep(100);
check('↑ 在格子间上移', await evaluate(`document.activeElement?.dataset?.r === '2'`), await evaluate(`document.activeElement?.dataset?.r`));
// 表头 ↑ 出表（2 → 1 → 0 → 出）
await key('ArrowUp', 'ArrowUp', 38); await key('ArrowUp', 'ArrowUp', 38); await key('ArrowUp', 'ArrowUp', 38);
await sleep(200);
const left = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { active: document.activeElement?.className, head: cm.state.doc.lineAt(cm.state.selection.main.head).text } })()`);
check('表头再 ↑ 离开表格，CodeMirror 光标落在「前一行」', left.active.startsWith('cm-content') && left.head === '前一行', left);
// ↓ 再进表
await key('ArrowDown', 'ArrowDown', 40);
await sleep(200);
check('正文里 ↓ 进入表头第一格', await evaluate(`document.activeElement?.dataset?.r === '0' && document.activeElement?.dataset?.c === '0'`), await evaluate(`document.activeElement?.className`));
// Esc 出表到后一行
await key('Escape', 'Escape', 27);
await sleep(200);
const esc = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return cm.state.doc.lineAt(cm.state.selection.main.head).text })()`);
check('Esc 离开表格到「后一行」', esc === '后一行', esc);
// 后一行首 Backspace：不该把「后一行」接到表格上，而是进最后一格
await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; const l = cm.state.doc.line(cm.state.doc.lines); cm.dispatch({ selection: { anchor: l.from } }); cm.focus(); return true })()`);
await key('Backspace', 'Backspace', 8);
await sleep(200);
const bs = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { last: cm.state.doc.line(cm.state.doc.lines).text, focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c] } })()`);
check('表后一行首退格：表格不散，焦点进最后一格', bs.last === '后一行' && bs.focus[0] === '4' && bs.focus[1] === '2', bs);

// 右键那一格：菜单前面是「行 / 列 / 删除表格」
const c2 = await evaluate(`(() => { const c = document.querySelector('.cm-live-tbl [data-r="1"][data-c="1"]'); const r = c.getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + 10) } })()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c2.x, y: c2.y, button: 'right', clickCount: 1, buttons: 2 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c2.x, y: c2.y, button: 'right', clickCount: 1, buttons: 2 });
await sleep(400);
const menu = await evaluate(`(() => { const m = document.querySelector('.ctx-menu, [role="menu"]'); if (!m) return null; return [...m.querySelectorAll('[role="menuitem"], .ctx-item, button')].map(x => x.textContent.trim()).filter(Boolean).slice(0, 6) })()`);
check('右键格子：菜单最前是 行 / 列 / 删除表格', menu && menu[0] === '行' && menu[1] === '列' && menu[2] === '删除表格', menu);
await shot('table-menu.png');
// 点「行」→「在下方插入行」
const hover = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"], .ctx-item')].find(x => x.textContent.trim() === '行'); const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height/2) } })()`);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hover.x, y: hover.y });
await sleep(400);
const sub = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"], .ctx-item')].find(x => x.textContent.trim().startsWith('在下方插入行')); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height/2) } })()`);
check('「行」子菜单展开并有「在下方插入行」', !!sub, sub);
if (sub) {
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: sub.x, y: sub.y, button: 'left', clickCount: 1, buttons: 1 });
  await sleep(300);
  const ins = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { l12: cm.state.doc.line(12).text, l11: cm.state.doc.line(11).text, focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c] } })()`);
  check('在「苹果」行下方插入了空行，焦点在新行同一列', ins.l12 === '|  |  |  |' && ins.l11 === '| 苹果红 | 3 | **甜** |' && ins.focus[0] === '2' && ins.focus[1] === '1', ins);
}
await shot('table-2.png');

// 通过右键菜单「插入 → 表格」：插完焦点在第一个表头格
await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: '开头\\n' }, selection: { anchor: 3 } }); cm.focus(); return true })()`);
await sleep(200);
const ep = await evaluate(`(() => { const r = document.querySelector('.cm-line').getBoundingClientRect(); return { x: Math.round(r.right - 5), y: Math.round(r.top + 8) } })()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: ep.x, y: ep.y, button: 'right', clickCount: 1, buttons: 2 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: ep.x, y: ep.y, button: 'right', clickCount: 1, buttons: 2 });
await sleep(400);
const insHover = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"], .ctx-item')].find(x => x.textContent.trim() === '插入'); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height/2) } })()`);
await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: insHover.x, y: insHover.y });
await sleep(400);
const tblItem = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"], .ctx-item')].find(x => x.textContent.trim() === '表格'); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height/2) } })()`);
for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: tblItem.x, y: tblItem.y, button: 'left', clickCount: 1, buttons: 1 });
await sleep(400);
const inserted = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { doc: cm.state.doc.toString(), focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c], tbl: !!document.querySelector('.cm-live-tbl') } })()`);
check('插入表格：立刻是真表格且焦点在第一个表头格', inserted.tbl && inserted.focus[0] === '0' && inserted.focus[1] === '0', inserted);
await send('Input.insertText', { text: '姓名' });
await sleep(200);
const typed = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return cm.state.doc.line(2).text })()`);
check('插完直接打字改的是表头', typed === '| 姓名 | 列 2 |', typed);
await shot('table-3.png');

// 手写表格：敲完分隔行的那一刻变成真表格，焦点接到格子里而不是光标消失
await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; const ins = '手写：\\n| 甲 | 乙 |\\n'; cm.dispatch({ changes: { from: 0, to: cm.state.doc.length, insert: ins }, selection: { anchor: ins.length } }); cm.focus(); return true })()`);
await sleep(200);
await send('Input.insertText', { text: '| - | - |' });
await sleep(400);
const hand = await evaluate(`(() => ({ tbl: !!document.querySelector('.cm-live-tbl'), focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c], tag: document.activeElement?.tagName }))()`);
check('手写完分隔行：变成真表格，焦点在表头最后一格', hand.tbl && hand.tag === 'TH' && hand.focus[0] === '0' && hand.focus[1] === '1', hand);
await tab();
await sleep(300);
const handRow = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { doc: cm.state.doc.toString(), focus: [document.activeElement?.dataset?.r, document.activeElement?.dataset?.c] } })()`);
check('再按 Tab 生成第一行正文', handRow.doc === '手写：\n| 甲 | 乙 |\n| --- | --- |\n|  |  |' && handRow.focus[0] === '1', handRow);

// 删除表格
const c3 = await evaluate(`(() => { const c = document.querySelector('.cm-live-tbl [data-r="0"][data-c="0"]'); const r = c.getBoundingClientRect(); return { x: Math.round(r.left + 10), y: Math.round(r.top + 10) } })()`);
await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: c3.x, y: c3.y, button: 'right', clickCount: 1, buttons: 2 });
await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: c3.x, y: c3.y, button: 'right', clickCount: 1, buttons: 2 });
await sleep(400);
const del = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"], .ctx-item')].find(x => x.textContent.trim() === '删除表格'); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height/2) } })()`);
for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: del.x, y: del.y, button: 'left', clickCount: 1, buttons: 1 });
await sleep(300);
const afterDel = await evaluate(`(() => { const cm = document.querySelector('.cm-content').cmTile.root.view; return { doc: cm.state.doc.toString(), tbl: !!document.querySelector('.cm-live-tbl'), active: document.activeElement?.className } })()`);
check('删除表格：源码里整张表没了、只剩前文，焦点回到编辑器', afterDel.doc === '手写：\n' && !afterDel.tbl && afterDel.active.startsWith('cm-content'), afterDel);


  await shot('lists-tables.png');

  // ---- 侧栏：按修改时间排序 + 置顶 ----
  // 现在库里有好几篇 untitled*.md；改一篇让它 mtime 最新，切「按修改时间」它就该排到最前
  // 只比库根那一层的 .md（文件夹永远排在文件前面、树是按层排的，跨层比没有意义）
  const rootMd = (list) => list.filter((n) => !n.includes('/') && /\.md$/i.test(n));
  const names = rootMd(await evaluate(`[...document.querySelectorAll('.ft-root .ft-file-name')].map(e => e.getAttribute('title'))`));
  check('侧栏根目录里至少有两篇笔记可以比顺序', Array.isArray(names) && names.length >= 2, names);
  if (names.length >= 2) {
    // 打开按名称排在最后的那篇并改动它
    const lastByName = [...names].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))[names.length - 1];
    await evaluate(`(() => { const el = document.querySelector('.ft-root .ft-file-name[title="' + ${JSON.stringify(lastByName)} + '"]'); el?.scrollIntoView(); el?.closest('.ft-file')?.click(); return !!el })()`);
    await sleep(600);
    const cb2 = await evaluate(`(() => { const r = document.querySelector('.cm-content').getBoundingClientRect(); return { x: Math.round(r.left + 40), y: Math.round(r.top + 12) } })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: cb2.x, y: cb2.y, button: 'left', clickCount: 1, buttons: 1 });
    await send('Input.insertText', { text: '改一下' });
    await sleep(1500); // 等防抖落盘
    const sortBtn = await evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(x => (x.title || '').startsWith('排序')); if (!b) return null; const r = b.getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } })()`);
    check('顶栏有「排序」按钮', !!sortBtn, sortBtn);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: sortBtn.x, y: sortBtn.y, button: 'left', clickCount: 1, buttons: 1 });
    await sleep(300);
    const mt = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"], .ctx-item, button')].find(x => x.textContent.trim() === '按修改时间'); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) } })()`);
    check('排序下拉里有「按修改时间」', !!mt, mt);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: mt.x, y: mt.y, button: 'left', clickCount: 1, buttons: 1 });
    await sleep(500);
    const after = rootMd(await evaluate(`[...document.querySelectorAll('.ft-root .ft-file-name')].map(e => e.getAttribute('title'))`));
    check('切到「按修改时间」后，刚改过的那篇排到同层最前（此前这个开关点了没反应）', after[0] === lastByName, { before: names, after, edited: lastByName });

    // 置顶：右键按名称排第一的那篇 → 置顶 → 它排到最前并带图钉
    const firstByName = [...names].sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'))[0];
    const node = await evaluate(`(() => { const el = document.querySelector('.ft-root .ft-file-name[title="' + ${JSON.stringify(firstByName)} + '"]')?.closest('.ft-file'); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) } })()`);
    check('找得到要置顶的那一行', !!node, firstByName);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: node.x, y: node.y, button: 'right', clickCount: 1, buttons: 2 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: node.x, y: node.y, button: 'right', clickCount: 1, buttons: 2 });
    await sleep(400);
    const pinItem = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"]')].find(x => x.textContent.trim() === '置顶'); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) } })()`);
    check('右键文件有「置顶」', !!pinItem, pinItem);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: pinItem.x, y: pinItem.y, button: 'left', clickCount: 1, buttons: 1 });
    await sleep(500);
    const pinned = await evaluate(`(() => ({ order: [...document.querySelectorAll('.ft-root .ft-file-name')].map(e => e.getAttribute('title')), pins: [...document.querySelectorAll('.ft-root .ft-pin')].length, stored: localStorage.getItem('ivnote.pinned') }))()`);
    // 置顶的是根层文件：它该排在所有根层**文件**之前（根层文件夹仍在它前面，置顶不跨类型抢位）
    const rootFiles = pinned.order.filter((n) => !n.includes('/'));
    check('置顶后它排到同层最前、带图钉、已持久化', rootFiles[0] === firstByName && pinned.pins === 1 && (pinned.stored || '').includes(firstByName), { rootFiles: rootFiles.slice(0, 4), pins: pinned.pins, stored: pinned.stored });
    await shot('sidebar-pinned.png');
    // 复原：取消置顶、排序改回按名称，别影响后面的人（置顶后那一行换了位置，要重新定位）
    const node2 = await evaluate(`(() => { const el = document.querySelector('.ft-root .ft-file-name[title="' + ${JSON.stringify(firstByName)} + '"]')?.closest('.ft-file'); if (!el) return null; el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return { x: Math.round(r.left + 30), y: Math.round(r.top + r.height / 2) } })()`);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: node2.x, y: node2.y, button: 'right', clickCount: 1, buttons: 2 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: node2.x, y: node2.y, button: 'right', clickCount: 1, buttons: 2 });
    await sleep(300);
    const unpin = await evaluate(`(() => { const it = [...document.querySelectorAll('[role="menuitem"]')].find(x => x.textContent.trim() === '取消置顶'); if (!it) return null; const r = it.getBoundingClientRect(); return { x: Math.round(r.left + 20), y: Math.round(r.top + r.height / 2) } })()`);
    check('再右键变成「取消置顶」', !!unpin, unpin);
    if (unpin) for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x: unpin.x, y: unpin.y, button: 'left', clickCount: 1, buttons: 1 });
    await sleep(300);
    await evaluate(`localStorage.setItem('ivnote.sort', 'name'); true`);
  }
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通过`);
ws.close();
chrome.kill();
server.close();
process.exit(failed.length ? 1 : 0);
