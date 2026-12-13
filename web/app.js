const state = { collection: "", query: "", items: [], selected: null, model: null, demo: false, listScroll: 0, routeRequest: 0, progressFilter: "all", libraryRequest: 0, libraryLoading: false, lastSync: 0, readingSort: "recent", readingTier: "all", divisionFilter: "all", research: null, page: 1, pageSize: 6, matchingCount: 0 };
const $ = (s) => document.querySelector(s);
const ITEM_TYPES = {journalArticle: '期刊论文', conferencePaper: '会议论文', preprint: '预印本', thesis: '学位论文', book: '图书', bookSection: '图书章节', report: '报告', webpage: '网页'};

// Hash routes are the only navigation: back and forward always reproduce the view.
function go(hash) {
  if (location.hash !== hash) history.pushState(null, "", hash);
  applyRoute();
}

function escapeHtml(value = "") {
  return String(value).replace(/[&<>'"]/g, (c) => ({"&":"&amp;","<":"&lt;",">":"&gt;","'":"&#39;",'"':"&quot;"}[c]));
}

function authorSummary(creators = []) {
  if (!creators.length) return "作者信息未填写";
  return creators.length <= 3 ? creators.join(" · ") : `${creators.slice(0, 3).join(" · ")} 等 ${creators.length} 位`;
}

async function getJson(url) {
  const response = await fetch(url);
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error(payload.error || `请求失败：${response.status}`);
  return payload;
}

async function postJson(url, body = {}, options = {}) {
  const response = await fetch(url, { ...options, method: "POST", headers: { "Content-Type": "application/json", ...options.headers }, body: JSON.stringify(body) });
  const payload = await response.json();
  if (!response.ok || payload.error) throw new Error(payload.error || `请求失败：${response.status}`);
  return payload;
}

let analysisGeneration = null;
function beginAnalysisGeneration(onCancel = () => {}) {
  cancelAnalysisGeneration();
  const request = {id:crypto.randomUUID().replaceAll('-', ''), controller:new AbortController(), cancelled:false, onCancel};
  request.options = {signal:request.controller.signal, headers:{'X-Generation-ID':request.id}};
  analysisGeneration = request;
  return request;
}
function finishAnalysisGeneration(request) {
  if (analysisGeneration === request) analysisGeneration = null;
}
function cancelAnalysisGeneration() {
  const request = analysisGeneration;
  if (!request) return;
  analysisGeneration = null;
  request.cancelled = true;
  request.controller.abort();
  request.onCancel();
  // Aborting fetch alone does not stop the server's upstream model call.
  fetch(`/api/generations/${request.id}/cancel`, {method:'POST', keepalive:true}).then(response => {
    if (!response.ok) throw Error('取消生成未送达服务器，请检查本电脑服务。');
  }).catch(error => showError(error));
}
window.addEventListener('pagehide', cancelAnalysisGeneration);

function showError(error) {
  const box = $("#message");
  box.textContent = error.message || String(error);
  box.classList.remove("hidden");
}

function renderCollections(collections) {
  $("#all-count").textContent = state.allCount ?? "—";
  $("#collections").innerHTML = collections.map((c) => `
    <button class="collection" data-key="${escapeHtml(c.key)}"><span>${escapeHtml(c.name)}</span><strong>${c.itemCount}</strong></button>
  `).join("");
  $("#section-title").textContent = collections.find((c) => c.key === state.collection)?.name || "全部文献";
  document.querySelectorAll(".collection").forEach((button) => {
    button.classList.toggle("active", button.dataset.key === state.collection);
    button.onclick = () => {
      clearTimeout(searchTimer);
      state.collection = button.dataset.key;
      state.query = "";
      $("#search").value = "";
      if (location.hash !== "#/library") go("#/library");
      loadItems();
    };
  });
}

function showWelcomeIfNeeded(health) {
  try { if (localStorage.getItem("literature-reviewer:welcome-seen") === "1") return; } catch {}
  $("#welcome-demo-note").classList.toggle("hidden", !health?.demo);
  $("#welcome-modal").classList.remove("hidden");
}

function dismissWelcome() {
  try { localStorage.setItem("literature-reviewer:welcome-seen", "1"); } catch {}
  $("#welcome-modal").classList.add("hidden");
}

const progressLabels = { all: "全部状态", summary: "已解读", unread: "未解读", terms: "已提取术语", figures: "已解析图表" };

function renderProgress(progress, matchingCount) {
  $("#progress-overview").classList.remove("hidden");
  for (const kind of ["summary", "unread", "terms", "figures"]) $("#progress-" + kind).textContent = progress[kind];
  const percent = progress.total ? Math.round(progress.summary / progress.total * 100) : 0;
  $("#summary-progress-fill").style.width = `${percent}%`;
  $("#summary-progress").setAttribute("aria-valuenow", String(percent));
  $("#summary-progress").setAttribute("aria-valuetext", `${progress.summary} / ${progress.total} 篇已有阅读路线或讲解`);
  $("#progress-scope").textContent = `${$("#section-title").textContent}${state.query ? " · 当前搜索结果" : ""}${state.divisionFilter === "all" ? "" : state.divisionFilter === "available" ? " · 有分区信息" : " · 暂无分区信息"} · ${progress.total} 篇`;
  $("#progress-description").textContent = `已解读 ${progress.summary} / ${progress.total} 篇 · ${percent}% · 查看已保存结果不消耗 Token`;
  document.querySelectorAll(".progress-card").forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.status === state.progressFilter)));
  $("#clear-progress-filter").setAttribute("aria-pressed", String(state.progressFilter === "all"));
  const totalPages = Math.max(1, Math.ceil(state.items.length / state.pageSize));
  $("#results-info").textContent = `${progressLabels[state.progressFilter]} · ${matchingCount} 篇${totalPages > 1 ? ` · 第 ${Math.min(state.page, totalPages)} / ${totalPages} 页` : ""}`;
}

function analysisBadges(item) {
  const saved = item.analysisStatus || {};
  const label = saved.route ? "已有阅读路线" : saved.summary ? "讲解已保存" : "未解读";
  return `<div class="analysis-badges"><span class="analysis-badge ${saved.summary ? "done" : "pending"}">${label}</span>${saved.terms ? `<span class="analysis-badge done">术语已保存</span>` : ""}${saved.figures ? `<span class="analysis-badge done">图表 ${saved.figureCount} 项</span>` : ""}</div>`;
}

function renderItems() {
  const target = $("#items");
  const pagination = $("#library-pagination");
  if (!state.items.length) {
    target.innerHTML = `<div class="no-results"><div>⌁</div><p>当前筛选下没有文献</p><small>可以切换分区分类、点击“全部状态”、更换关键词或切换集合</small></div>`;
    pagination.innerHTML = "";
    return;
  }
  const totalPages = Math.max(1, Math.ceil(state.items.length / state.pageSize));
  state.page = Math.min(Math.max(1, state.page), totalPages);
  const start = (state.page - 1) * state.pageSize;
  const visibleItems = state.items.slice(start, start + state.pageSize);
  target.innerHTML = visibleItems.map((item) => `
    <button class="item-card ${state.selected?.key === item.key ? "selected" : ""}" data-key="${item.key}">
      <div class="item-mark" aria-hidden="true"><svg class="workspace-icon"><use href="#workspace-icon-book-open"></use></svg></div>
      <div class="item-main">
        <div class="item-topline"><div class="item-type">${escapeHtml(ITEM_TYPES[item.itemType] || item.itemType)} ${item.attachments?.some((attachment) => attachmentTypeLabel(attachment) === "PDF") ? "· PDF" : item.attachments?.length ? "· 附件" : ""}</div><div class="item-priority">${priorityBadge(item)}</div></div>
        <h3>${escapeHtml(item.title)}</h3>
        <p title="${escapeHtml((item.creators || []).join(' · '))}">${escapeHtml(authorSummary(item.creators))}</p>
        <div class="item-meta">${escapeHtml(item.publicationTitle || "")}${item.date ? ` · ${escapeHtml(item.date)}` : ""}</div>
        <div class="item-status-row">${metricBadges(item)}${analysisBadges(item)}</div>
      </div>
      <div class="arrow" aria-hidden="true"><svg class="workspace-icon"><use href="#workspace-icon-chevron-right"></use></svg></div>
    </button>
  `).join("");
  document.querySelectorAll(".item-card").forEach((card) => card.addEventListener("click", () => selectItem(card.dataset.key)));
  pagination.innerHTML = totalPages > 1 ? `<button class="page-nav-button" data-page="prev" ${state.page===1?'disabled':''}>上一页</button><span>第 ${state.page} / ${totalPages} 页 · 共 ${state.items.length} 篇</span><button class="page-nav-button" data-page="next" ${state.page===totalPages?'disabled':''}>下一页</button>` : `<span>共 ${state.items.length} 篇文献</span>`;
  pagination.querySelectorAll('[data-page]').forEach(button=>button.onclick=()=>{
    if(button.disabled)return;
    state.page += button.dataset.page==='next' ? 1 : -1;
    renderItems();
    const totalPages = Math.max(1, Math.ceil(state.items.length / state.pageSize));
    $("#results-info").textContent = `${progressLabels[state.progressFilter]} · ${state.matchingCount} 篇${totalPages > 1 ? ` · 第 ${state.page} / ${totalPages} 页` : ""}`;
    window.scrollTo({top:0,behavior:'smooth'});
  });
}

function attachmentTypeLabel(attachment) {
  const name = String(attachment.filename || "").toLowerCase();
  if (attachment.contentType === "application/pdf" || name.endsWith(".pdf")) return "PDF";
  if (attachment.contentType === "text/html" || name.endsWith(".html") || name.endsWith(".htm")) return "网页";
  return "附件";
}

function selectItem(key) {
  state.listScroll = window.scrollY;
  go(`#/read/${encodeURIComponent(key)}`);
}

function openSettings() {
  getJson("/api/model").then((config) => {
    $("#setting-base-url").value = config.baseUrl || "";
    $("#setting-model").value = config.model || "";
    $("#setting-api-key").value = "";
    $("#setting-output-tokens").value = config.generation?.maxOutputTokens ?? "";
    $("#setting-thinking-mode").value = config.generation?.thinkingMode || "auto";
    $("#setting-provider").value = providerFor(config.baseUrl, config.model);
    refreshGenerationSettingsHint();
    $("#settings-message").textContent = config.configured ? "当前已有可用配置。重新填写 API Key 可覆盖。" : "尚未配置模型。";
    $("#settings-modal").classList.remove("hidden");
    $("#setting-base-url").focus();
  }).catch(showError);
}

const providerPresets = {
  openai: {baseUrl: "https://api.openai.com/v1", model: "gpt-4o-mini"},
  deepseek: {baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat"},
  ollama: {baseUrl: "http://127.0.0.1:11434/v1", model: "llama3.2"},
  lmstudio: {baseUrl: "http://127.0.0.1:1234/v1", model: "local-model"},
};
function providerFor(baseUrl = "") {
  const value = String(baseUrl).toLowerCase();
  if (value.includes("api.openai.com")) return "openai";
  if (value.includes("api.deepseek.com")) return "deepseek";
  if (value.includes(":11434")) return "ollama";
  if (value.includes(":1234")) return "lmstudio";
  return "custom";
}
function applyProviderPreset() {
  const preset = providerPresets[$("#setting-provider").value];
  if (!preset) return;
  $("#setting-base-url").value = preset.baseUrl;
  $("#setting-model").value = preset.model;
  refreshGenerationSettingsHint();
}

function refreshGenerationSettingsHint() {
  let supported = false;
  try {
    supported = new URL($("#setting-base-url").value).hostname === "api.deepseek.com" && ["deepseek-flash", "deepseek-v4-pro"].includes($("#setting-model").value.trim());
  } catch {}
  const mode = $("#setting-thinking-mode");
  mode.disabled = !supported;
  if (!supported) mode.value = "auto";
  const budget = $("#setting-output-tokens").value.trim();
  $("#generation-settings-hint").textContent = budget ? `本次上限为 ${Number(budget).toLocaleString()} Token，请确认在服务支持范围内。` : supported ? `自动预算：DeepSeek 当前文档默认${mode.value === "off" ? "非思考模式 8K" : mode.value === "max" ? "最大思考模式 128K" : "思考模式 64K"}。不会再被本工具固定限制为 8000。` : "自动预算：使用模型服务的默认输出上限。思考模式由该服务控制；需要时可在上方填写更大的输出预算。";
}

function closeSettings() {
  $("#settings-modal").classList.add("hidden");
  $("#settings-button").focus();
}

async function saveSettings() {
  const button = $("#save-settings");
  const message = $("#settings-message");
  button.disabled = true;
  message.textContent = "正在保存…";
  try {
    state.model = await postJson("/api/model", {
      baseUrl: $("#setting-base-url").value,
      model: $("#setting-model").value,
      apiKey: $("#setting-api-key").value,
      maxOutputTokens: $("#setting-output-tokens").value.trim() || null,
      thinkingMode: $("#setting-thinking-mode").value,
    });
    message.textContent = "配置已保存。";
    window.readingDesk?.refresh();
    setTimeout(closeSettings, 500);
  } catch (error) {
    message.textContent = error.message || String(error);
  } finally {
    button.disabled = false;
  }
}

async function testModelConnection() {
  const button = $("#test-model"), message = $("#settings-message");
  button.disabled = true;
  message.textContent = "正在检查服务的 /models 接口，不发送论文内容，也不会调用模型…";
  try {
    const result = await postJson("/api/model/test", {
      baseUrl: $("#setting-base-url").value,
      model: $("#setting-model").value,
      apiKey: $("#setting-api-key").value,
    });
    message.textContent = result.message;
  } catch (error) {
    message.textContent = error.message || String(error);
  } finally { button.disabled = false; }
}

async function applyRoute() {
  const request = ++state.routeRequest;
  const hash = location.hash;
  const read = hash.match(/^#\/read\/([A-Z0-9]+)(?:\?(.*))?$/);
  const memory = hash.match(/^#\/memory(?:\?(.*))?$/);
  const discoveryRoute = hash.match(/^#\/items\/([A-Z0-9]+)\/discover$/);
  const jointRoute = hash.match(/^#\/discover(?:\/([a-f0-9]{64}))?(?:\?seed=([A-Z0-9]+))?$/);
  const cards = hash.match(/^#\/cards(?:\/([a-f0-9]{32}))?$/);
  const inside = Boolean(read || discoveryRoute || jointRoute);
  // Leaving a view stops whatever it was doing: a generation, a poll or a layout animation.
  if (!read && desk.key) closeReadingDesk();
  if (!memory) window.memoryWorkspace?.leave();
  if (!cards) window.cardsWorkspace?.leave();
  window.discoveryWorkspace?.leave();
  window.jointDiscovery?.leave();
  $("#library").classList.toggle("hidden", inside);
  $("#reading-desk").classList.toggle("hidden", !read);
  $("#library-content").classList.toggle("hidden", Boolean(read || cards || memory));
  $("#cards-workspace").classList.toggle("hidden", !cards);
  $("#memory-workspace").classList.toggle("hidden", !memory);
  $('#discovery-workspace').classList.toggle('hidden', !discoveryRoute);
  $('#joint-workspace').classList.toggle('hidden', !jointRoute);
  $('#nav-library').classList.toggle('active', !cards && !memory && !jointRoute);
  $('#nav-cards').classList.toggle('active', Boolean(cards));
  $('#nav-memory').classList.toggle('active', Boolean(memory));
  $('#nav-discover').classList.toggle('active', !!jointRoute);
  if (jointRoute) {
    state.selected = null;
    await window.jointDiscovery.route(jointRoute[1], jointRoute[2]);
    return;
  }
  if (discoveryRoute) {
    state.selected = null;
    await window.discoveryWorkspace.route(discoveryRoute[1]);
    return;
  }
  if (cards) {
    state.selected = null;
    document.title = '我的卡片 · 文献梳理工具';
    await window.cardsWorkspace.route(cards[1] || '');
    return;
  }
  if (memory) {
    state.selected = null;
    document.title = '记忆链 · 文献梳理工具';
    await window.memoryWorkspace.route();
    return;
  }
  if (read) {
    if (request !== state.routeRequest) return;
    await openReadingDesk(read[1], Object.fromEntries(new URLSearchParams(read[2] || "")));
    return;
  }
  const selectedKey = state.selected?.key;
  state.selected = null;
  document.title = "文献梳理工具";
  renderItems();
  window.scrollTo(0, state.listScroll);
  document.querySelector(`.item-card[data-key="${selectedKey}"]`)?.focus({ preventScroll: true });
}

async function loadItems({ quiet = false } = {}) {
  const request = ++state.libraryRequest;
  state.libraryLoading = true;
  $("#refresh-library").disabled = true;
  if (!quiet) $("#sync-status").textContent = "正在读取本电脑 Zotero 和已保存分析…";
  try {
    const params = new URLSearchParams({ limit: "100", status: state.progressFilter, sort: state.readingSort, tier: state.readingTier, division: state.divisionFilter });
    if (state.collection) params.set("collection", state.collection);
    if (state.query) params.set("q", state.query);
    const result = await getJson(`/api/library?${params}`);
    if (request !== state.libraryRequest) return;
    const deletedCollection = Boolean(state.collection && !result.collection);
    state.collection = result.collection;
    state.allCount = result.itemCount;
    state.demo = Boolean(result.demo);
    state.items = result.items;
    state.matchingCount = result.matchingCount;
    state.page = 1;
    $("#health").textContent = result.demo ? "示例模式 · 1 篇" : `Zotero ${result.zoteroVersion || "已连接"} · ${result.itemCount} 篇`;
    $("#health").className = "health ok";
    $("#message").classList.add("hidden");
    renderCollections(result.collections);
    renderProgress(result.progress, result.matchingCount);
    renderReadingContext(result);
    renderItems();
    showWelcomeIfNeeded(result);
    state.lastSync = Date.now();
    $("#sync-status").textContent = `${deletedCollection ? "当前集合已在 Zotero 删除，已切换全部文献。" : ""}本电脑更新于 ${new Date(state.lastSync).toLocaleTimeString("zh-CN", { hour12: false })} · 自动更新`;
  } catch (error) {
    if (request !== state.libraryRequest) return;
    if (!state.lastSync) {
      $("#health").textContent = "文献库连接失败";
      $("#health").className = "health error";
    }
    $("#sync-status").textContent = "刷新失败，请重试；上次读取的内容暂时保留。";
    showError(error);
  } finally {
    if (request === state.libraryRequest) {
      state.libraryLoading = false;
      $("#refresh-library").disabled = false;
    }
  }
}

async function boot() {
  try {
    window.cardsWorkspace?.refresh();
    await Promise.all([getJson("/api/model").then((model) => { state.model = model; }), loadItems()]);
    if (!location.hash) history.replaceState(null, "", "#/library");
    history.scrollRestoration = "manual";
    window.addEventListener("popstate", applyRoute);
    // Collections start open where there is room for them.
    if (window.matchMedia("(min-width: 701px)").matches) { $("#nav-library").setAttribute("aria-expanded", "true"); $("#library-tree").hidden = false; }
    await applyRoute();
  } catch (error) {
    $("#health").textContent = "连接失败";
    $("#health").className = "health error";
    showError(error);
  }
}

$("#nav-library").onclick = () => {
  const button = $("#nav-library"), tree = $("#library-tree");
  const onLibrary = ["", "#", "#/", "#/library"].includes(location.hash);
  if (!onLibrary) { button.setAttribute("aria-expanded", "true"); tree.hidden = false; go("#/library"); return; }
  const expanded = button.getAttribute("aria-expanded") === "true";
  button.setAttribute("aria-expanded", String(!expanded));
  tree.hidden = expanded;
};
$("#nav-cards").onclick = () => go("#/cards");
$("#nav-memory").onclick = () => go("#/memory");

let searchTimer;
$("#search").addEventListener("input", (event) => {
  clearTimeout(searchTimer);
  state.libraryRequest++;
  state.query = event.target.value.trim();
  searchTimer = setTimeout(() => loadItems(), 250);
});
document.querySelectorAll(".progress-card").forEach((button) => button.addEventListener("click", () => {
  state.progressFilter = state.progressFilter === button.dataset.status ? "all" : button.dataset.status;
  loadItems();
}));
$("#clear-progress-filter").addEventListener("click", () => { state.progressFilter = "all"; loadItems(); });
$("#refresh-library").addEventListener("click", () => loadItems());
$("#toggle-research-summary").addEventListener("click", event => {
  const expanded = event.currentTarget.getAttribute('aria-expanded') !== 'true';
  event.currentTarget.setAttribute('aria-expanded', String(expanded));
  event.currentTarget.textContent = expanded ? '收起' : '展开';
  event.currentTarget.closest('.research-target').classList.toggle('expanded', expanded);
});
function refreshIfVisible() {
  if (!document.hidden && !state.libraryLoading && Date.now() - state.lastSync > 5000) loadItems({ quiet: true });
}
window.addEventListener("focus", refreshIfVisible);
document.addEventListener("visibilitychange", refreshIfVisible);
setInterval(refreshIfVisible, 30000);
$("#settings-button").addEventListener("click", openSettings);
$("#close-welcome").addEventListener("click", dismissWelcome);
$("#dismiss-welcome").addEventListener("click", dismissWelcome);
$("#welcome-settings").addEventListener("click", () => { dismissWelcome(); openSettings(); });
$("#close-settings").addEventListener("click", closeSettings);
$("#cancel-settings").addEventListener("click", closeSettings);
$("#save-settings").addEventListener("click", saveSettings);
$("#test-model").addEventListener("click", testModelConnection);
for (const id of ["setting-base-url", "setting-model", "setting-output-tokens", "setting-thinking-mode"]) $("#" + id).addEventListener("input", refreshGenerationSettingsHint);
$("#setting-provider").addEventListener("change", applyProviderPreset);
$("#settings-modal").addEventListener("click", (event) => { if (event.target.id === "settings-modal") closeSettings(); });
// Escape closes the settings dialog before the reading desk consumes the key for its own drawers.
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && !$("#settings-modal").classList.contains("hidden")) { event.preventDefault(); closeSettings(); }
});
$("#welcome-modal").addEventListener("click", (event) => { if (event.target.id === "welcome-modal") dismissWelcome(); });
initReadingControls();
// Reader tools load after this file. Start once all page scripts are available,
// including when localhost API responses arrive immediately.
document.addEventListener('DOMContentLoaded', boot, { once:true });
