/* The memory chain: papers, concepts and the relations between them, assembled
   from every saved reading route. Nothing here calls a model. */
const MEMORY_COLORS = {prerequisite: '#6b7fd7', core: '#8b5cf6', method: '#0e9f8a', evidence: '#d98b1f', result: '#c94f6d', term: '#8a94a6',
  'part-of': '#0e9f8a', 'leads-to': '#8b5cf6', contrasts: '#c94f6d', supports: '#4f9d69', applies: '#d98b1f'};
const MEMORY_KIND_LABELS = {prerequisite: '前置', core: '核心', method: '方法', evidence: '证据', result: '结论', term: '术语'};
const MEMORY_RELATION_LABELS = {prerequisite: '前置', 'part-of': '组成', 'leads-to': '导出', contrasts: '对比', supports: '支持', applies: '应用', mentions: '讲到'};
const memory = {data: null, layersData: null, view: 'layers', graph: null, nodes: [], links: [], query: '', paper: '', types: new Set(), selected: null, hover: null, request: 0, fitted: false};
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
  // Keep the previous stage visible while loading: wiping it here blanked the view
  // on every re-entry and destroyed the force-graph's mounted canvas (the graph
  // instance kept referencing a detached node, so the network went empty).
  $('#memory-panel').innerHTML = '<p class="desk-loading" role="status">正在读取…</p>';
  memoryMessage('正在汇合各篇论文的阅读路线…');
  try {
    const layers = await getJson('/api/memory/layers');
    if (request !== memory.request) return;
    memory.layersData = layers;
    // The graph view reuses the same assembly; map document cards back to paper nodes.
    memory.data = {
      papers: layers.papers.map(c => ({key: c.paper, title: c.title, type: c.type, thesis: c.thesis,
        routed: c.sources.route, deepRead: c.sources.deepReading})),
      concepts: layers.concepts, links: layers.links, relations: layers.relations, kinds: layers.kinds
    };
    memory.types = new Set(layers.relations.map(r => r.id));
    renderMemoryShell();
    if (!layers.concepts.length && !layers.papers.length) {
      $('#memory-layers').innerHTML = `<div class="memory-empty"><h3>记忆链会随着阅读生长</h3><p>每为一篇论文规划阅读路线，这篇论文的概念和它们之间的关系就会加入这里。同一个概念出现在多篇论文里时，它会成为连接这些论文的结点。</p><button class="primary-button" data-memory-library>去文献库选一篇论文</button></div>`;
      $('#memory-panel').innerHTML = '';
      memory.graph?.pauseAnimation();
      memory.graph?.graphData({nodes: [], links: []});
      memoryMessage('');
      return;
    }
    memoryApplyView();
    memoryMessage('');
  } catch (error) {
    if (request === memory.request) memoryMessage(`读取记忆链失败：${error.message}`, true);
  }
}

function memoryApplyView() {
  const graphMode = memory.view === 'graph';
  $('#memory-workspace').classList.toggle('memory-graph-mode', graphMode);
  document.querySelectorAll('[data-memory-view]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.memoryView === memory.view)));
  if (graphMode) {
    memoryLibrary().then(() => { if (memory.view === 'graph') memorySetScope(memory.paper); });
  } else {
    memory.graph?.pauseAnimation();
    renderMemoryLayers();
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

/* The layered view (default): five stacked layers, each conclusion traceable down
   to the original PDF. L1 document cards and L3 concepts are assembled for free;
   L2 topic synthesis is one explicit paid call over saved cards, and L4 holds
   both intra-paper relations and reader-confirmed cross-paper edges. */
const MEMORY_DOC_LABELS = {question: '研究问题', methods: '方法', findings: '结论', limitations: '局限'};
const MEMORY_COMPLETENESS = {full: '完整', partial: '部分', minimal: '仅章节'};

function memoryLayer(id, label, hint, body) {
  return `<section class="memory-layer" data-layer="${id}"><header class="memory-layer-head"><span class="memory-layer-id">${id}</span><div><h3>${label}</h3><p>${hint}</p></div></header><div class="memory-layer-body">${body}</div></section>`;
}

function memoryCardHtml(card) {
  const pageOf = id => Number(String(id).slice(1, 5)) || 0;
  const doc = ['question', 'methods', 'findings', 'limitations'].map(field => {
    const value = card.document[field];
    if (!value) return '';
    const ids = value.sourceIds || [];
    const pages = [...new Set(ids.map(pageOf))].sort((a, b) => a - b);
    // One compact control per field; the full per-chunk list expands on demand so
    // the card stays readable without losing any traceable source.
    const trace = ids.length
      ? `<button class="memory-trace-toggle" data-trace-toggle aria-expanded="false">原文依据 · ${ids.length} 处${pages.length ? `（第 ${pages.join('、')} 页）` : ''}</button>
         <span class="memory-doc-sources" hidden>${ids.map(id => `<button class="memory-trace" data-trace-paper="${escapeHtml(card.paper)}" data-trace-chunk="${escapeHtml(id)}">第 ${pageOf(id)} 页</button>`).join('')}</span>`
      : (value.partial ? '<span class="memory-partial">仅论文级</span>' : '');
    return `<div><dt>${MEMORY_DOC_LABELS[field]}</dt><dd><p class="memory-doc-text">${escapeHtml(value.text)}</p>${trace}</dd></div>`;
  }).join('');
  return `<article class="memory-card ${card.completeness}${card.stale ? ' stale' : ''}">
    <header><span class="memory-card-type">${escapeHtml(card.type || '论文')}</span><h4>${escapeHtml(card.title)}</h4>
      <span class="memory-card-badge">${MEMORY_COMPLETENESS[card.completeness] || card.completeness}</span>
      ${card.stale ? '<span class="memory-stale">输入已变化</span>' : ''}</header>
    ${card.thesis ? `<p class="memory-thesis">${escapeHtml(card.thesis)}</p>` : ''}
    ${doc ? `<dl class="memory-doc">${doc}</dl>` : '<p class="memory-hint">这篇还没有文档级卡片；打开阅读台规划路线后即可免费装配。</p>'}
    <div class="memory-card-actions"><a class="secondary-button" href="#/read/${encodeURIComponent(card.paper)}">打开阅读台</a><button class="secondary-button" data-memory-scope="${escapeHtml(card.paper)}">只看本篇</button></div>
  </article>`;
}

function memoryLinkHtml(link, data) {
  const term = id => data.concepts.find(c => c.id === id)?.term || id;
  const title = key => data.papers.find(p => p.paper === key)?.title || key;
  const origin = link.cross
    ? `<small class="memory-cross">跨文献 · ${link.papers.map(k => escapeHtml(title(k))).join(' ↔ ')}</small>`
    : `<small>${escapeHtml(title(link.paper))}</small>`;
  return `<li><span class="memory-rel" style="--hue:${MEMORY_COLORS[link.type] || MEMORY_COLORS.term}">${MEMORY_RELATION_LABELS[link.type] || link.type}</span>
    <button class="memory-chip" data-memory-node="c:${escapeHtml(link.source)}"><span lang="en">${escapeHtml(term(link.source))}</span></button><span class="memory-arrow">→</span>
    <button class="memory-chip" data-memory-node="c:${escapeHtml(link.target)}"><span lang="en">${escapeHtml(term(link.target))}</span></button>
    ${link.fact ? `<p>${escapeHtml(link.fact)}</p>` : ''}${origin}</li>`;
}

function renderMemoryLayers() {
  const data = memory.layersData;
  if (!data) return;
  const stage = $('#memory-layers');
  const scroll = stage.scrollTop;
  const query = memory.query.toLowerCase();
  const papers = (memory.paper ? data.papers.filter(c => c.paper === memory.paper) : data.papers)
    .filter(c => !query || `${c.title} ${c.thesis}`.toLowerCase().includes(query));
  const concepts = data.concepts.filter(c => (!memory.paper || c.papers[memory.paper] || c.lessons.includes(memory.paper))
    && (!query || [c.term, c.zh, ...c.aliases].join(' ').toLowerCase().includes(query)));
  const links = data.links.filter(l => !memory.paper || l.paper === memory.paper);
  const cardHtml = papers.map(memoryCardHtml).join('') || '<p class="memory-hint">尚无文档卡片。</p>';
  const conceptHtml = concepts.map(c => `<button class="memory-chip" data-memory-node="c:${escapeHtml(c.id)}">${memoryDot(c.kind)}<span lang="en">${escapeHtml(c.term)}</span>${c.zh ? `<small>${escapeHtml(c.zh)}</small>` : ''}<small>${c.size} 篇</small></button>`).join('') || '<p class="memory-hint">尚无概念。</p>';
  const linkHtml = links.map(l => memoryLinkHtml(l, data)).join('') || '<p class="memory-hint">尚无关系。规划阅读路线后概念间的关系会出现在这里；主题综合产出的跨文献边经你确认后也会加入。</p>';
  const syntheses = data.syntheses || [];
  const modelReady = Boolean(state.model?.configured) && !state.demo;
  const synHtml = syntheses.map(t => `<button class="memory-synthesis" data-synthesis-open="${escapeHtml(t.topicId)}">
      <strong>${escapeHtml(t.title)}</strong>
      <small>${t.members.length} 篇 · ${t.claims} 条结论 · ${t.edges} 条关系${t.stale ? ' · <span class="memory-stale">输入已变化</span>' : ''}</small>
    </button>`).join('') || '<p class="memory-hint">还没有主题综合。选择同一主题下的多篇论文，模型只读它们的文档卡片与原文摘录，写出共识 / 争议 / 方法比较 / 脉络。</p>';
  const createHtml = `<details class="memory-synthesis-create"><summary>新建主题综合（消耗 Token）</summary>
    <div class="memory-synthesis-form">
      <input type="text" id="memory-synthesis-title" placeholder="主题名称（可选）" maxlength="120">
      <div class="memory-synthesis-papers">${data.papers.filter(c => c.sources.route).map(c => `<label><input type="checkbox" value="${escapeHtml(c.paper)}"> <span>${escapeHtml(c.title)}</span></label>`).join('') || '<p class="memory-hint">先为论文规划阅读路线，才能选入主题。</p>'}</div>
      <button class="primary-button" data-synthesis-generate ${modelReady ? '' : 'disabled'}>综合所选论文（消耗 Token）</button>
      <p class="memory-hint">不重读全文；结果保存在本电脑，打开与确认免费。跨文献关系需你确认后才进入关系网；成员输入变化时旧结果标记失效但仍可读。</p>
    </div></details>`;
  stage.innerHTML =
    memoryLayer('L4', '跨文献关联', '类型化关系：支持 / 导出 / 组成 / 对比，两端都可溯源。', `<ul class="memory-layer-links">${linkHtml}</ul>`) +
    memoryLayer('L3', '概念级记忆', '这个领域怎样理解某件事：概念在各篇中的含义与跨篇信号。', `<div class="memory-chips">${conceptHtml}</div>`) +
    memoryLayer('L2', '主题级记忆', '这些文章共同说明了什么：共识 / 争议 / 方法比较 / 脉络。', `<div class="memory-syntheses">${synHtml}</div>${createHtml}`) +
    memoryLayer('L1', '文档级记忆', '这篇文章说了什么：研究问题 / 方法 / 结论 / 局限，逐条可回到原文。', cardHtml) +
    memoryLayer('L0', '原始资料', 'PDF 页文本与确定性片段（P####C###）。上层每条结论沿引用链回到这里。', '<p class="memory-hint">点击上层结论的「回到原文」即可定位到具体页与片段。</p>');
  stage.scrollTop = scroll;
  $('#memory-panel').innerHTML = `<div class="memory-kicker">层级视图</div><h3>${memory.paper ? escapeHtml(data.papers.find(p => p.paper === memory.paper)?.title || memory.paper) : '五层记忆'}</h3>
    <p class="memory-hint">自上而下：跨文献关联 → 概念 → 主题 → 文档 → 原始资料。点击文档卡片里的「回到原文」沿引用链定位到 PDF 页；点击概念查看它在各篇中的含义。切换到「关系网」可看力导向图。</p>`;
}

async function memoryTrace(paper, chunk) {
  $('#memory-panel').innerHTML = '<p class="desk-loading" role="status">正在定位原文…</p>';
  try {
    const trace = await getJson(`/api/memory/trace?paper=${encodeURIComponent(paper)}&chunk=${encodeURIComponent(chunk)}`);
    if (trace.found) {
      $('#memory-panel').innerHTML = `<div class="memory-kicker">原始资料 · L0</div><h3>第 ${trace.page} 页</h3>
        <p class="memory-hint">片段 ${escapeHtml(chunk)} · 来源 ${trace.origin === 'route' ? '阅读路线' : '章节讲解'}</p>
        <blockquote class="memory-source-text">${escapeHtml(trace.text)}</blockquote>
        <div class="memory-actions"><a class="primary-button" href="#/read/${encodeURIComponent(paper)}?page=${trace.page}">回到原文第 ${trace.page} 页</a></div>`;
    } else {
      $('#memory-panel').innerHTML = `<p class="memory-hint">未能在已保存的来源中定位片段 ${escapeHtml(chunk)}。</p>`;
    }
  } catch (error) {
    $('#memory-panel').innerHTML = `<p class="memory-hint failed">定位失败：${escapeHtml(error.message)}</p>`;
  }
}

/* L2 topic synthesis: the saved result is free to read; generating is one explicit
   paid call over the members' saved cards. Cross-paper edges wait for the reader. */
const MEMORY_CLAIM_LABELS = {consensus: '共识', controversy: '争议', comparison: '方法比较', lineage: '脉络'};

function memoryPaperTitle(key) {
  return memory.layersData?.papers?.find(p => p.paper === key)?.title || key;
}

function memoryClaimSources(claim) {
  return claim.sources.map(src => src.sourceIds.map(id =>
    `<button class="memory-trace" data-trace-paper="${escapeHtml(src.paper)}" data-trace-chunk="${escapeHtml(id)}">${escapeHtml(memoryPaperTitle(src.paper))} · ${escapeHtml(id)}</button>`
  ).join('')).join('');
}

function memoryEdgeHtml(edge, topicId) {
  const status = {proposed: '待确认', confirmed: '已确认', rejected: '已否决'}[edge.status] || edge.status;
  const actions = edge.status === 'proposed'
    ? `<span class="memory-edge-actions"><button class="secondary-button" data-edge-decide="confirm" data-topic="${escapeHtml(topicId)}" data-edge="${escapeHtml(edge.id)}">确认这条关系</button>
       <button class="text-button" data-edge-decide="reject" data-topic="${escapeHtml(topicId)}" data-edge="${escapeHtml(edge.id)}">否决</button></span>` : '';
  const sources = edge.sources.map(src => `<span class="memory-edge-source">${escapeHtml(memoryPaperTitle(src.paper))}：${src.sourceIds.map(id =>
    `<button class="memory-trace" data-trace-paper="${escapeHtml(src.paper)}" data-trace-chunk="${escapeHtml(id)}">${escapeHtml(id)}</button>`).join('')}</span>`).join('');
  return `<li class="memory-edge memory-edge-${escapeHtml(edge.status)}">
    <span class="memory-rel" style="--hue:${MEMORY_COLORS[edge.type] || MEMORY_COLORS.term}">${MEMORY_RELATION_LABELS[edge.type] || edge.type}</span>
    <strong lang="en">${escapeHtml(edge.source.term)}</strong><small>${escapeHtml(memoryPaperTitle(edge.source.paper))}</small>
    <span class="memory-arrow">→</span>
    <strong lang="en">${escapeHtml(edge.target.term)}</strong><small>${escapeHtml(memoryPaperTitle(edge.target.paper))}</small>
    <p>${escapeHtml(edge.fact)}</p><div class="memory-edge-sources">${sources}</div>
    <small class="memory-edge-status">${status}</small>${actions}</li>`;
}

async function memorySynthesisPanel(topicId) {
  $('#memory-panel').innerHTML = '<p class="desk-loading" role="status">正在读取主题综合…</p>';
  try {
    const data = await getJson(`/api/synthesis/${encodeURIComponent(topicId)}`);
    if (!data.found) { $('#memory-panel').innerHTML = '<p>没有找到这个主题。</p>'; return; }
    const s = data.synthesis;
    const stale = data.stale ? `<p class="memory-stale-banner">成员输入已变化：下面是旧综合，仍可阅读；重新综合会消耗 Token。</p>` : '';
    const draft = data.draft && !s ? `<p class="memory-hint">模型答复已保存但尚未整理成功。<button class="secondary-button" data-synthesis-repair="${escapeHtml(topicId)}">免费整理已保存的答复</button></p>` : '';
    const claims = s ? Object.keys(MEMORY_CLAIM_LABELS).map(kind => {
      const items = s.claims.filter(c => c.kind === kind);
      if (!items.length) return '';
      return `<h4>${MEMORY_CLAIM_LABELS[kind]}</h4><ul class="memory-claims">${items.map(c =>
        `<li><p>${escapeHtml(c.text)}${c.basis === 'inference' ? ' <span class="memory-basis">推断</span>' : ''}</p><div class="memory-edge-sources">${memoryClaimSources(c)}</div></li>`).join('')}</ul>`;
    }).join('') : '';
    const edges = s && s.edges.length ? `<h4>跨文献关系（确认后进入关系网）</h4><ul class="memory-edges">${s.edges.map(e => memoryEdgeHtml(e, topicId)).join('')}</ul>` : '';
    const members = data.members.map(m => `<button class="memory-chip" data-memory-node="p:${escapeHtml(m.paper)}"><span lang="en">${escapeHtml(memoryPaperTitle(m.paper))}</span></button>`).join('');
    const notices = s?.notices?.length ? `<p class="memory-hint">${s.notices.map(escapeHtml).join('；')}</p>` : '';
    $('#memory-panel').innerHTML = `<h3>${escapeHtml(s?.title || '主题综合')}</h3>${stale}${draft}
      <div class="memory-chips">${members}</div>
      ${claims || '<p class="memory-hint">还没有整理好的综合。</p>'}${edges}${notices}
      <button class="secondary-button" data-synthesis-regenerate="${escapeHtml(topicId)}" ${state.model?.configured && !state.demo ? '' : 'disabled'}>重新综合（消耗 Token）</button>`;
  } catch (error) {
    $('#memory-panel').innerHTML = `<p class="form-error">${escapeHtml(error.message)}</p>`;
  }
}

async function memoryRefreshLayers() {
  const layers = await getJson('/api/memory/layers');
  memory.layersData = layers;
  memory.data = {
    papers: layers.papers.map(c => ({key: c.paper, title: c.title, type: c.type, thesis: c.thesis,
      routed: c.sources.route, deepRead: c.sources.deepReading})),
    concepts: layers.concepts, links: layers.links, relations: layers.relations, kinds: layers.kinds
  };
  renderMemoryShell();
  if (memory.view === 'layers') renderMemoryLayers(); else memorySetScope(memory.paper);
}

async function memoryGenerateSynthesis(forcePapers, force) {
  const papers = forcePapers || [...document.querySelectorAll('.memory-synthesis-papers input:checked')].map(b => b.value);
  if (papers.length < 2) { memoryMessage('请至少选择两篇已有阅读路线的论文。', true); return; }
  if (!window.confirm('主题综合会调用模型并消耗 Token（只读各篇已保存的卡片与摘录，不重读全文）。继续？')) return;
  const title = force ? '' : ($('#memory-synthesis-title')?.value || '').trim();
  memoryMessage('正在综合各篇文档卡片…');
  try {
    const result = await postJson('/api/synthesis', {papers, title, force: Boolean(force)});
    await memoryRefreshLayers();
    if (result.topicId) memorySynthesisPanel(result.topicId);
    memoryMessage('');
  } catch (error) { memoryMessage(`综合失败：${error.message}`, true); }
}

async function memoryRepairSynthesis(topicId) {
  try {
    const data = await getJson(`/api/synthesis/${encodeURIComponent(topicId)}`);
    const result = await postJson('/api/synthesis', {papers: data.members.map(m => m.paper), repairOnly: true});
    await memoryRefreshLayers();
    if (result.topicId) memorySynthesisPanel(result.topicId);
  } catch (error) { memoryMessage(`整理失败：${error.message}`, true); }
}

async function memoryDecideEdge(topicId, edgeId, action) {
  try {
    await postJson(`/api/synthesis/${encodeURIComponent(topicId)}/edge`, {edgeId, action});
    await memoryRefreshLayers();
    memorySynthesisPanel(topicId);
  } catch (error) { memoryMessage(`操作失败：${error.message}`, true); }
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
    if (memory.paper && link.paper !== memory.paper && !(link.cross && link.papers.includes(memory.paper))) continue;
    const id = `${link.source}|${link.target}|${link.type}|${link.edgeId || link.paper}`;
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
  // graphData reheats the simulation but does not restart a paused render loop;
  // without this the network stays blank after leaving and re-entering the page.
  memory.graph.resumeAnimation();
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
  if (button.dataset.memoryView) { memory.view = button.dataset.memoryView; memoryApplyView(); return; }
  if (button.dataset.traceToggle !== undefined) {
    const box = button.nextElementSibling;
    const open = box.hidden;
    box.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    return;
  }
  if (button.dataset.tracePaper) { memoryTrace(button.dataset.tracePaper, button.dataset.traceChunk); return; }
  if (button.dataset.synthesisOpen) { memorySynthesisPanel(button.dataset.synthesisOpen); return; }
  if (button.dataset.synthesisGenerate !== undefined) { memoryGenerateSynthesis(); return; }
  if (button.dataset.synthesisRegenerate) {
    getJson(`/api/synthesis/${encodeURIComponent(button.dataset.synthesisRegenerate)}`)
      .then(data => memoryGenerateSynthesis(data.members.map(m => m.paper), true))
      .catch(error => memoryMessage(`读取失败：${error.message}`, true));
    return;
  }
  if (button.dataset.synthesisRepair) { memoryRepairSynthesis(button.dataset.synthesisRepair); return; }
  if (button.dataset.edgeDecide) { memoryDecideEdge(button.dataset.topic, button.dataset.edge, button.dataset.edgeDecide); return; }
  if (button.dataset.memoryNode) {
    if (memory.view === 'layers') {
      const concept = memory.data.concepts.find(c => `c:${c.id}` === button.dataset.memoryNode);
      if (concept) renderMemoryPanel({concept});
      return;
    }
    return memorySelect(button.dataset.memoryNode, true);
  }
  if (button.dataset.memoryScope !== undefined) {
    history.replaceState(null, '', `#/memory${button.dataset.memoryScope ? `?paper=${encodeURIComponent(button.dataset.memoryScope)}` : ''}`);
    memory.paper = button.dataset.memoryScope;
    $('#memory-paper').value = memory.paper;
    if (memory.view === 'layers') renderMemoryLayers(); else memorySetScope(button.dataset.memoryScope);
    return;
  }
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
  memory.paper = event.target.value;
  if (memory.view === 'layers') renderMemoryLayers(); else memorySetScope(event.target.value);
});

let memorySearchTimer;
$('#memory-search').addEventListener('input', event => {
  clearTimeout(memorySearchTimer);
  memorySearchTimer = setTimeout(() => {
    memory.query = event.target.value.trim();
    if (memory.view === 'layers') { renderMemoryLayers(); return; }
    memory.graph?.resumeAnimation();
    const first = memory.query && memory.nodes.find(node => memoryMatches(node));
    if (first) memory.graph.centerAt(first.x, first.y, 600);
  }, 200);
});

new ResizeObserver(memorySizeGraph).observe($('#memory-canvas'));
new MutationObserver(() => memory.graph?.resumeAnimation()).observe(document.documentElement, {attributes: true, attributeFilter: ['data-theme']});
