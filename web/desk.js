/* The reading desk: a paper's reading route, its PDF and the lessons written for
   it, side by side. Opening, switching sections and locating sources are free;
   only a button that names its cost calls the model. */
const desk = {key: null, item: null, pdf: null, route: null, analysis: null, terms: null, view: {kind: 'route'}, stack: [], pane: 'lesson',
  paneView: '', figure: null, pending: null, error: '', errorKey: '', request: 0, viewer: null, eventBus: null, linkService: null,
  document: null, loadingTask: null, locate: null, capture: null, routeHidden: false, bodies: {}};
let pdfJsModule = null, pdfViewerModule = null, deskShown = [], deskDrag = null;
const DESK_KINDS = {prerequisite: '前置', core: '核心', method: '方法', evidence: '证据', result: '结论', term: '术语'};
const DESK_LAYERS = ['prerequisite', 'core', 'method', 'evidence', 'result'];
const DESK_RELATIONS = {prerequisite: '前置', 'part-of': '组成', 'leads-to': '导出', contrasts: '对比', supports: '支持', applies: '应用'};
const DESK_CHAPTERS = {overview: '阅读导览', methods: '方法拆解', formulas: '公式讲解', evidence: '实验与结论', limits: '局限与自检'};
const DESK_SUMMARY = {research_question: '研究问题', methods: '方法与数据', findings: '主要发现', limitations: '局限性'};
const DESK_TYPES = {journalArticle: '期刊论文', conferencePaper: '会议论文', preprint: '预印本', thesis: '学位论文', book: '图书', bookSection: '图书章节', report: '报告', webpage: '网页'};
const DESK_STATES = {saved: '已讲解', draft: '待整理', failed: '未生成正文', pending: '生成中…', earlier: '旧 PDF', 'new': '未讲解'};

const deskPlan = () => desk.route?.plan || null;
const deskConcept = id => deskPlan()?.concepts.find(c => c.id === id) || null;
const deskSection = id => deskPlan()?.sections.find(s => s.id === id) || null;
const deskVersion = fingerprint => (desk.route?.reading || []).find(v => v.fingerprint === fingerprint) || null;
const deskCurrent = () => desk.route?.fingerprint ? deskVersion(desk.route.fingerprint) : null;

/* The route payload carries a lesson index only; a body is fetched once, on
   demand, and kept for the session. Index entries have a block count, full
   lessons a block array. */
const deskBodyKey = (fingerprint, id) => `${fingerprint || ''}:${id}`;
function deskBody(fingerprint, id) {
  const entry = deskVersion(fingerprint)?.sections?.[id];
  if (!entry) return null;
  if (Array.isArray(entry.blocks)) return entry;
  const cached = desk.bodies[deskBodyKey(fingerprint, id)];
  if (cached?.lesson) return cached.lesson;
  if (cached?.error) return 'error';
  if (!cached) deskFetchBody(fingerprint, id);
  return 'loading';
}

async function deskFetchBody(fingerprint, id) {
  const key = desk.key, request = desk.request, cacheKey = deskBodyKey(fingerprint, id);
  desk.bodies[cacheKey] = {loading: true};
  try {
    const data = await getJson(`/api/items/${key}/deep-reading?section=${encodeURIComponent(id)}&fingerprint=${encodeURIComponent(fingerprint || '')}`);
    if (request !== desk.request) return;
    desk.bodies[cacheKey] = data.found && data.lesson ? {lesson: data.lesson} : {error: '这份讲解已不存在'};
  } catch (error) {
    if (request !== desk.request) return;
    desk.bodies[cacheKey] = {error: error.message || String(error)};
  }
  renderDesk();
}

function deskBodyPlaceholder(state, fingerprint, id) {
  if (state === 'loading') return '<p class="desk-loading" role="status">正在读取已保存的讲解…</p>';
  return `<p class="analysis-error" role="alert">读取已保存的讲解失败。<button class="text-button" data-body-retry data-fp="${escapeHtml(fingerprint || '')}" data-id="${escapeHtml(id)}">重试</button></p>`;
}
const deskPageText = pages => pages?.length ? `p.${lessonPageRanges(pages)}` : '';
const deskModelReady = () => Boolean(state.model?.configured) && !state.demo;
const deskTermKey = term => String(term || '').trim().toLowerCase();
const deskIcon = name => `<svg class="workspace-icon" aria-hidden="true"><use href="#desk-icon-${name}"></use></svg>`;

function deskModelNote() {
  if (state.demo) return '示例模式不调用模型；连接自己的 Zotero 后可用。';
  if (!state.model?.configured) return '请先在右上角「模型设置」中填写 API 地址、模型和 Key。';
  return `当前模型 ${state.model.model}。只有写明“消耗 Token”的按钮才会调用。`;
}

function deskSectionState(id) {
  if (desk.pending?.key === `section:${id}`) return 'pending';
  const current = deskCurrent();
  if (current?.sections?.[id]) return 'saved';
  if (current?.drafts?.[id]) return current.drafts[id].content?.trim() ? 'draft' : 'failed';
  return (desk.route?.reading || []).some(v => v.sections?.[id]) ? 'earlier' : 'new';
}

// Lessons outside the current route stay readable: fixed chapters saved before
// routes existed, lessons written for an earlier PDF, and the old four-part reading.
function deskEarlierLessons() {
  const current = deskCurrent(), list = [];
  for (const version of desk.route?.reading || []) {
    for (const [id, lesson] of Object.entries(version.sections || {})) {
      if (version === current && deskSection(id)) continue;
      list.push({title: lesson.title || DESK_CHAPTERS[id] || id,
        note: version.fingerprint === desk.route?.fingerprint ? '此前的通用章节' : '更换 PDF 前的讲解',
        view: {kind: 'saved', id, fingerprint: version.fingerprint}});
    }
  }
  if (desk.analysis?.summary) list.push({title: '旧版论文解读', note: '研究问题 · 方法 · 发现 · 局限', view: {kind: 'summary'}});
  return list;
}

/* Opening and closing. */
async function openReadingDesk(key, options = {}) {
  if (desk.key === key && desk.item) { deskApplyOptions(options); return; }
  if (desk.key) closeReadingDesk();
  const request = ++desk.request;
  Object.assign(desk, {key, item: null, pdf: null, route: null, analysis: null, terms: null, view: {kind: 'route'}, stack: [],
    pane: 'lesson', paneView: '', figure: null, error: '', locate: null, capture: null, bodies: {}});
  // On a narrow screen the route starts closed as a drawer so the PDF keeps its width.
  desk.routeHidden = window.matchMedia('(max-width: 1080px)').matches
    || localStorage.getItem('literature-reviewer:desk-route') === 'hidden';
  applyDeskLayout();
  document.body.classList.add('desk-open');
  document.body.classList.remove('desk-capturing');
  $('#reading-desk').classList.remove('hidden');
  $('#desk-info').hidden = true;
  $('#desk-capture').hidden = true;
  $('#desk-title').textContent = '正在打开文献…';
  $('#desk-type').textContent = '';
  $('#desk-route').innerHTML = '<p class="desk-loading" role="status">正在读取阅读路线…</p>';
  $('#desk-lesson').innerHTML = '<p class="desk-loading" role="status">正在打开文献…</p>';
  try {
    const [item, route, analysis] = await Promise.all([getJson(`/api/items/${key}`), getJson(`/api/items/${key}/route`), getJson(`/api/items/${key}/analysis`)]);
    if (request !== desk.request) return;
    Object.assign(desk, {item, route, analysis});
    desk.pdf = item.attachments?.find(a => a.exists && attachmentTypeLabel(a) === 'PDF') || null;
    state.selected = item;
    document.title = `${item.title} · 文献梳理工具`;
    desk.view = deskFirstView(options);
    renderDesk();
    renderDeskSource();
    if (desk.pdf) await mountDeskPdf(desk.pdf, Number(options.page) || 1);
  } catch (error) {
    if (request !== desk.request) return;
    $('#desk-title').textContent = '无法打开文献';
    $('#desk-route').innerHTML = '';
    $('#desk-lesson').innerHTML = `<p class="analysis-error" role="alert">${escapeHtml(error.message || String(error))}</p>`;
  }
}

function deskFirstView(options) {
  const plan = deskPlan();
  if (options.term) return {kind: 'term', term: String(options.term)};
  if (options.concept && deskConcept(options.concept)) return {kind: 'concept', id: options.concept};
  if (options.section && deskSection(options.section)) return {kind: 'section', id: options.section};
  const first = plan?.sections.find(s => deskSectionState(s.id) === 'saved') || plan?.sections[0];
  if (first) return {kind: 'section', id: first.id};
  return deskEarlierLessons()[0]?.view || {kind: 'route'};
}

function deskApplyOptions(options) {
  if (options.section || options.concept || options.term) { deskShow(deskFirstView(options)); desk.stack = []; }
  if (Number(options.page) > 0) deskLocate(Number(options.page), '');
}

function closeReadingDesk() {
  desk.request++;
  if (desk.pending) cancelAnalysisGeneration();
  destroyDeskPdf();
  Object.assign(desk, {key: null, item: null, pdf: null, route: null, analysis: null, terms: null, view: {kind: 'route'}, stack: [],
    pane: 'lesson', figure: null, pending: null, error: '', locate: null, capture: null, bodies: {}});
  document.body.classList.remove('desk-open', 'desk-capturing');
  $('#reading-desk').classList.add('hidden');
  $('#desk-info').hidden = true;
  dismissSelectionTranslation();
}

/* The route panel: what this paper argues and the order to read it in. */
function renderDesk() {
  if (!desk.item) return;
  $('#desk-title').textContent = desk.item.title;
  $('#desk-type').textContent = [DESK_TYPES[desk.item.itemType] || desk.item.itemType, deskPlan()?.type].filter(Boolean).join(' · ');
  renderDeskRoute();
  renderDeskPane();
  if (!$('#desk-info').hidden) renderDeskInfo();
}

function renderDeskRoute() {
  const panel = $('#desk-route'), plan = deskPlan(), data = desk.route, model = deskModelReady();
  const busy = desk.pending?.key === 'route';
  let html = `<section class="desk-route-head"><div class="desk-kicker">阅读路线${plan ? ' · 核心主张' : ''}</div>`;
  if (plan) {
    html += `<p class="desk-thesis">${escapeHtml(plan.thesis || '这份路线没有写出核心主张。')}</p>
      ${plan.prerequisites ? `<details class="desk-prerequisites"><summary>读前基础</summary><p class="heti">${escapeHtml(plan.prerequisites)}</p></details>` : ''}
      ${data.source ? lessonCoverageHtml(data.source) : ''}
      ${busy ? '<p class="desk-progress" role="status"><i></i>正在重新规划路线…</p>' : ''}`;
  } else if (busy) {
    html += '<p class="desk-progress" role="status"><i></i>正在通读全文并规划路线…</p>';
  } else {
    html += `<h3 class="desk-invite-title">先看清这篇论文的骨架</h3>
      <p class="desk-invite-text">通读全文后，给出只属于这篇论文的 3–6 个阅读章节、每节要回答的问题，以及概念之间怎样相连。规划一次，之后打开和切换都不再调用模型。</p>
      ${data.draft ? deskDraftCard(data.draft, 'route') : `<button class="primary-button" data-generate data-kind="route" ${model ? '' : 'disabled'}>规划阅读路线（消耗 Token）</button>`}
      <p class="desk-note">${deskModelNote()}</p>`;
  }
  if (data.earlierPdf && plan) html += '<p class="desk-warning">这份路线规划自更换前的 PDF。讲解仍可阅读；需要时按当前文件重新规划。</p>';
  if (data.sourceError) html += `<p class="desk-warning">${escapeHtml(data.sourceError)}</p>`;
  html += '</section>';
  if (plan) {
    html += `<ol class="desk-sections">${plan.sections.map((s, i) => {
      const status = deskSectionState(s.id);
      return `<li><button class="desk-section" data-section="${s.id}" data-state="${status}" aria-current="${desk.pane === 'lesson' && desk.view.kind === 'section' && desk.view.id === s.id}">
        <span class="desk-section-no">${i + 1}</span>
        <span class="desk-section-main"><span class="desk-section-title">${escapeHtml(s.title)}</span>
        <span class="desk-section-goal">${escapeHtml(s.goal)}</span>
        <span class="desk-section-meta">${[deskPageText(s.pages) || '全文', s.concepts.length ? `${s.concepts.length} 个概念` : ''].filter(Boolean).join(' · ')}</span></span>
        <span class="desk-section-state">${DESK_STATES[status]}</span></button></li>`;
    }).join('')}</ol>
    <div class="desk-route-actions"><button class="text-button" data-regenerate data-kind="route" ${model && !desk.pending ? '' : 'disabled'}>重新规划（消耗 Token）</button><a class="text-button" href="#/memory?paper=${encodeURIComponent(desk.key)}">在记忆链中查看本篇 →</a></div>
    ${renderDeskChain(plan)}`;
  }
  panel.innerHTML = html + renderDeskEarlier();
  typesetLesson(panel);
  drawDeskChain();
}

function renderDeskEarlier() {
  const lessons = deskEarlierLessons(), terms = (desk.analysis?.terms || []).filter(t => typeof t?.term === 'string');
  if (!lessons.length && !terms.length) return '';
  const same = view => JSON.stringify(view) === JSON.stringify(desk.view);
  return `<details class="desk-earlier" ${lessons.some(l => same(l.view)) ? 'open' : ''}><summary>此前的解读<span>${lessons.length + terms.length}</span></summary>
    ${lessons.map((l, i) => `<button class="desk-earlier-item" data-earlier="${i}" aria-current="${same(l.view)}"><strong>${escapeHtml(l.title)}</strong><small>${escapeHtml(l.note)}</small></button>`).join('')}
    ${terms.length ? `<div class="desk-earlier-terms"><small>此前提取的术语</small>${terms.map((t, i) => `<button class="desk-concept" data-term-index="${i}" data-kind="term" lang="en">${escapeHtml(t.term)}</button>`).join('')}</div>` : ''}</details>`;
}

/* The concept chain: this paper's concepts as one small graph, so that what leads
   to what can be read at a glance. Arrows are the relations the paper itself
   states; pointing at or opening a concept shows its own connections. */
const CHAIN_PITCH = 58, CHAIN_HEIGHT = 26, CHAIN_GAP = 10, CHAIN_LABELS = 14;
let chainFocus = null;

function deskChainLayers(plan) {
  // Row 0 holds what nothing leads to; every other relation moves its target at least one row down.
  // The passes are bounded, so two concepts that lead to each other cannot loop forever.
  const layer = Object.fromEntries(plan.concepts.map(c => [c.id, 0]));
  for (let pass = 0; pass < plan.concepts.length; pass++) {
    let moved = false;
    for (const link of plan.links) {
      if (link.type === 'contrasts' || layer[link.target] > layer[link.source]) continue;
      layer[link.target] = layer[link.source] + 1;
      moved = true;
    }
    if (!moved) break;
  }
  return layer;
}

// A row wider than the panel continues on the next one.
function wrapChainRow(row, nodes, width) {
  const lines = [[]];
  let used = 0;
  for (const id of row) {
    const size = nodes.get(id).offsetWidth;
    if (lines.at(-1).length && used + 6 + size > width) { lines.push([]); used = 0; }
    lines.at(-1).push(id);
    used += (used ? 6 : 0) + size;
  }
  return lines;
}

// Few crossings: each concept moves towards the average place of what it is linked to.
function orderChainRows(rows, plan) {
  const place = new Map();
  const update = row => row.forEach((id, i) => place.set(id, row.length > 1 ? i / (row.length - 1) : 0.5));
  const sweep = (row, down) => {
    const centre = id => {
      const near = plan.links.filter(l => l.source !== l.target && (down ? l.target : l.source) === id)
        .map(l => place.get(down ? l.source : l.target)).filter(value => value !== undefined);
      return near.length ? near.reduce((a, b) => a + b, 0) / near.length : place.get(id);
    };
    row.sort((a, b) => centre(a) - centre(b));
    update(row);
  };
  rows.forEach(update);
  for (let pass = 0; pass < 4; pass++) {
    if (pass % 2 === 0) rows.slice(1).forEach(row => sweep(row, true));
    else rows.slice(0, -1).reverse().forEach(row => sweep(row, false));
  }
}

function deskConceptPill(concept, extra = '', zh = true) {
  const current = desk.pane === 'lesson' && desk.view.kind === 'concept' && desk.view.id === concept.id;
  return `<button class="desk-concept" data-concept="${concept.id}" data-kind="${concept.kind}"${extra} aria-current="${current}" title="${escapeHtml([concept.zh, concept.gloss].filter(Boolean).join(' · '))}"><i aria-hidden="true"></i><span lang="en">${escapeHtml(concept.term)}</span>${zh && concept.zh ? `<small>${escapeHtml(concept.zh)}</small>` : ''}</button>`;
}

function renderDeskChain(plan) {
  const kinds = DESK_LAYERS.filter(kind => plan.concepts.some(c => c.kind === kind));
  const section = desk.pane === 'lesson' && desk.view.kind === 'section' ? deskSection(desk.view.id) : null;
  return `<section class="desk-chain" aria-label="概念链"><div class="desk-chain-head"><h3>概念链</h3><span>${plan.concepts.length} 个概念 · ${plan.links.length} 条关系</span></div>
    <div class="desk-chain-graph" id="desk-chain-rows" role="group" aria-label="本文的概念及其关系"><svg class="desk-chain-links" id="desk-chain-links" aria-hidden="true"></svg>
    ${plan.concepts.map(c => deskConceptPill(c, section?.concepts.includes(c.id) ? ' data-in-section="true"' : '', false)).join('')}</div>
    <div class="desk-chain-legend">${kinds.map(kind => `<span><i style="--kind: var(--desk-kind-${kind})"></i>${DESK_KINDS[kind]}</span>`).join('')}${plan.links.length ? '<em>箭头表示概念之间的关系</em>' : ''}</div>
    ${plan.notices?.length ? `<details class="desk-chain-notices"><summary>路线核对提示</summary>${plan.notices.map(n => `<p>${escapeHtml(n)}</p>`).join('')}</details>` : ''}</section>`;
}

function drawDeskChain() {
  const graph = $('#desk-chain-rows'), svg = $('#desk-chain-links'), plan = deskPlan();
  if (!graph || !svg || !plan) return;
  const width = graph.clientWidth;
  // Hidden with the panel: the ResizeObserver lays it out when it is shown again.
  if (!width) return;
  const nodes = new Map([...graph.querySelectorAll('.desk-concept')].map(el => [el.dataset.concept, el]));
  const layer = deskChainLayers(plan), rows = [];
  for (const concept of plan.concepts) (rows[layer[concept.id]] ||= []).push(concept.id);
  const lines = rows.filter(Boolean).flatMap(row => wrapChainRow(row, nodes, width));
  orderChainRows(lines, plan);
  const at = new Map();
  lines.forEach((line, r) => {
    const sizes = line.map(id => nodes.get(id).offsetWidth), total = sizes.reduce((a, b) => a + b, 0);
    const gap = line.length > 1 ? Math.max(6, Math.min(CHAIN_GAP, (width - total) / (line.length - 1))) : 0;
    let x = Math.max(0, (width - total - gap * (line.length - 1)) / 2);
    line.forEach((id, i) => { at.set(id, {x, y: 4 + r * CHAIN_PITCH, width: sizes[i]}); x += sizes[i] + gap; });
  });
  const height = lines.length * CHAIN_PITCH + 6;
  for (const [id, position] of at) Object.assign(nodes.get(id).style, {left: `${position.x}px`, top: `${position.y}px`});
  graph.style.height = `${height}px`;
  graph.classList.add('laid-out');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  const defs = Object.keys(DESK_RELATIONS).map(type => `<marker id="desk-arrow-${type}" markerWidth="7" markerHeight="7" viewBox="0 0 8 8" refX="7" refY="4" orient="auto"><path class="desk-chain-arrow ${type}" d="M0.5 0.5 L7 4 L0.5 7.5 z"/></marker>`).join('');
  const links = plan.links.filter(l => at.has(l.source) && at.has(l.target));
  const starts = new Map(), ends = new Map();
  const offset = (map, id) => { const seen = map.get(id) || 0; map.set(id, seen + 1); return seen; };
  const edges = links.map(link => {
    const a = at.get(link.source), b = at.get(link.target);
    const x1 = a.x + a.width / 2, x2 = b.x + b.width / 2;
    let from, to, c1, c2, label, arrow = true;
    if (a.y === b.y) {
      // Same row: a small arc in the gap beneath it.
      from = [x1, a.y + CHAIN_HEIGHT]; to = [x2, b.y + CHAIN_HEIGHT];
      c1 = [from[0], from[1] + 16]; c2 = [to[0], to[1] + 16];
      label = [(x1 + x2) / 2, from[1] + 12]; arrow = false;
    } else {
      // Several arrows at one node fan out a little instead of covering each other.
      const outgoing = links.filter(l => l.source === link.source).length, incoming = links.filter(l => l.target === link.target).length;
      from = [x1 + (offset(starts, link.source) - (outgoing - 1) / 2) * 7, a.y + CHAIN_HEIGHT];
      to = [x2 + (offset(ends, link.target) - (incoming - 1) / 2) * 7, b.y - 1];
      const bend = (to[1] - from[1]) * 0.45;
      c1 = [from[0], from[1] + bend]; c2 = [to[0], to[1] - bend];
      // The middle of the curve, where its label sits.
      label = [(from[0] + 3 * c1[0] + 3 * c2[0] + to[0]) / 8, (from[1] + 3 * c1[1] + 3 * c2[1] + to[1]) / 8];
    }
    const point = ([x, y]) => `${Math.round(x * 10) / 10} ${Math.round(y * 10) / 10}`;
    return `<g class="desk-chain-edge ${link.type}" data-ends="${link.source}|${link.target}"><path class="desk-chain-link" d="M ${point(from)} C ${point(c1)}, ${point(c2)}, ${point(to)}"${arrow ? ` marker-end="url(#desk-arrow-${link.type})"` : ''}><title>${escapeHtml(`${deskConcept(link.source)?.term} —${DESK_RELATIONS[link.type]}→ ${deskConcept(link.target)?.term}：${link.fact}`)}</title></path><text class="desk-chain-label" x="${Math.round(label[0])}" y="${Math.round(label[1])}">${DESK_RELATIONS[link.type]}</text></g>`;
  }).join('');
  svg.innerHTML = `<defs>${defs}</defs>${edges}`;
  graph.classList.toggle('labels', links.length > 0 && links.length <= CHAIN_LABELS);
  lightDeskChain();
}

// The concept being pointed at or opened keeps its own links; everything else steps back.
function lightDeskChain() {
  const graph = $('#desk-chain-rows');
  if (!graph) return;
  const focus = chainFocus || (desk.pane === 'lesson' && desk.view.kind === 'concept' ? desk.view.id : null);
  const near = new Set(focus ? [focus] : []);
  for (const edge of graph.querySelectorAll('.desk-chain-edge')) {
    const ends = edge.dataset.ends.split('|');
    const lit = !focus || ends.includes(focus);
    edge.classList.toggle('dim', !lit);
    if (lit && focus) ends.forEach(id => near.add(id));
  }
  for (const node of graph.querySelectorAll('.desk-concept')) {
    node.classList.toggle('dim', Boolean(focus) && !near.has(node.dataset.concept));
    node.classList.toggle('current', node.dataset.concept === focus);
  }
  graph.classList.toggle('focused', Boolean(focus));
}

/* The right-hand pane. */
function deskLessonHtml(lesson, options = {}) {
  deskShown.push(lesson);
  return `<article class="lesson heti" data-lesson="${deskShown.length - 1}">${lessonBlocksHtml(lesson, options)}</article>`;
}

function renderDeskPane() {
  const target = $('#desk-lesson');
  if (!target || !desk.item) return;
  const key = `${desk.pane}:${JSON.stringify(desk.view)}`;
  const scrollTop = desk.paneView === key ? target.scrollTop : 0;
  deskShown = [];
  const count = deskFigureEntries().length;
  const views = {section: renderDeskSection, concept: renderDeskConcept, term: renderDeskConcept, saved: renderDeskSaved, summary: renderDeskSummary, route: renderDeskInvite};
  target.innerHTML = `<div class="desk-tabs" role="tablist" aria-label="右侧内容"><button role="tab" data-pane="lesson" aria-selected="${desk.pane === 'lesson'}">讲解</button><button role="tab" data-pane="figures" aria-selected="${desk.pane === 'figures'}">图表解析${count ? `<span>${count}</span>` : ''}</button></div>`
    + (desk.pane === 'figures' ? renderDeskFigures() : views[desk.view.kind](desk.view));
  target.querySelectorAll('.source-locate[data-block]').forEach(button => { button.dataset.quote = deskQuoteFor(button); });
  typesetLesson(target);
  paintDeskRegion();
  target.scrollTop = scrollTop;
  desk.paneView = key;
}

function deskQuoteFor(button) {
  const lesson = deskShown[Number(button.closest('[data-lesson]')?.dataset.lesson)];
  const sources = lesson?.blocks?.[Number(button.dataset.block)]?.sources || [];
  const source = button.dataset.source !== undefined ? sources[Number(button.dataset.source)] : sources.find(s => s.page === Number(button.dataset.page));
  return source?.text || '';
}

function deskCrumbs() {
  return desk.stack.length ? `<nav class="desk-crumbs"><button class="desk-back-step" data-back>${deskIcon('arrow-left')}返回上一步</button></nav>` : '';
}

function renderDeskInvite() {
  const model = deskModelReady();
  if (desk.pending?.key === 'route') return `${deskCrumbs()}<p class="desk-progress" role="status"><i></i>正在通读全文并规划阅读路线…</p>`;
  if (deskPlan()) return `${deskCrumbs()}<div class="desk-empty"><h3>从左侧选择一节</h3><p>每一节都是为这篇论文单独规划的，并写明了读完能回答的问题。</p></div>`;
  return `${deskCrumbs()}<div class="desk-empty"><h3>还没有这篇论文的阅读路线</h3>
    <p>阅读路线先于讲解：它决定讲什么、按什么顺序讲，以及哪些概念必须先弄懂。规划后，每一节都可以单独生成讲解。</p>
    ${desk.route.draft ? deskDraftCard(desk.route.draft, 'route') : `<button class="primary-button" data-generate data-kind="route" ${model ? '' : 'disabled'}>规划阅读路线（消耗 Token）</button>`}
    <p class="desk-note">${deskModelNote()}</p></div>`;
}

function renderDeskSection({id}) {
  const plan = deskPlan(), section = deskSection(id);
  if (!section) return renderDeskInvite();
  const index = plan.sections.indexOf(section) + 1, status = deskSectionState(id), current = deskCurrent();
  const concepts = section.concepts.map(deskConcept).filter(Boolean);
  const options = {concepts: plan.concepts, locate: Boolean(desk.pdf)};
  let body;
  if (status === 'earlier') {
    // What was paid for stays readable; a new lesson for the current file is a separate, explicit choice.
    const version = [...desk.route.reading].reverse().find(v => v.sections?.[id]);
    const lesson = deskBody(version.fingerprint, id);
    body = '<p class="desk-warning">这一节的讲解写于更换 PDF 之前，页码和内容可能与当前文件不一致。</p>'
      + deskLessonBody({status: 'new', kind: 'section', id, generate: '按当前 PDF 重新生成（消耗 Token）'})
      + (typeof lesson === 'string' ? deskBodyPlaceholder(lesson, version.fingerprint, id) : lesson ? deskLessonHtml(lesson, options) : '');
  } else {
    const lesson = deskBody(desk.route.fingerprint, id);
    body = deskLessonBody({status, lesson: typeof lesson === 'object' ? lesson : null,
      bodyState: typeof lesson === 'string' ? lesson : '', fingerprint: desk.route.fingerprint,
      draft: current?.drafts?.[id], kind: 'section', id, generate: '生成本节讲解（消耗 Token）',
      empty: '<div class="desk-empty"><h3>这一节会怎样讲</h3><p>围绕上面的目标解释本文的具体机制、数据和条件；原文、补充背景与推断分开标注，每一段都给出可定位的原文依据。</p></div>'});
  }
  return `${deskCrumbs()}<header class="lesson-head"><div class="lesson-kicker">第 ${index} 节${section.pages?.length ? ` · ${deskPageText(section.pages)}` : ''}</div>
    <h3>${escapeHtml(section.title)}</h3>
    ${section.goal ? `<p class="lesson-goal"><span>本节要回答</span>${escapeHtml(section.goal)}</p>` : ''}
    ${section.why ? `<p class="lesson-why">${escapeHtml(section.why)}</p>` : ''}
    ${concepts.length ? `<div class="lesson-concepts"><span>本节概念</span>${concepts.map(deskConceptPill).join('')}</div>` : ''}</header>${body}`;
}

function deskLessonBody({status, lesson = null, draft = null, kind, id, term = '', generate = '', empty = '', bodyState = '', fingerprint = ''}) {
  const key = `${kind}:${kind === 'concept' ? deskTermKey(term) : id}`;
  const options = {concepts: deskPlan()?.concepts, locate: Boolean(desk.pdf)};
  if (desk.pending?.key === key) {
    return `<div class="lesson-toolbar"><span class="desk-progress" role="status"><i></i>模型正在生成，通常需要 1–3 分钟…</span><button class="text-button" data-cancel>取消</button></div>`
      + (lesson ? `<p class="desk-note">正在重新生成；下面仍是已保存的讲解。</p>${deskLessonHtml(lesson, options)}` : '');
  }
  if (bodyState) return deskBodyPlaceholder(bodyState, fingerprint, id);
  const mark = ` data-kind="${kind}"${term ? ` data-term="${escapeHtml(term)}"` : ''} data-id="${escapeHtml(id)}"`;
  const model = deskModelReady();
  let html = '<div class="lesson-toolbar">';
  if (lesson) html += `<span class="lesson-saved">已保存于 ${escapeHtml(deskSavedTime(lesson.generatedAt))}${lesson.model ? ` · ${escapeHtml(lesson.model)}` : ''}</span><button class="text-button" data-regenerate${mark} ${model ? '' : 'disabled'}>重新生成 · 消耗 Token</button>`;
  else if (draft) html += `<button class="secondary-button" data-repair${mark} ${model && draft.content?.trim() ? '' : 'disabled'}>重新整理已存答复（免费）</button><button class="text-button" data-regenerate${mark} ${model ? '' : 'disabled'}>重新生成（消耗 Token）</button>`;
  else html += `<button class="primary-button" data-generate${mark} ${model ? '' : 'disabled'}>${escapeHtml(generate)}</button><span class="desk-note">${deskModelNote()}</span>`;
  html += `</div>${desk.error && desk.errorKey === key ? `<p class="analysis-error" role="alert">${escapeHtml(desk.error)}</p>` : ''}`;
  if (draft) html += deskDraftCard(draft, kind, term, id);
  if (lesson) html += deskLessonHtml(lesson, options);
  else if (!draft && empty) html += empty;
  return html;
}

function deskDraftCard(draft, kind, term = '', id = '') {
  const hasText = Boolean(draft.content?.trim());
  const mark = ` data-kind="${kind}"${term ? ` data-term="${escapeHtml(term)}"` : ''} data-id="${escapeHtml(id)}"`;
  const reason = !hasText && draft.finishReason === 'length'
    ? '模型在输出正文前用完了本次输出预算（思考也会占用）。可以在模型设置中调高输出预算或调整思考模式后重新生成。'
    : draft.formatError || '答复等待本地整理。';
  return `<section class="lesson-draft"><strong>${hasText ? '本次答复已保存在本电脑，还没整理成完整讲解' : '本次没有生成正文，已保留请求状态'}</strong>
    <p>${escapeHtml(reason)}</p>
    ${hasText ? `<button class="secondary-button" data-repair${mark}>重新整理已存答复（免费）</button><details><summary>查看原始答复</summary><pre>${escapeHtml(draft.content)}</pre></details>` : ''}
    ${draft.usage?.completionTokens !== undefined ? `<p>本次输出 ${escapeHtml(draft.usage.completionTokens)} Token${draft.usage.reasoningTokens !== undefined ? `，其中思考 ${escapeHtml(draft.usage.reasoningTokens)} Token` : ''}。${draft.usage.promptTokens !== undefined ? `输入 ${escapeHtml(draft.usage.promptTokens)} Token` : ''}${draft.usage.promptCacheHitTokens !== undefined ? `，缓存命中 ${escapeHtml(draft.usage.promptCacheHitTokens)} / 未命中 ${escapeHtml(draft.usage.promptCacheMissTokens ?? 0)} Token（命中按约 1/10 计价）` : ''}。</p>` : ''}</section>`;
}

function renderDeskConcept(view) {
  const plan = deskPlan(), concept = view.kind === 'concept' ? deskConcept(view.id) : null;
  if (view.kind === 'concept' && !concept) return renderDeskInvite();
  const term = concept?.term || view.term;
  const saved = (desk.analysis?.terms || []).find(t => deskTermKey(t.term) === deskTermKey(term));
  const lessonId = concept?.lessonId || (desk.terms?.chapters || []).find(c => deskTermKey(c.term) === deskTermKey(term))?.id;
  const reading = desk.terms?.reading || {};
  const lesson = lessonId ? reading.sections?.[lessonId] : null, draft = lessonId ? reading.drafts?.[lessonId] : null;
  const related = id => { const c = deskConcept(id); return c ? deskConceptPill(c) : ''; };
  const relation = link => `<li>${link.source === concept?.id ? `<span class="concept-relation">—${DESK_RELATIONS[link.type]}→</span>${related(link.target)}` : `${related(link.source)}<span class="concept-relation">—${DESK_RELATIONS[link.type]}→</span><span class="concept-self">本概念</span>`}<p>${escapeHtml(link.fact)}</p></li>`;
  const links = concept ? plan.links.filter(l => l.source === concept.id || l.target === concept.id) : [];
  const sources = concept?.sources?.length ? concept.sources : saved?.page ? [{page: saved.page, text: saved.context || ''}] : [];
  return `${deskCrumbs()}<header class="concept-head"><div class="lesson-kicker">概念 · ${DESK_KINDS[concept?.kind] || '术语'}</div>
    <h3 lang="en">${escapeHtml(term)}</h3>${concept?.zh ? `<p class="concept-zh">${escapeHtml(concept.zh)}</p>` : ''}
    ${concept?.aliases?.length ? `<p class="concept-aliases">文中也写作 ${concept.aliases.map(escapeHtml).join('、')}</p>` : ''}
    ${concept?.gloss || saved?.explanation ? `<p class="concept-gloss">${escapeHtml(concept?.gloss || saved.explanation)}</p>` : ''}
    ${concept?.role || saved?.context ? `<p class="concept-role"><span>${concept?.role ? '在本文中' : '本文语境'}</span>${escapeHtml(concept?.role || saved.context)}</p>` : ''}</header>
    ${links.length ? `<section class="concept-relations"><h4>与其它概念的关系</h4><ul>${links.map(relation).join('')}</ul></section>` : ''}
    ${sources.length ? `<section class="concept-sources"><h4>原文位置</h4>${sources.map(s => desk.pdf ? `<button class="source-locate" data-page="${s.page}" data-quote="${escapeHtml(s.text)}">第 ${s.page} 页</button>` : `<span>第 ${s.page} 页</span>`).join('')}</section>` : ''}
    ${deskLessonBody({status: lesson ? 'saved' : draft ? 'draft' : 'new', lesson, draft, kind: 'concept', id: lessonId || deskTermKey(term), term,
      generate: '讲透这个概念（消耗 Token）',
      empty: `<div class="desk-empty"><h3>精讲会讲什么</h3><p>含义与译法 → 理解它需要的基础 → 工作机制 → 在本文中的作用 → 教学例子与必要公式 → 容易混淆的概念 → 自检题。论文事实与补充教学分开标注。</p></div>`})}`;
}

function renderDeskSaved({id, fingerprint}) {
  const lesson = deskBody(fingerprint, id);
  if (!lesson) return `${deskCrumbs()}<div class="desk-empty"><h3>这份讲解已不存在</h3></div>`;
  if (typeof lesson === 'string') return `${deskCrumbs()}${deskBodyPlaceholder(lesson, fingerprint, id)}`;
  const same = fingerprint === desk.route.fingerprint;
  return `${deskCrumbs()}<header class="lesson-head"><div class="lesson-kicker">${same ? '此前的通用章节' : '更换 PDF 前的讲解'} · 只读</div><h3>${escapeHtml(lesson.title || DESK_CHAPTERS[id] || id)}</h3>
    <p class="lesson-why">${same ? '这是阅读路线出现之前生成的章节，不针对某一节的阅读目标。' : '这篇讲解写于 PDF 更换之前，页码可能与当前文件不一致。'}</p></header>
    ${deskLessonHtml(lesson, {concepts: deskPlan()?.concepts, locate: same && Boolean(desk.pdf)})}<p class="lesson-saved">已保存于 ${escapeHtml(deskSavedTime(lesson.generatedAt))}${lesson.model ? ` · ${escapeHtml(lesson.model)}` : ''}</p>`;
}

function renderDeskSummary() {
  const summary = desk.analysis?.summary || {};
  return `${deskCrumbs()}<header class="lesson-head"><div class="lesson-kicker">旧版论文解读 · 只读</div><h3>${escapeHtml(desk.item.title)}</h3></header>
    <article class="lesson heti">${Object.entries(DESK_SUMMARY).map(([key, title]) => `<section class="lesson-block"><header class="lesson-block-head"><h4>${title}</h4></header><div class="lesson-prose"><p class="reading-paragraph">${escapeHtml(summary[key] || '原文未说明')}</p></div></section>`).join('')}</article>`;
}

/* Figure reading: the browser draws the selected region and the model explains it. */
function deskFigureEntries() {
  if (!desk.pdf) return [];
  const saved = desk.analysis || {}, entries = {};
  for (const [key, value] of Object.entries({...saved.figureDrafts, ...saved.figures})) {
    if (!key.startsWith(`${desk.pdf.key}:`) || !value) continue;
    entries[key] = {key, page: value.page || Number(key.slice(desk.pdf.key.length + 1)), region: value.region || null,
      figure: saved.figures?.[key] || null, draft: saved.figureDrafts?.[key] || null};
  }
  return Object.values(entries).sort((a, b) => a.page - b.page);
}

function renderDeskFigures() {
  if (!desk.pdf) return '<div class="desk-empty"><h3>没有可用的 PDF</h3><p>图表解析需要本地 PDF。请在 Zotero 中为这篇文献添加 PDF 后刷新。</p></div>';
  const entries = deskFigureEntries(), current = desk.figure;
  const key = current ? `${desk.pdf.key}:${current.page}${current.region ? `:crop:${current.region.join(',')}` : ''}` : '';
  const entry = entries.find(e => e.key === key);
  const figure = entry?.figure || null, draft = entry?.draft || null;
  const history = desk.analysis?.figureHistory?.[key] || [];
  const shown = current?.revision >= 0 ? history[current.revision] : figure;
  const page = desk.viewer?.currentPageNumber || 1;
  const model = deskModelReady(), busy = `figure:${key}`;
  const mark = ` data-kind="figure" data-id="${escapeHtml(key)}"`;
  let toolbar;
  if (current && desk.pending?.key === busy) toolbar = '<span class="desk-progress" role="status"><i></i>模型正在读图，通常需要 1–2 分钟…</span><button class="text-button" data-cancel>取消</button>';
  else if (!current) toolbar = `<button class="secondary-button" data-capture>${deskIcon('scan')}框选图表</button><button class="secondary-button" data-figure-page ${model ? '' : 'disabled'}>解析第 ${page} 页（消耗 Token）</button>`;
  else if (shown) toolbar = `<button class="secondary-button" data-regenerate${mark} ${model ? '' : 'disabled'}>重新解析（消耗 Token）</button>`;
  else if (draft) toolbar = `<button class="secondary-button" data-repair${mark} ${model && draft.content?.trim() ? '' : 'disabled'}>重新整理已存答复（免费）</button><button class="text-button" data-regenerate${mark} ${model ? '' : 'disabled'}>重新解析（消耗 Token）</button>`;
  else toolbar = `<button class="primary-button" data-generate${mark} ${model ? '' : 'disabled'}>解析${current.region ? '所选图表' : '本页图表'}（消耗 Token）</button><button class="text-button" data-capture>重新框选</button>`;
  return `<header class="lesson-head"><div class="lesson-kicker">图表解析${current ? ` · 第 ${current.page} 页` : ''}</div>
    <h3>${current ? (current.region ? '框选的图表' : '当前页') : '选一张图表'}</h3>
    <p class="lesson-why">${current ? (current.region ? '讲解只依据框选范围内的内容；请把图题、坐标轴和图例一起框进去。' : '没有框选时，模型看到的是当前整页；一页有多幅图时请分别框选。') : '在原文工具栏点「框选图表」拖出图的范围，或点「解析本页图表」。'}</p></header>
    <div class="lesson-toolbar">${toolbar}</div>
    ${history.length && shown ? `<label class="desk-revision">解析记录 <select data-figure-revision><option value="-1">最新解析</option>${history.map((h, i) => `<option value="${i}" ${current.revision === i ? 'selected' : ''}>此前解析 ${i + 1} · ${escapeHtml(deskSavedTime(h.generatedAt) || '已保存')}</option>`).join('')}</select></label>` : ''}
    ${desk.error && desk.errorKey === busy ? `<p class="analysis-error" role="alert">${escapeHtml(desk.error)}</p>` : ''}
    ${entries.length ? `<div class="desk-figure-list"><span>已解析</span>${entries.map(e => `<button class="desk-figure-entry" data-figure="${escapeHtml(e.key)}" aria-current="${e.key === key}">第 ${e.page} 页 · ${e.region ? '框选' : '整页'}${e.figure ? '' : ' · 待整理'}</button>`).join('')}</div>` : ''}
    ${draft ? deskDraftCard(draft, 'figure', '', key) : ''}
    ${shown ? `${deskLessonHtml(shown, {figure: true})}<p class="lesson-saved">${current?.revision >= 0 ? '此前解析 · 只读' : `已保存于 ${escapeHtml(deskSavedTime(shown.generatedAt))}`} · ${escapeHtml(shown.model || '模型未记录')}</p>` : ''}
    <p class="desk-note">${deskModelNote()}</p>`;
}

/* Moving between views; the stack lets the reader step back to the section. */
function deskShow(view) {
  if (!desk.item) return;
  if (desk.pane === 'lesson' && JSON.stringify(desk.view) !== JSON.stringify(view)) desk.stack = [...desk.stack.slice(-7), desk.view];
  desk.view = view;
  desk.pane = 'lesson';
  if ((view.kind === 'concept' || view.kind === 'term') && !desk.terms) loadDeskTerms();
  renderDesk();
  $('#desk-lesson').scrollTop = 0;
}

async function loadDeskTerms() {
  const key = desk.key, request = desk.request;
  try {
    const data = await getJson(`/api/items/${key}/term-reading`);
    if (request !== desk.request) return;
    desk.terms = data;
    if (desk.pane === 'lesson' && ['concept', 'term'].includes(desk.view.kind)) renderDesk();
  } catch { /* The concept card stays readable; generating reports its own error. */ }
}

/* Generation: one at a time per desk, cancellable, and paid text is kept even when it cannot be parsed. */
async function deskGenerate(kind, id, term, {force = false, repairOnly = false} = {}) {
  if (desk.pending) return;
  const key = `${kind}:${kind === 'concept' ? deskTermKey(term) : id}`;
  const request = beginAnalysisGeneration(() => {
    if (desk.pending?.request !== request) return;
    Object.assign(desk, {pending: null, error: '本次生成已取消，已有结果保留。', errorKey: key});
    renderDesk();
  });
  Object.assign(desk, {pending: {key, request}, error: ''});
  renderDesk();
  let url = `/api/items/${desk.key}/${kind === 'section' ? 'deep-reading' : kind === 'concept' ? 'term-reading' : kind}`;
  let body = kind === 'section' ? {section: id, force, repairOnly} : kind === 'concept' ? {term, force, repairOnly} : {force, repairOnly};
  try {
    if (kind === 'figure') {
      body = {attachmentKey: desk.pdf.key, page: desk.figure.page, region: desk.figure.region, force, repairOnly, image: await deskFigureImage(desk.figure.page, desk.figure.region)};
      if (desk.pending?.request !== request) return;
    }
    await postJson(url, body, request.options);
    if (desk.pending?.request !== request) return;
    await deskReload();
    if (kind === 'concept') { desk.terms = null; await loadDeskTerms(); }
    desk.error = '';
  } catch (error) {
    if (desk.pending?.request !== request) return;
    desk.error = error.message || String(error);
    desk.errorKey = key;
  } finally {
    finishAnalysisGeneration(request);
    if (desk.pending?.request === request) {
      desk.pending = null;
      if (desk.view.kind === 'section' && !deskSection(desk.view.id)) { desk.view = deskFirstView({}); desk.stack = []; }
      renderDesk();
    }
  }
}

async function deskReload() {
  const key = desk.key, request = desk.request;
  const [route, analysis, terms] = await Promise.all([
    getJson(`/api/items/${key}/route`), getJson(`/api/items/${key}/analysis`),
    desk.terms ? getJson(`/api/items/${key}/term-reading`) : Promise.resolve(null)]);
  if (request !== desk.request) return;
  Object.assign(desk, {route, analysis, bodies: {}});
  if (terms) desk.terms = terms;
  loadItems({quiet: true});
}

/* The PDF, rendered and made selectable by PDF.js. */
function renderDeskSource() {
  const status = $('#desk-source-status');
  $('#desk-capture-toggle').disabled = $('#desk-figure-page').disabled = !desk.pdf;
  if (!desk.pdf) {
    status.textContent = '';
    $('#desk-viewer').innerHTML = `<div class="desk-nopdf"><h3>这篇文献没有可用的 PDF</h3><p>${desk.item.attachments?.some(a => attachmentTypeLabel(a) === 'PDF') ? 'Zotero 中记录了 PDF 附件，但文件不在本电脑。请在 Zotero 中下载后点「刷新文献库」。' : '讲解中的原文定位和图表解析需要本地 PDF。请在 Zotero 中为这篇文献添加 PDF 后刷新。'}</p></div>`;
  }
}

async function mountDeskPdf(pdf, initialPage = 1) {
  const container = $('#desk-viewer'), status = $('#desk-source-status');
  destroyDeskPdf();
  status.textContent = '正在加载原文…';
  try {
    pdfJsModule ||= await import('/static/vendor/pdfjs/build/pdf.mjs');
    pdfViewerModule ||= await import('/static/vendor/pdfjs/web/pdf_viewer.mjs');
    if (!desk.item) return;
    pdfJsModule.GlobalWorkerOptions.workerSrc = '/static/vendor/pdfjs/build/pdf.worker.mjs';
    const eventBus = new pdfViewerModule.EventBus();
    const linkService = new pdfViewerModule.PDFLinkService({eventBus, externalLinkTarget: pdfViewerModule.LinkTarget.BLANK});
    // The component needs an absolutely positioned container whose first child holds the pages.
    container.replaceChildren(Object.assign(window.document.createElement('div'), {className: 'pdfViewer', id: 'desk-pages'}));
    const viewer = new pdfViewerModule.PDFViewer({container, eventBus, linkService, imageResourcesPath: '/static/vendor/pdfjs/web/images/'});
    Object.assign(desk, {viewer, eventBus, linkService});
    eventBus.on('pagesinit', () => {
      viewer.currentScaleValue = 'page-width';
      updateDeskPageControls();
      if (desk.locate) deskGoToPage(desk.locate.page);
    });
    for (const name of ['pagechanging', 'scalechanging']) eventBus.on(name, updateDeskPageControls);
    eventBus.on('textlayerrendered', ({pageNumber}) => applyDeskLocate(pageNumber));
    eventBus.on('pagerendered', paintDeskRegion);
    const loadingTask = pdfJsModule.getDocument({url: `/api/attachments/${pdf.key}/file`, cMapUrl: '/static/vendor/pdfjs/cmaps/', cMapPacked: true,
      standardFontDataUrl: '/static/vendor/pdfjs/standard_fonts/', wasmUrl: '/static/vendor/pdfjs/wasm/', iccUrl: '/static/vendor/pdfjs/iccs/',
      isEvalSupported: false, enableXfa: false});
    desk.loadingTask = loadingTask;
    const loaded = await loadingTask.promise;
    if (desk.loadingTask !== loadingTask) return;
    desk.document = loaded;
    linkService.setDocument(loaded, null);
    linkService.setViewer(viewer);
    viewer.setDocument(loaded);
    status.textContent = desk.locate ? `正在定位到第 ${desk.locate.page} 页…` : '';
  } catch (error) {
    if (desk.viewer) status.textContent = `原文加载失败：${error.message || error}。可以点击「打开原文件」阅读。`;
  }
}

function destroyDeskPdf() {
  const {viewer, linkService, loadingTask} = desk;
  Object.assign(desk, {viewer: null, eventBus: null, linkService: null, document: null, loadingTask: null});
  try { viewer?.setDocument(null); linkService?.setDocument(null); loadingTask?.destroy(); } catch { /* Already closed. */ }
}

function updateDeskPageControls() {
  const viewer = desk.viewer;
  $('#desk-page-count').textContent = desk.document?.numPages || '–';
  if (!viewer || !desk.document) return;
  if (window.document.activeElement !== $('#desk-page')) $('#desk-page').value = viewer.currentPageNumber;
  $('#desk-page').max = desk.document.numPages;
  $('#desk-zoom-label').textContent = `${Math.round(viewer.currentScale * 100)}%`;
  $('#desk-prev').disabled = viewer.currentPageNumber <= 1;
  $('#desk-next').disabled = viewer.currentPageNumber >= desk.document.numPages;
}

function deskGoToPage(page) {
  if (desk.viewer && desk.document) desk.viewer.currentPageNumber = Math.max(1, Math.min(desk.document.numPages, Number(page) || 1));
}

function deskZoom(factor) {
  if (!desk.viewer || !desk.document) return;
  if (factor) desk.viewer.currentScale = Math.max(0.4, Math.min(4, desk.viewer.currentScale * factor));
  else desk.viewer.currentScaleValue = 'page-width';
}

/* Locating a passage: the quote is searched in the page's selectable text. PDF.js
   and the text extractor do not always agree, so shorter leading parts are tried. */
function deskLocate(page, quote = '') {
  if (!desk.pdf || !(page > 0)) return;
  desk.locate = {page, quote};
  $('#desk-source-status').textContent = `正在定位到第 ${page} 页…`;
  deskGoToPage(page);
  applyDeskLocate(page);
}

function deskNormalized(text) {
  const marks = {'\uFB00': 'ff', '\uFB01': 'fi', '\uFB02': 'fl', '\uFB03': 'ffi', '\uFB04': 'ffl', '\u2019': "'", '\u2018': "'", '\u201C': '"', '\u201D': '"',
    '\u2010': '-', '\u2011': '-', '\u2012': '-', '\u2013': '-', '\u2212': '-'};
  let plain = '';
  const positions = [];
  for (let i = 0; i < text.length; i++) {
    const piece = marks[text[i]] || text[i];
    if (/\s/.test(piece) || piece === '\u00AD') continue;
    for (const char of piece.toLowerCase()) { plain += char; positions.push(i); }
  }
  return {plain, positions};
}

function applyDeskLocate(pageNumber) {
  const locate = desk.locate, viewer = desk.viewer, status = $('#desk-source-status');
  if (!locate || !viewer || locate.page !== pageNumber) return;
  const layer = viewer.getPageView(pageNumber - 1)?.textLayer?.div;
  $('#desk-pages')?.querySelectorAll('.desk-hit').forEach(span => span.classList.remove('desk-hit', 'desk-hit-start', 'desk-hit-end'));
  if (!layer) return;
  const spans = [...layer.querySelectorAll('span')].filter(span => !span.classList.contains('markedContent') && !span.childElementCount);
  let full = '';
  const starts = spans.map(span => { const start = full.length; full += span.textContent; return start; });
  const page = deskNormalized(full), quote = deskNormalized(locate.quote).plain;
  const lengths = quote.length > 110 ? [110, 60, 36] : [quote.length];
  let found = null;
  for (const length of lengths) {
    if (length < 12) break;
    const index = page.plain.indexOf(quote.slice(0, length));
    if (index >= 0) { found = [index, index + length]; break; }
  }
  if (!found) {
    status.innerHTML = `已翻到第 ${pageNumber} 页<span>文字层里没有逐字找到这段，请对照原文。</span>`;
    return;
  }
  const from = page.positions[found[0]], to = page.positions[found[1] - 1] + 1;
  let first = null;
  spans.forEach((span, i) => {
    const start = starts[i], end = start + span.textContent.length;
    if (end > from && start < to) {
      span.classList.add('desk-hit', ...(start <= from ? ['desk-hit-start'] : []), ...(end >= to ? ['desk-hit-end'] : []));
      first ||= span;
    }
  });
  first?.scrollIntoView({block: 'center', inline: 'nearest'});
  status.innerHTML = `已在第 ${pageNumber} 页标出原文<button class="text-button" data-clear-locate>清除</button>`;
}

async function deskFigureImage(pageNumber, region) {
  if (!desk.document) throw new Error('原文尚未加载完成，请稍后再试。');
  const page = await desk.document.getPage(pageNumber);
  const base = page.getViewport({scale: 1});
  const [x, y, w, h] = region || [0, 0, 1000, 1000];
  const longest = region ? 2400 : 1800;
  const scale = Math.min(3.5, longest * 1000 / Math.max(base.width * w, base.height * h));
  const viewport = page.getViewport({scale});
  const left = Math.floor(viewport.width * x / 1000), top = Math.floor(viewport.height * y / 1000);
  const right = Math.min(Math.ceil(viewport.width), Math.ceil(viewport.width * (x + w) / 1000));
  const bottom = Math.min(Math.ceil(viewport.height), Math.ceil(viewport.height * (y + h) / 1000));
  const canvas = window.document.createElement('canvas');
  canvas.width = Math.max(1, right - left);
  canvas.height = Math.max(1, bottom - top);
  try {
    await page.render({canvasContext: canvas.getContext('2d'), viewport, transform: [1, 0, 0, 1, -left, -top]}).promise;
  } catch (error) {
    throw new Error(`无法截取图表区域：${error.message || error}`);
  }
  return canvas.toDataURL('image/png').split(',')[1];
}

function paintDeskRegion(reveal = false) {
  $('#desk-pages')?.querySelectorAll('.desk-region').forEach(box => box.remove());
  const region = desk.pane === 'figures' && desk.figure?.region;
  const page = region && $('#desk-pages')?.querySelector(`.page[data-page-number="${desk.figure.page}"]`);
  if (!page) return;
  const [x, y, w, h] = region;
  page.append(Object.assign(window.document.createElement('div'), {className: 'desk-region'}));
  Object.assign(page.lastElementChild.style, {left: `${x / 10}%`, top: `${y / 10}%`, width: `${w / 10}%`, height: `${h / 10}%`});
  // A newly chosen figure is brought into view; later redraws keep the reader's place.
  if (reveal) page.lastElementChild.scrollIntoView({block: 'center', inline: 'nearest'});
}

/* Selecting a figure by dragging over the rendered page. */
function setDeskCapture(active) {
  desk.capture = active ? {} : null;
  document.body.classList.toggle('desk-capturing', active);
  $('#desk-capture').hidden = $('#desk-capture-hint').hidden = !active;
  $('#desk-capture-toggle').setAttribute('aria-pressed', String(active));
  $('#desk-pages')?.querySelectorAll('.desk-capture-box').forEach(box => box.remove());
}

function deskCaptureRegion(start, end) {
  const page = [...$('#desk-pages').querySelectorAll('.page')].find(el => {
    const r = el.getBoundingClientRect();
    return start.clientX >= r.left && start.clientX <= r.right && start.clientY >= r.top && start.clientY <= r.bottom;
  });
  if (!page) return null;
  const r = page.getBoundingClientRect();
  const point = ({clientX, clientY}) => [Math.max(0, Math.min(1000, Math.round((clientX - r.left) * 1000 / r.width))), Math.max(0, Math.min(1000, Math.round((clientY - r.top) * 1000 / r.height)))];
  const [x1, y1] = point(start), [x2, y2] = point(end);
  const region = [Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1)];
  return region[2] < 10 || region[3] < 10 ? null : {page: Number(page.dataset.pageNumber), region};
}

function deskSavedTime(value) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return value || '本电脑';
  const pad = number => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function deskNote(message) {
  $('#desk-source-status').textContent = message;
  setTimeout(() => { if ($('#desk-source-status').textContent === message) $('#desk-source-status').textContent = ''; }, 4000);
}

/* Paper metadata, journal metrics and reading priority, in a drawer over the pane. */
function renderDeskInfo() {
  const item = desk.item;
  if (!item) return;
  const row = ([label, value]) => `<div><dt>${label}</dt><dd>${escapeHtml(value)}</dd></div>`;
  const facts = [['期刊 / 来源', item.publicationTitle], ['日期', item.date], ['DOI', item.doi], ['页码', item.pages],
    ['全部作者', item.creators?.length > 3 ? item.creators.join(' · ') : '']].filter(([, value]) => value);
  $('#desk-info').innerHTML = `<div class="desk-info-head"><h3>文献信息</h3><button class="desk-bar-button" data-info-close aria-label="关闭文献信息">${deskIcon('x')}</button></div>
    <div class="desk-info-body">
      <div class="desk-kicker">${escapeHtml(DESK_TYPES[item.itemType] || item.itemType)} · Zotero ${escapeHtml(item.key)}</div><h2>${escapeHtml(item.title)}</h2>
      <p class="desk-authors">${escapeHtml(authorSummary(item.creators))}</p>
      <div class="desk-info-links">${desk.pdf ? `<button class="secondary-button" data-open-file>${deskIcon('external')}打开原始 PDF</button>` : ''}${item.url ? `<a class="secondary-button" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">来源网页 ↗</a>` : ''}<a class="secondary-button" href="#/items/${encodeURIComponent(item.key)}/discover">查找相关文献 →</a><a class="secondary-button" href="#/memory?paper=${encodeURIComponent(item.key)}">在记忆链中查看 →</a></div>
      ${facts.length ? `<dl class="facts">${facts.map(row).join('')}</dl>` : ''}
      <section class="detail-section"><h3 class="section-label">摘要</h3><p class="abstract">${escapeHtml(item.abstract || '这篇文献没有记录摘要。')}</p></section>
      <div id="paper-priority" class="paper-priority">${paperPriority(item)}</div>
      ${journalDetails(item)}
      <section class="detail-section"><h3 class="section-label">附件</h3>
        ${item.attachments?.length ? item.attachments.map(a => `<div class="attachment"><span class="pdf-icon">${escapeHtml(attachmentTypeLabel(a))}</span><span class="attachment-name">${escapeHtml(a.filename || '附件')}</span><em>${a.exists ? '已找到' : '未找到'}</em></div>`).join('') : '<p class="muted">暂无本地附件</p>'}
        ${!desk.pdf ? `<p class="attachment-hint">${item.attachments?.some(a => attachmentTypeLabel(a) === 'PDF') ? 'PDF 文件未在本电脑找到，请在 Zotero 中确认附件已下载。' : '此条目没有 PDF 附件。讲解中的原文定位和图表解析需要本地 PDF；网页快照是另一种文件。'}</p>` : ''}</section>
    </div>`;
  wirePaperPriority(item);
}

/* Selection tools (translation, cards, term lessons) ask the desk what is being read. */
window.readingDesk = {
  open: openReadingDesk,
  close: closeReadingDesk,
  active: () => Boolean(desk.item),
  openTerm: term => { if (desk.item) deskShow({kind: 'term', term: String(term).replace(/\s+/g, ' ').trim().slice(0, 150)}); },
  refresh: () => { if (desk.item) renderDesk(); },
  selectionContext(element) {
    const page = element.closest('.page')?.dataset.pageNumber, block = element.closest('.lesson-block');
    return {itemKey: desk.key, heading: block?.querySelector('h4')?.textContent || $('#desk-lesson h3')?.textContent || desk.item?.title || '阅读台',
      page: page ? Number(page) : undefined, attachmentKey: page ? desk.pdf?.key : undefined};
  },
};

/* Events. One listener serves every re-render. */
$('#reading-desk').addEventListener('click', event => {
  const button = event.target.closest('button, a[href^="#/"]');
  if (!button || button.disabled) return;
  const href = button.getAttribute('href');
  if (href?.startsWith('#/')) { event.preventDefault(); go(href); return; }
  const generation = button.dataset.generate !== undefined ? {} : button.dataset.regenerate !== undefined ? {force: true} : button.dataset.repair !== undefined ? {repairOnly: true} : null;
  const kind = button.dataset.kind || 'route', id = button.dataset.id || '';
  if (button.matches('.concept-ref')) return deskShow({kind: 'concept', id: button.dataset.concept});
  if (button.dataset.section) { desk.stack = []; return deskShow({kind: 'section', id: button.dataset.section}); }
  if (button.dataset.concept) return deskShow({kind: 'concept', id: button.dataset.concept});
  if (button.dataset.termIndex !== undefined) return deskShow({kind: 'term', term: desk.analysis.terms.filter(t => typeof t?.term === 'string')[Number(button.dataset.termIndex)].term});
  if (button.dataset.earlier !== undefined) return deskShow(deskEarlierLessons()[Number(button.dataset.earlier)].view);
  if (button.dataset.back !== undefined) { desk.pane = 'lesson'; desk.view = desk.stack.pop() || {kind: 'route'}; return renderDesk(); }
  if (button.dataset.pane) { desk.pane = button.dataset.pane; return renderDesk(); }
  if (button.matches('.source-locate')) { event.preventDefault(); return deskLocate(Number(button.dataset.page), button.dataset.quote || ''); }
  if (button.dataset.bodyRetry !== undefined) { delete desk.bodies[deskBodyKey(button.dataset.fp, button.dataset.id)]; return renderDesk(); }
  if (generation) {
    if (generation.force && !window.confirm(kind === 'route' ? '重新规划会替换当前路线；已生成的讲解保留在“此前的解读”中。这会消耗 Token，继续吗？' : '重新生成会调用模型并消耗 Token，已保存的结果仍会保留。继续吗？')) return;
    return deskGenerate(kind, id, button.dataset.term || '', generation);
  }
  switch (button.id) {
    case 'desk-back': go('#/library'); return;
    case 'desk-route-toggle': desk.routeHidden = !desk.routeHidden; return applyDeskLayout();
    case 'desk-info-button': renderDeskInfo(); $('#desk-info').hidden = false; return;
    case 'desk-prev': return deskGoToPage((desk.viewer?.currentPageNumber || 1) - 1);
    case 'desk-next': return deskGoToPage((desk.viewer?.currentPageNumber || 1) + 1);
    case 'desk-zoom-in': return deskZoom(1.2);
    case 'desk-zoom-out': return deskZoom(1 / 1.2);
    case 'desk-fit': return deskZoom(0);
    case 'desk-capture-toggle': return setDeskCapture(!desk.capture);
  }
  if (button.dataset.infoClose !== undefined) $('#desk-info').hidden = true;
  else if (button.dataset.openFile !== undefined && desk.pdf) window.open(`/api/attachments/${desk.pdf.key}/file`, '_blank', 'noopener');
  else if (button.dataset.capture !== undefined) { desk.pane = 'figures'; setDeskCapture(true); renderDesk(); }
  else if (button.dataset.captureCancel !== undefined) setDeskCapture(false);
  else if (button.dataset.figurePage !== undefined) { desk.figure = {page: desk.viewer?.currentPageNumber || 1, region: null, revision: -1}; desk.pane = 'figures'; renderDesk(); }
  else if (button.dataset.figure) {
    const entry = deskFigureEntries().find(e => e.key === button.dataset.figure);
    if (entry) { desk.figure = {...entry, revision: -1}; deskGoToPage(entry.page); paintDeskRegion(true); }
    renderDesk();
  } else if (button.dataset.cancel !== undefined) cancelAnalysisGeneration();
  else if (button.dataset.clearLocate !== undefined) {
    desk.locate = null;
    $('#desk-pages')?.querySelectorAll('.desk-hit').forEach(span => span.classList.remove('desk-hit', 'desk-hit-start', 'desk-hit-end'));
    $('#desk-source-status').textContent = '';
  }
});

$('#reading-desk').addEventListener('change', event => {
  if (event.target.id === 'desk-page') deskGoToPage(event.target.value);
  if (event.target.dataset.figureRevision !== undefined && desk.figure) { desk.figure.revision = Number(event.target.value); renderDesk(); }
});

const deskCaptureLayer = $('#desk-capture');
deskCaptureLayer.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  event.preventDefault();
  deskCaptureLayer.setPointerCapture(event.pointerId);
  deskDrag = {x: event.clientX, y: event.clientY, box: null};
});
deskCaptureLayer.addEventListener('pointermove', event => {
  if (!deskDrag) return;
  const frame = deskCaptureLayer.getBoundingClientRect();
  deskDrag.box ||= deskCaptureLayer.appendChild(Object.assign(window.document.createElement('div'), {className: 'desk-capture-box'}));
  Object.assign(deskDrag.box.style, {left: `${Math.min(deskDrag.x, event.clientX) - frame.left}px`, top: `${Math.min(deskDrag.y, event.clientY) - frame.top}px`,
    width: `${Math.abs(event.clientX - deskDrag.x)}px`, height: `${Math.abs(event.clientY - deskDrag.y)}px`});
});
deskCaptureLayer.addEventListener('pointerup', event => {
  if (!deskDrag) return;
  const result = deskCaptureRegion({clientX: deskDrag.x, clientY: deskDrag.y}, event);
  setDeskCapture(false);
  deskDrag = null;
  if (result) { desk.figure = {...result, revision: -1}; deskGoToPage(result.page); paintDeskRegion(true); }
  else deskNote('选区太小或不在页面上。请把整幅图连同图题、坐标轴一起框进去。');
  renderDesk();
});
deskCaptureLayer.addEventListener('pointercancel', () => { deskDrag = null; setDeskCapture(false); });

document.addEventListener('keydown', event => {
  if (!desk.item || event.defaultPrevented) return;
  if (event.key === 'Escape') {
    if (desk.capture) setDeskCapture(false);
    else $('#desk-info').hidden = true;
    return;
  }
  const typing = event.target.closest('input, textarea, select, [contenteditable]');
  const modalOpen = document.querySelector('.modal:not(.hidden), #terminology-modal:not(.hidden)') || !$('#translation-panel').hidden;
  if (typing || modalOpen || desk.capture) return;
  const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
  if (step) { event.preventDefault(); deskGoToPage((desk.viewer?.currentPageNumber || 1) + step); }
});

new ResizeObserver(() => drawDeskChain()).observe($('#desk-route'));
for (const [enter, leave] of [['pointerover', 'pointerout'], ['focusin', 'focusout']]) {
  $('#desk-route').addEventListener(enter, event => {
    const node = event.target.closest('.desk-chain-graph .desk-concept');
    if (node && !node.contains(event.relatedTarget)) { chainFocus = node.dataset.concept; lightDeskChain(); }
  });
  $('#desk-route').addEventListener(leave, event => {
    const node = event.target.closest('.desk-chain-graph .desk-concept');
    if (node && !node.contains(event.relatedTarget)) { chainFocus = null; lightDeskChain(); }
  });
}

function applyDeskLayout() {
  document.body.classList.toggle('desk-no-route', desk.routeHidden);
  $('#desk-route-toggle').setAttribute('aria-pressed', String(!desk.routeHidden));
  // Remembered only where the route has its own column.
  if (window.matchMedia('(min-width: 1081px)').matches) {
    try { localStorage.setItem('literature-reviewer:desk-route', desk.routeHidden ? 'hidden' : 'shown'); } catch { /* The choice lasts for this session. */ }
  }
}
try { desk.routeHidden = localStorage.getItem('literature-reviewer:desk-route') === 'hidden'; } catch { /* Default layout. */ }
// Crossing the drawer breakpoint must re-apply the layout instead of leaving a stale body class.
const deskNarrowQuery = window.matchMedia('(max-width: 1080px)');
const syncDeskBreakpoint = () => {
  let stored = null; try { stored = localStorage.getItem('literature-reviewer:desk-route'); } catch { /* Session only. */ }
  desk.routeHidden = deskNarrowQuery.matches || stored === 'hidden';
  applyDeskLayout();
};
if (deskNarrowQuery.addEventListener) deskNarrowQuery.addEventListener('change', syncDeskBreakpoint);
else deskNarrowQuery.addListener(syncDeskBreakpoint);

