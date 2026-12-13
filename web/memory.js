/* The memory chain: papers, concepts and the relations between them, assembled
   from every saved reading route. Nothing here calls a model. */
const MEMORY_COLORS = {prerequisite: '#6b7fd7', core: '#8b5cf6', method: '#0e9f8a', evidence: '#d98b1f', result: '#c94f6d', term: '#8a94a6',
  'part-of': '#0e9f8a', 'leads-to': '#8b5cf6', contrasts: '#c94f6d', supports: '#4f9d69', applies: '#d98b1f'};
const MEMORY_KIND_LABELS = {prerequisite: '前置', core: '核心', method: '方法', evidence: '证据', result: '结论', term: '术语'};
const MEMORY_RELATION_LABELS = {prerequisite: '前置', 'part-of': '组成', 'leads-to': '导出', contrasts: '对比', supports: '支持', applies: '应用', mentions: '讲到'};
const memory = {data: null, graph: null, nodes: [], links: [], query: '', paper: '', types: new Set(), selected: null, hover: null, request: 0, fitted: false};
let memoryLibraryPromise = null;

function memoryMessage(message = '', failed = false) {
  const box = $('#memory-message');
  if (!box) return;
  box.textContent = message;
  box.classList.toggle('hidden', !message);
  box.classList.toggle('failed', failed);
}

function memoryLibrary() {
  // Loaded on first visit: the graph component is only needed on this page.
  memoryLibraryPromise ||= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/static/vendor/force-graph/force-graph.min.js';
    script.onload = () => (window.ForceGraph ? resolve() : reject(new Error('关系图组件没有加载，请刷新页面重试。')));
    script.onerror = () => { memoryLibraryPromise = null; reject(new Error('关系图组件没有加载，请刷新页面重试。')); };
    document.head.append(script);
  });
  return memoryLibraryPromise;
}

function memoryTheme() {
  const css = getComputedStyle(document.documentElement);
  return {ink: css.getPropertyValue('--theme-ink').trim(), muted: css.getPropertyValue('--theme-muted').trim(),
    border: css.getPropertyValue('--theme-border').trim(), paper: css.getPropertyValue('--theme-paper').trim()};
}

async function memoryRoute() {
  const request = ++memory.request;
  memory.paper = new URLSearchParams(location.hash.split('?')[1] || '').get('paper') || '';
  $('#memory-canvas').innerHTML = '';
  $('#memory-panel').innerHTML = '<p class="desk-loading" role="status">正在读取…</p>';
  memoryMessage('正在汇合各篇论文的阅读路线…');
  try {
    const data = await getJson('/api/memory');
    if (request !== memory.request) return;
    memory.data = data;
    memory.types = new Set(data.relations.map(r => r.id));
    renderMemoryShell();
    if (!data.concepts.length) {
      $('#memory-canvas').innerHTML = `<div class="memory-empty"><h3>记忆链会随着阅读生长</h3><p>每为一篇论文规划阅读路线，这篇论文的概念和它们之间的关系就会加入这里。同一个概念出现在多篇论文里时，它会成为连接这些论文的结点。</p><button class="primary-button" data-memory-library>去文献库选一篇论文</button></div>`;
      $('#memory-panel').innerHTML = '';
      memoryMessage('');
      return;
    }
    await memoryLibrary();
    if (request !== memory.request) return;
    memorySetScope(memory.paper);
    memoryMessage('');
  } catch (error) {
    if (request === memory.request) memoryMessage(`读取记忆链失败：${error.message}`, true);
  }
}

function renderMemoryShell() {
  const data = memory.data;
  $('#memory-counts').textContent = `${data.papers.length} 篇论文 · ${data.concepts.length} 个概念 · ${data.links.length} 条关系`;
  const routed = data.papers.filter(p => p.routed), rest = data.papers.filter(p => !p.routed);
  const option = p => `<option value="${escapeHtml(p.key)}" ${p.key === memory.paper ? 'selected' : ''}>${escapeHtml(p.title)}</option>`;
  $('#memory-paper').innerHTML = `<option value="">全部论文</option>${routed.length ? `<optgroup label="已有阅读路线">${routed.map(option).join('')}</optgroup>` : ''}${rest.length ? `<optgroup label="仅有术语或精讲">${rest.map(option).join('')}</optgroup>` : ''}`;
  $('#memory-legend').innerHTML = `<div class="memory-kinds">${Object.entries(MEMORY_KIND_LABELS).map(([kind, label]) => `<span><i style="--hue:${MEMORY_COLORS[kind]}"></i>${label}</span>`).join('')}</div>
    <div class="memory-relations" role="group" aria-label="显示的关系类型">${data.relations.map(r => `<button type="button" data-memory-type="${r.id}" aria-pressed="${memory.types.has(r.id)}" style="--hue:${MEMORY_COLORS[r.id] || MEMORY_COLORS.term}">${escapeHtml(r.label)}</button>`).join('')}</div>`;
  $('#memory-search').value = memory.query;
}

/* One network per scope: every concept, or the concepts of one paper with the paper in the middle. */
function memorySetScope(paperKey) {
  const data = memory.data, paper = data.papers.find(p => p.key === paperKey);
  memory.paper = paper ? paper.key : '';
  $('#memory-paper').value = memory.paper;
  const concepts = data.concepts.filter(c => !memory.paper || c.papers[memory.paper] || c.lessons.includes(memory.paper));
  const nodes = concepts.map(c => ({id: `c:${c.id}`, concept: c, label: c.term, size: 6 + 2.6 * Math.sqrt(Math.max(1, c.size)), search: [c.term, c.zh, ...c.aliases].join(' ').toLowerCase()}));
  const seen = new Map();
  for (const link of data.links) {
    if (memory.paper && link.paper !== memory.paper) continue;
    const id = `${link.source}|${link.target}|${link.type}`;
    if (!seen.has(id)) seen.set(id, {id: `r:${seen.size}`, source: `c:${link.source}`, target: `c:${link.target}`, type: link.type, facts: []});
    seen.get(id).facts.push(link);
  }
  const links = [...seen.values()];
  if (memory.paper) {
    const info = data.papers.find(p => p.key === memory.paper);
    nodes.push({id: `p:${memory.paper}`, paper: info, label: info.title, size: 9, search: info.title.toLowerCase()});
    for (const c of concepts) links.push({id: `m:${c.id}`, source: `p:${memory.paper}`, target: `c:${c.id}`, type: 'mentions', facts: []});
  }
  Object.assign(memory, {nodes, links, selected: null, hover: null, fitted: false});
  if (!memory.graph) {
    memory.graph = new window.ForceGraph($('#memory-canvas'))
      .nodeId('id').linkSource('source').linkTarget('target')
      .nodeCanvasObject(memoryDrawNode)
      .nodePointerAreaPaint((node, color, ctx) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(node.x, node.y, node.size + 5, 0, 2 * Math.PI); ctx.fill(); })
      .linkLineDash(link => link.type === 'mentions' ? [4, 4] : null)
      .linkWidth(link => memoryLinkLit(link) ? 1.8 : 1)
      .linkColor(link => memoryLinkLit(link) ? MEMORY_COLORS[link.type] || MEMORY_COLORS.term : `${MEMORY_COLORS[link.type] || MEMORY_COLORS.term}${memory.hover || memory.selected || memory.query ? '26' : '99'}`)
      .linkVisibility(link => memory.types.has(link.type))
      .linkDirectionalArrowLength(link => link.type === 'mentions' ? 0 : 3.5)
      .linkDirectionalArrowRelPos(1)
      .linkCanvasObjectMode(() => 'after')
      .linkCanvasObject(memoryDrawLinkLabel)
      .onNodeHover(node => { memory.hover = node; memory.graph.resumeAnimation(); })
      .onNodeClick(node => memorySelect(node.id, true))
      .onBackgroundClick(() => memorySelect(null))
      .cooldownTime(2600)
      .d3AlphaDecay(0.035)
      .d3VelocityDecay(0.42);
    // Concepts need room for their names; a paper's own concepts stay close to it.
    memory.graph.d3Force('charge').strength(-200);
    memory.graph.d3Force('link').distance(link => link.type === 'mentions' ? 78 : 122);
    memory.graph.onEngineStop(() => { if (!memory.fitted) { memory.fitted = true; memory.graph.zoomToFit(500, 48); } });
  }
  memory.graph.graphData({nodes, links});
  renderMemoryPanel(null);
  memorySizeGraph();
}

function memoryNode(id) { return memory.nodes.find(node => node.id === id) || null; }

function memoryNeighbors(node) {
  const ids = new Set([node.id]);
  for (const link of memory.links) {
    if (link.source.id === node.id) ids.add(link.target.id);
    if (link.target.id === node.id) ids.add(link.source.id);
  }
  return ids;
}

function memoryMatches(node) {
  return !memory.query || node.search.includes(memory.query.toLowerCase());
}

function memoryNodeLit(node) {
  const focus = memory.hover || memory.selected;
  if (focus) return node === focus || memoryNeighbors(focus).has(node.id);
  return memoryMatches(node);
}

function memoryLinkLit(link) {
  const focus = memory.hover || memory.selected;
  // After the first layout the component replaces link endpoints with the nodes themselves.
  if (focus) return link.source === focus || link.target === focus;
  return !memory.query || memoryMatches(link.source) || memoryMatches(link.target);
}

function memoryShowLabel(node) {
  // A small chain names every concept; a large one names what is shared or being looked at.
  return Boolean(memory.hover || memory.selected || memory.query) || Boolean(node.paper) || node.concept?.size > 1
    || memory.nodes.length <= 80 || memory.graph.zoom() > 0.9;
}

function memoryDrawNode(node, ctx, scale) {
  const theme = memoryTheme(), lit = memoryNodeLit(node);
  // Sizes are in graph units; dividing by the zoom keeps a mark or a label the same size on screen.
  const radius = Math.max(node.size, 5.5 / scale);
  ctx.globalAlpha = lit ? 1 : 0.16;
  ctx.beginPath();
  ctx.arc(node.x, node.y, radius, 0, 2 * Math.PI);
  ctx.fillStyle = node.paper ? theme.ink : MEMORY_COLORS[node.concept.kind] || MEMORY_COLORS.term;
  ctx.fill();
  ctx.lineWidth = 1.5 / scale;
  ctx.strokeStyle = theme.paper;
  ctx.stroke();
  if (node === memory.selected || node === memory.hover || (memory.query && memoryMatches(node))) {
    ctx.beginPath();
    ctx.arc(node.x, node.y, radius + 3.5 / scale, 0, 2 * Math.PI);
    ctx.lineWidth = 1.5 / scale;
    ctx.strokeStyle = theme.ink;
    ctx.stroke();
  }
  if (lit && memoryShowLabel(node)) {
    const text = node.label.length > 34 ? `${node.label.slice(0, 33)}…` : node.label;
    ctx.font = `${12 / scale}px "Segoe UI", "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3.5 / scale;
    ctx.strokeStyle = theme.paper;
    ctx.strokeText(text, node.x + radius + 5 / scale, node.y);
    ctx.fillStyle = theme.ink;
    ctx.fillText(text, node.x + radius + 5 / scale, node.y);
  }
  ctx.globalAlpha = 1;
}

function memoryDrawLinkLabel(link, ctx, scale) {
  if (link.type === 'mentions' || !memoryLinkLit(link) || !(memory.hover || memory.selected || scale > 1.4)) return;
  const theme = memoryTheme();
  const x = (link.source.x + link.target.x) / 2, y = (link.source.y + link.target.y) / 2;
  const text = MEMORY_RELATION_LABELS[link.type] || link.type;
  ctx.font = `${10 / scale}px "Microsoft YaHei", "PingFang SC", sans-serif`;
  const width = ctx.measureText(text).width + 8 / scale;
  ctx.fillStyle = theme.paper;
  ctx.strokeStyle = MEMORY_COLORS[link.type] || MEMORY_COLORS.term;
  ctx.lineWidth = 1 / scale;
  ctx.beginPath();
  ctx.roundRect(x - width / 2, y - 8 / scale, width, 16 / scale, 8 / scale);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = theme.ink;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y);
}

function memorySelect(id, center = false) {
  const node = id ? memoryNode(id) : null;
  memory.selected = node;
  memory.hover = null;
  renderMemoryPanel(node);
  memory.graph?.resumeAnimation();
  if (node && center) memory.graph.centerAt(node.x, node.y, 700);
}

function memorySizeGraph() {
  const canvas = $('#memory-canvas');
  if (memory.graph && canvas.clientWidth) memory.graph.width(canvas.clientWidth).height(canvas.clientHeight);
}

/* The side panel: what a concept means in each paper, and what it connects. */
function memoryDot(kind) {
  return `<i class="memory-dot" style="--hue:${MEMORY_COLORS[kind] || MEMORY_COLORS.term}"></i>`;
}

function memoryLink(link, text) {
  return `<a href="${escapeHtml(link)}">${escapeHtml(text)}</a>`;
}

function renderMemoryPanel(node) {
  const panel = $('#memory-panel'), data = memory.data;
  if (!panel) return;
  if (!node) {
    const shared = data.concepts.filter(c => c.size > 1).sort((a, b) => b.size - a.size).slice(0, 12);
    panel.innerHTML = `<div class="memory-kicker">记忆链</div><h3>${memory.paper ? escapeHtml(data.papers.find(p => p.key === memory.paper).title) : '所有论文'}</h3>
      <p class="memory-hint">${memory.paper ? '中间是这篇论文，周围是它的概念。点击任一概念查看它在各篇论文中的含义。' : '拖动空白处平移，滚轮缩放。点击一个概念，查看它在各篇论文中的含义，以及和它相连的概念。大的结点是出现在多篇论文里的概念。'}</p>
      ${!memory.paper && shared.length ? `<h4>跨论文的概念</h4><div class="memory-chips">${shared.map(c => `<button class="memory-chip" data-memory-node="c:${escapeHtml(c.id)}">${memoryDot(c.kind)}<span lang="en">${escapeHtml(c.term)}</span><small>${c.size} 篇</small></button>`).join('')}</div>` : ''}
      ${memory.paper ? `<div class="memory-actions"><a class="primary-button" href="#/read/${encodeURIComponent(memory.paper)}">打开阅读台</a><button class="secondary-button" data-memory-scope="">看全部论文</button></div>` : ''}`;
    return;
  }
  if (node.paper) {
    const concepts = data.concepts.filter(c => c.papers[node.paper.key]);
    panel.innerHTML = `<div class="memory-kicker">${escapeHtml(node.paper.type || '论文')}${node.paper.routed ? '' : ' · 尚无阅读路线'}</div><h3>${escapeHtml(node.paper.title)}</h3>
      ${node.paper.thesis ? `<p class="memory-thesis">${escapeHtml(node.paper.thesis)}</p>` : ''}
      <h4>本篇的概念</h4><div class="memory-chips">${concepts.map(c => `<button class="memory-chip" data-memory-node="c:${escapeHtml(c.id)}">${memoryDot(c.kind)}<span lang="en">${escapeHtml(c.term)}</span></button>`).join('') || '<p class="memory-hint">这篇论文只有此前提取的术语或精讲。</p>'}</div>
      <div class="memory-actions"><a class="primary-button" href="#/read/${encodeURIComponent(node.paper.key)}">打开阅读台</a><button class="secondary-button" data-memory-scope="${memory.paper === node.paper.key ? '' : escapeHtml(node.paper.key)}">${memory.paper === node.paper.key ? '看全部论文' : '只看本篇'}</button></div>`;
    return;
  }
  const concept = node.concept, papers = data.papers.filter(p => concept.papers[p.key]);
  const title = key => data.papers.find(p => p.key === key)?.title || key;
  const edge = link => {
    const outgoing = link.source === concept.id, other = data.concepts.find(c => c.id === (outgoing ? link.target : link.source));
    return other ? `<li><span class="memory-rel" style="--hue:${MEMORY_COLORS[link.type] || MEMORY_COLORS.term}">${outgoing ? MEMORY_RELATION_LABELS[link.type] : `被${MEMORY_RELATION_LABELS[link.type]}`} ${outgoing ? '→' : '←'}</span><button class="memory-chip" data-memory-node="c:${escapeHtml(other.id)}"><span lang="en">${escapeHtml(other.term)}</span></button><p>${escapeHtml(link.fact)}</p><small>${escapeHtml(title(link.paper))}</small></li>` : '';
  };
  const outgoing = data.links.filter(l => l.source === concept.id), incoming = data.links.filter(l => l.target === concept.id);
  panel.innerHTML = `<div class="memory-kicker">${memoryDot(concept.kind)}${MEMORY_KIND_LABELS[concept.kind] || '概念'}${concept.size > 1 ? ` · 出现在 ${concept.size} 篇` : ''}</div>
    <h3 lang="en">${escapeHtml(concept.term)}</h3>${concept.zh ? `<p class="concept-zh">${escapeHtml(concept.zh)}</p>` : ''}
    ${concept.aliases?.length ? `<p class="memory-hint">也写作 ${escapeHtml(concept.aliases.join('、'))}</p>` : ''}
    <h4>在各篇论文中的含义</h4><ul class="memory-papers">${papers.map(p => {
      const entry = concept.papers[p.key];
      return `<li>${memoryLink(`#/read/${encodeURIComponent(p.key)}${entry.id ? `?concept=${encodeURIComponent(entry.id)}` : ''}`, p.title)}
        ${entry.gloss ? `<p>${escapeHtml(entry.gloss)}</p>` : ''}${entry.role ? `<p><span>在本文中</span>${escapeHtml(entry.role)}</p>` : ''}
        ${entry.pages?.length ? `<div class="memory-pages">${entry.pages.map(page => memoryLink(`#/read/${encodeURIComponent(p.key)}?page=${page}`, `第 ${page} 页`)).join('')}</div>` : ''}</li>`;
    }).join('')}</ul>
    ${outgoing.length || incoming.length ? `<h4>相连的概念</h4><ul class="memory-relations">${outgoing.map(edge).join('')}${incoming.map(edge).join('')}</ul>` : ''}
    ${concept.lessons?.length ? `<h4>已精讲</h4><ul class="memory-papers">${concept.lessons.map(key => `<li>${memoryLink(`#/read/${encodeURIComponent(key)}?term=${encodeURIComponent(concept.term)}`, title(key))}</li>`).join('')}</ul>` : ''}`;
}

function memoryLeave() {
  memory.request++;
  if (memory.graph) { memory.graph.pauseAnimation(); }
}

window.memoryWorkspace = {route: memoryRoute, leave: memoryLeave};

$('#memory-workspace').addEventListener('click', event => {
  const button = event.target.closest('button, a[href^="#/"]');
  if (!button) return;
  const href = button.getAttribute('href');
  if (href?.startsWith('#/')) { event.preventDefault(); go(href); return; }
  if (button.dataset.memoryNode) return memorySelect(button.dataset.memoryNode, true);
  if (button.dataset.memoryScope !== undefined) { history.replaceState(null, '', `#/memory${button.dataset.memoryScope ? `?paper=${encodeURIComponent(button.dataset.memoryScope)}` : ''}`); memorySetScope(button.dataset.memoryScope); return; }
  if (button.dataset.memoryType) {
    const type = button.dataset.memoryType;
    memory.types[memory.types.has(type) ? 'delete' : 'add'](type);
    button.setAttribute('aria-pressed', String(memory.types.has(type)));
    memory.graph?.resumeAnimation();
    return;
  }
  if (button.dataset.memoryLibrary !== undefined) go('#/library');
});

$('#memory-paper').addEventListener('change', event => {
  history.replaceState(null, '', `#/memory${event.target.value ? `?paper=${encodeURIComponent(event.target.value)}` : ''}`);
  memorySetScope(event.target.value);
});

let memorySearchTimer;
$('#memory-search').addEventListener('input', event => {
  clearTimeout(memorySearchTimer);
  memorySearchTimer = setTimeout(() => {
    memory.query = event.target.value.trim();
    memory.graph?.resumeAnimation();
    const first = memory.query && memory.nodes.find(node => memoryMatches(node));
    if (first) memory.graph.centerAt(first.x, first.y, 600);
  }, 200);
});

new ResizeObserver(memorySizeGraph).observe($('#memory-canvas'));
new MutationObserver(() => memory.graph?.resumeAnimation()).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
