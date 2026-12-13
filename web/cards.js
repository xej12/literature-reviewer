/* Reading cards: passages kept while reading, each with its own questions and
   summary. Listing and opening never call a model; asking and summarizing do, only on click. */
const cards = {list: [], request: 0, detail: 0};

function cardsMessage(message = '', failed = false) {
  const box = $('#cards-message');
  if (!box) return;
  box.textContent = message;
  box.classList.toggle('hidden', !message);
  box.classList.toggle('failed', failed);
}

function cardDate(value) {
  return value ? new Date(value).toLocaleDateString('zh-CN', {year: 'numeric', month: 'short', day: 'numeric'}) : '';
}

function cardStatus(message = '', failed = false, area = 'question') {
  const box = $(area === 'summary' ? '#card-summary-status' : '#card-detail-status');
  if (!box) return;
  box.textContent = message;
  box.classList.toggle('failed', failed);
  box.classList.toggle('hidden', !message);
}

async function cardsRoute(cardId = '') {
  cards.request = cards.detail = ++cards.detail;
  await refreshCardsWorkspace();
  if (!cardId) {
    $('#card-detail-view').classList.add('hidden');
    $('#cards-grid').classList.remove('hidden');
    return;
  }
  try {
    const card = await getJson(`/api/cards/${cardId}`);
    renderCardDetail(card);
  } catch (error) {
    cardsMessage(`打开卡片失败：${error.message}`, true);
  }
}

async function refreshCardsWorkspace() {
  const request = ++cards.request;
  cardsMessage('正在读取我的卡片…');
  try {
    const result = await getJson('/api/cards');
    if (request !== cards.request) return;
    cards.list = result.cards || [];
    $('#cards-count').textContent = result.total ?? cards.list.length;
    cardsMessage(result.unreadable ? `${result.unreadable} 个卡片文件无法读取，原文件已保留。` : '', Boolean(result.unreadable));
    paintCardsWorkspace(cards.list);
  } catch (error) {
    cardsMessage(`读取卡片失败：${error.message}`, true);
  }
}

function paintCardsWorkspace(list = []) {
  const target = $('#cards-grid');
  if (!target) return;
  if (!list.length) {
    target.innerHTML = `<div class="cards-empty"><div class="cards-empty-icon"><svg class="workspace-icon" aria-hidden="true"><use href="#workspace-icon-layers"></use></svg></div>
      <h3>把不懂的内容，留成一张卡片</h3><p>在阅读台里划选原文或讲解中的一段，点击“存入卡片”。之后可以在这里围绕它提问，写下自己的总结。</p></div>`;
    return;
  }
  const layers = '<svg class="workspace-icon" aria-hidden="true"><use href="#workspace-icon-layers"></use></svg>', arrow = '<svg class="workspace-icon" aria-hidden="true"><use href="#workspace-icon-chevron-right"></use></svg>';
  target.innerHTML = list.map(card => `<article class="reading-card" data-card-id="${card.id}">
    <button class="reading-card-main" type="button"><span class="reading-card-label">${layers}${card.summary ? '已整理总结' : '待理解的摘录'}</span>
      <h3>${escapeHtml(card.title || '未命名卡片')}</h3>
      ${card.summary ? `<div class="reading-card-summary"><strong>我的总结</strong><p>${escapeHtml(card.summary)}</p></div>` : `<p>${escapeHtml(card.excerpt || '')}</p>`}
      <footer><span>${escapeHtml(card.paper?.title || card.source || '独立卡片')}</span><time>${escapeHtml(cardDate(card.updatedAt || card.createdAt))}</time></footer>
      <span class="reading-card-open">打开卡片 ${arrow}</span></button>
    <button class="reading-card-delete text-button" type="button" aria-label="删除卡片">删除</button></article>`).join('');
  target.querySelectorAll('.reading-card-main').forEach(button => { button.onclick = () => go(`#/cards/${button.closest('.reading-card').dataset.cardId}`); });
  target.querySelectorAll('.reading-card-delete').forEach(button => { button.onclick = event => { event.stopPropagation(); deleteReadingCard(button.closest('.reading-card').dataset.cardId); }; });
}

function renderCardConversation(card) {
  const target = $('#card-conversation');
  if (!target) return;
  const entries = Array.isArray(card.conversation) ? card.conversation : [];
  target.innerHTML = entries.length
    ? entries.map(entry => `<div class="card-message ${entry.role === 'user' ? 'from-user' : 'from-model'}"><span>${entry.role === 'user' ? '我的问题' : '模型回答'}</span><p>${escapeHtml(entry.content)}</p></div>`).join('')
    : '<p class="card-conversation-empty">还没有提问。先写下你真正想弄懂的问题。</p>';
}

function renderCardDetail(card) {
  const view = $('#card-detail-view');
  if (!view) return;
  $('#cards-grid').classList.add('hidden');
  view.classList.remove('hidden');
  const paper = card.paper?.key ? `<button id="card-open-paper" class="text-button">在阅读台中打开这篇论文 →</button>` : '';
  view.innerHTML = `<button id="card-detail-back" class="back-button">← 返回我的卡片</button>
    <div class="card-detail-heading"><div><div class="eyebrow">READING CARD</div><h2>${escapeHtml(card.title || '未命名卡片')}</h2><p>${escapeHtml(card.paper?.title || card.source || '独立卡片')}</p>${paper}</div><button id="card-detail-delete" class="text-button card-delete-action">删除卡片</button></div>
    <section class="card-original"><div class="card-section-label">保存的原文</div><blockquote lang="en">${escapeHtml(card.content)}</blockquote>${card.source ? `<small>来源：${escapeHtml(card.source)}</small>` : ''}</section>
    <section class="card-qa"><div class="card-section-heading"><div><div class="card-section-label">围绕卡片提问</div><p>只有点击“发送问题”才会调用模型。</p></div></div>
      <div id="card-conversation" class="card-conversation"></div>
      <form id="card-question-form" class="card-question-form"><textarea id="card-question" aria-label="围绕卡片提出问题" maxlength="4000" rows="3" placeholder="例如：这个概念在本文中具体承担什么作用？"></textarea><button class="primary-button" type="submit">发送问题</button></form>
      <p id="card-detail-status" class="card-detail-status hidden" role="status"></p></section>
    <section class="card-summary-editor"><div class="card-section-heading"><div><div class="card-section-label">显示在卡片表面的总结</div><p>总结需要你主动点击生成，也可以直接修改后保存。</p></div>
      <div class="card-summary-actions"><button id="card-generate-summary" class="secondary-button" type="button">总结当前内容</button><button id="card-save-summary" class="text-button" type="button">保存修改</button></div></div>
      <textarea id="card-summary-input" aria-label="卡片总结，可自行修改" maxlength="20000" rows="6" placeholder="尚未生成总结；你也可以直接填写。">${escapeHtml(card.summary || '')}</textarea>
      <p id="card-summary-status" class="card-detail-status hidden" role="status"></p></section>`;
  $('#card-summary-input').dataset.savedSummary = card.summary || '';
  renderCardConversation(card);
  $('#card-detail-back').onclick = () => go('#/cards');
  $('#card-detail-delete').onclick = () => deleteReadingCard(card.id, true);
  $('#card-question-form').onsubmit = event => { event.preventDefault(); submitCardQuestion(card.id); };
  $('#card-generate-summary').onclick = () => summarizeReadingCard(card.id);
  $('#card-save-summary').onclick = () => saveReadingCardSummary(card.id);
  if (card.paper?.key) $('#card-open-paper').onclick = () => go(`#/read/${encodeURIComponent(card.paper.key)}`);
}

async function submitCardQuestion(cardId) {
  const input = $('#card-question'), button = $('#card-question-form button');
  const question = input?.value.trim();
  if (!question) return;
  button.disabled = true;
  cardStatus('正在请求模型…');
  try {
    const result = await postJson(`/api/cards/${cardId}`, {action: 'ask', question});
    input.value = '';
    renderCardConversation(result.card);
    cardStatus('回答已保存到这张卡片。');
  } catch (error) {
    cardStatus(`提问失败：${error.message}`, true);
  } finally {
    button.disabled = false;
  }
}

async function summarizeReadingCard(cardId) {
  const button = $('#card-generate-summary');
  if (!button) return;
  button.disabled = true;
  cardStatus('正在总结当前内容，模型调用完成前请勿关闭页面。', false, 'summary');
  try {
    const result = await postJson(`/api/cards/${cardId}`, {action: 'summarize'});
    $('#card-summary-input').value = result.summary || '';
    $('#card-summary-input').dataset.savedSummary = result.summary || '';
    cardStatus('总结已保存，可继续手动修改。', false, 'summary');
  } catch (error) {
    cardStatus(`总结失败：${error.message}`, true, 'summary');
  } finally {
    button.disabled = false;
  }
}

async function saveReadingCardSummary(cardId) {
  const input = $('#card-summary-input'), button = $('#card-save-summary');
  if (!input || !button) return;
  button.disabled = true;
  cardStatus('正在保存修改…', false, 'summary');
  try {
    const result = await postJson(`/api/cards/${cardId}`, {summary: input.value});
    input.value = result.summary || '';
    input.dataset.savedSummary = result.summary || '';
    cardStatus('总结修改已保存。', false, 'summary');
  } catch (error) {
    cardStatus(`保存失败：${error.message}`, true, 'summary');
  } finally {
    button.disabled = false;
  }
}

async function deleteReadingCard(cardId, fromDetail = false) {
  const card = cards.list.find(value => value.id === cardId);
  if (!confirm(`删除卡片“${card?.title || '未命名卡片'}”？`)) return;
  try {
    await postJson(`/api/cards/${cardId}/delete`);
    if (fromDetail) go('#/cards');
    else await refreshCardsWorkspace();
  } catch (error) {
    cardsMessage(`删除失败：${error.message}`, true);
  }
}

window.cardsWorkspace = {
  route: cardsRoute,
  refresh: () => refreshCardsWorkspace().catch(() => {}),
  leave() { cards.request++; },
};
