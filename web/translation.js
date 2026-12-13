/* Manual selection translation. Selection alone never calls the model. */
let selectedTranslation = null;
let translationRequest = 0;
let cardSaveInFlight = false;
document.body.insertAdjacentHTML('beforeend', `
  <button id="selection-translate" class="primary-button" hidden>译 · 翻译</button>
  <button id="selection-save-card" class="secondary-button" hidden>存入卡片</button>
  <button id="selection-term-lesson" class="secondary-button" hidden>讲透这个概念</button>
  <p id="selection-card-status" role="status" aria-live="polite" hidden></p>
  <aside id="translation-panel" hidden role="dialog" aria-modal="false" aria-labelledby="translation-title">
    <div class="translation-head"><div><small>CONTEXTUAL TRANSLATION</small><h2 id="translation-title">专业翻译</h2></div><button id="translation-close" class="close-button" aria-label="关闭翻译">×</button></div>
    <div id="translation-content" aria-live="polite"></div>
    <button id="translation-glossary" class="text-button">纠正译法 / 查看专业术语表</button>
    <button id="translation-term-lesson" class="secondary-button" hidden>讲透这个概念</button>
  </aside>
  <div id="terminology-modal" class="modal hidden" role="dialog" aria-modal="true" aria-labelledby="terminology-title">
    <div class="modal-card terminology-card"><div class="modal-head"><div><div class="eyebrow">PERSONAL GLOSSARY</div><h2 id="terminology-title">专业术语表</h2></div><button id="terminology-close" class="close-button" aria-label="关闭术语表">×</button></div>
    <p class="modal-intro">这里记录你认可的专业译法，供后续翻译、阅读路线和讲解共同使用。说明领域可避免一词多义；已有解读不会自动重新生成。</p>
    <form id="terminology-form"><label class="setting-field"><span>英文术语</span><input id="terminology-term" maxlength="150" required /></label><label class="setting-field"><span>专业中文译法</span><input id="terminology-chinese" maxlength="150" required /></label><label class="setting-field"><span>领域 / 含义说明</span><textarea id="terminology-note" maxlength="1000" rows="2"></textarea></label><button id="terminology-save" class="primary-button">保存译法（免费）</button></form>
    <p id="terminology-message" role="status"></p><div id="terminology-entries"></div></div>
  </div>`);

function dismissSelectionTranslation() {
  for (const id of ['selection-translate', 'selection-save-card', 'selection-term-lesson', 'selection-card-status', 'translation-panel']) $('#' + id).hidden = true;
  document.body.classList.remove('translation-open');
  translationRequest++;
}

function captureTranslationSelection() {
  const selection = window.getSelection();
  const text = selection?.toString().trim();
  const translate = $('#selection-translate'), card = $('#selection-save-card'), lesson = $('#selection-term-lesson'), status = $('#selection-card-status');
  for (const element of [translate, card, lesson, status]) element.hidden = true;
  // Selection tools belong to the reading desk: its PDF text and its lessons.
  if (!window.readingDesk?.active() || !text || text.length > 2000 || !selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  const element = range.commonAncestorContainer.nodeType === 1 ? range.commonAncestorContainer : range.commonAncestorContainer.parentElement;
  if (!element || element.closest('[hidden], .hidden, #translation-panel, #terminology-modal, input, textarea, button, select, .katex, #desk-capture, .annotationLayer, #desk-route, .desk-bar, .desk-toolbar')) return;
  if (!element.closest('#desk-lesson, #desk-pages')) return;
  const block = element.closest('.lesson-block, .concept-head, .reading-paragraph, p, blockquote') || element;
  const surrounding = block.textContent || text;
  const position = surrounding.indexOf(text);
  const start = Math.max(0, position - 1500);
  const where = readingDesk.selectionContext(element);
  selectedTranslation = {itemKey: where.itemKey, text, context: surrounding.slice(start, start + 6000),
    heading: where.page ? `PDF 原文 · ${where.heading}` : where.heading, page: where.page, attachmentKey: where.attachmentKey};
  const rect = range.getBoundingClientRect();
  cardSaveInFlight = false;
  card.dataset.saved = 'false';
  card.textContent = '存入卡片';
  card.style.cursor = 'pointer';
  status.className = 'selection-card-status';
  // Position the actions as a group; clamping them individually overlaps the
  // buttons when the selection is close to the bottom of the viewport.
  const actions = [translate, card, lesson];
  lesson.hidden = text.length > 150;
  const gap = 7;
  const visible = actions.filter(action => !action.hidden);
  const height = visible.reduce((total, action) => total + action.offsetHeight, 0) + gap * (visible.length - 1);
  const width = Math.max(...visible.map(action => action.offsetWidth));
  const left = Math.max(8, Math.min(rect.left, innerWidth - width - 8));
  const preferredTop = rect.bottom + gap + height <= innerHeight - 8 ? rect.bottom + gap : rect.top - height - gap;
  let top = Math.max(8, Math.min(preferredTop, innerHeight - height - 8));
  for (const action of visible) {
    action.hidden = false;
    action.style.left = `${left}px`;
    action.style.top = `${top}px`;
    top += action.offsetHeight + gap;
  }
}

async function saveSelectionCard() {
  if (!selectedTranslation || cardSaveInFlight) return;
  const button = $('#selection-save-card');
  if (button.dataset.saved === 'true') return;
  const status = $('#selection-card-status');
  cardSaveInFlight = true;
  button.disabled = true;
  button.textContent = '正在保存…';
  status.className = 'selection-card-status is-loading';
  status.textContent = '正在保存到“我的卡片”…';
  const {left, top} = button.style;
  Object.assign(status.style, {left, top: `${parseFloat(top) + button.offsetHeight + 7}px`});
  const text = selectedTranslation.text.trim();
  try {
    const source = `${selectedTranslation.heading || '阅读台'}${selectedTranslation.page ? ` · PDF 第 ${selectedTranslation.page} 页` : ''}`;
    await postJson('/api/cards', {title: `${selectedTranslation.heading || '阅读摘录'} · ${text.replace(/\s+/g, ' ').slice(0, 45)}`, content: text, source, itemKey: selectedTranslation.itemKey});
    button.textContent = '已存入卡片';
    button.dataset.saved = 'true';
    button.style.cursor = 'default';
    status.className = 'selection-card-status is-success';
    status.textContent = '已保存到“我的卡片”。';
    // Refreshing the count is best-effort and must not mask a successful save.
    window.cardsWorkspace?.refresh();
  } catch (error) {
    button.textContent = '存入卡片';
    button.style.cursor = 'pointer';
    status.className = 'selection-card-status is-error';
    status.textContent = `保存失败：${error.message || String(error)}`;
  } finally {
    cardSaveInFlight = false;
    button.disabled = false;
    status.hidden = false;
  }
}

async function runSelectionTranslation(selection = selectedTranslation, force = false) {
  if (!selection) return;
  const request = ++translationRequest;
  for (const id of ['selection-translate', 'selection-save-card', 'selection-term-lesson', 'selection-card-status']) $('#' + id).hidden = true;
  $('#translation-panel').hidden = false;
  document.body.classList.add('translation-open');
  $('#translation-term-lesson').hidden = selection.text.length > 150;
  $('#translation-term-lesson').onclick = () => { dismissSelectionTranslation(); readingDesk.openTerm(selection.text); };
  const content = $('#translation-content');
  content.innerHTML = `<div class="translation-original"><small>原文</small><p>${escapeHtml(selection.text)}</p></div><p role="status">正在查询术语表与已存译文；需要时调用已配置模型…</p>`;
  try {
    const result = await postJson(`/api/items/${selection.itemKey}/translate`, {...selection, force});
    if (request !== translationRequest) return;
    content.innerHTML = `<div class="translation-original"><small>原文</small><p>${escapeHtml(selection.text)}</p></div><div class="translation-answer"><small>中文译文</small><p>${escapeHtml(result.translation)}</p></div>${result.explanation ? `<section><h3>专业含义 / 句意</h3><p>${escapeHtml(result.explanation)}</p></section>` : ''}${result.uncertainty ? `<p class="translation-caution">${escapeHtml(result.uncertainty)}</p>` : ''}${(result.notices || []).map(n=>`<p class="translation-caution">${escapeHtml(n)}</p>`).join('')}${result.terms?.length ? `<section><h3>采用的术语约定</h3>${result.terms.map(t=>`<p>${escapeHtml(t.term)} → ${escapeHtml(t.translation)}</p>`).join('')}</section>` : ''}<p class="translation-meta">${escapeHtml(result.source)} · ${result.method === 'glossary' ? '本地查询，不消耗 Token' : result.cached ? '已保存译文，不消耗 Token' : '已保存到当前文献'}</p>${result.method === 'model' ? `<button id="translation-retry" class="text-button">重新翻译（消耗 Token）</button>` : ''}`;
    $('#translation-retry')?.addEventListener('click', () => {
      if (confirm('重新翻译会调用模型并消耗 Token，继续吗？')) runSelectionTranslation(selection, true);
    });
  } catch (error) {
    if (request === translationRequest) content.insertAdjacentHTML('beforeend', `<p class="analysis-error" role="alert">${escapeHtml(error.message || String(error))}</p>`);
  }
}

async function openTerminology() {
  for (const id of ['selection-translate', 'selection-save-card', 'selection-term-lesson', 'selection-card-status']) $('#' + id).hidden = true;
  $('#terminology-modal').classList.remove('hidden');
  $('#terminology-message').textContent = '正在读取本地术语表…';
  try {
    const data = await getJson('/api/terminology');
    paintTerminology(data);
    $('#terminology-message').textContent = '点击词条可修改译法。';
  } catch (error) { $('#terminology-message').textContent = error.message; }
}

function paintTerminology(data) {
  $('#terminology-entries').innerHTML = data.entries.map((e,i)=>`<button type="button" class="terminology-entry" data-entry="${i}"><strong>${escapeHtml(e.term)} <span>→ ${escapeHtml(e.translation)}</span></strong><small>${escapeHtml(e.note || '')}</small><em>${escapeHtml(e.source)}</em></button>`).join('');
  $('#terminology-entries').querySelectorAll('button').forEach(button=>button.onclick=()=>{
    const entry = data.entries[Number(button.dataset.entry)];
    $('#terminology-term').value = entry.term;
    $('#terminology-chinese').value = entry.translation;
    $('#terminology-note').value = entry.note || '';
    $('#terminology-term').focus();
  });
}

for (const id of ['selection-translate', 'selection-save-card', 'selection-term-lesson']) $('#' + id).addEventListener('pointerdown', event => event.preventDefault());
$('#selection-translate').addEventListener('click', () => runSelectionTranslation());
$('#selection-save-card').addEventListener('click', saveSelectionCard);
$('#selection-term-lesson').addEventListener('click', () => { const text = selectedTranslation?.text; window.getSelection()?.removeAllRanges(); dismissSelectionTranslation(); readingDesk.openTerm(text); });
$('#translation-close').onclick = dismissSelectionTranslation;
$('#translation-glossary').onclick = openTerminology;
$('#terminology-close').onclick = ()=>$('#terminology-modal').classList.add('hidden');
$('#terminology-modal').onclick = event=>{if(event.target.id==='terminology-modal') $('#terminology-modal').classList.add('hidden');};
$('#terminology-form').onsubmit = async event=>{
  event.preventDefault();
  const button = $('#terminology-save');button.disabled=true;
  try {
    const data = await postJson('/api/terminology', {term:$('#terminology-term').value,translation:$('#terminology-chinese').value,note:$('#terminology-note').value});
    paintTerminology(data);
    $('#terminology-message').textContent = '已保存，后续翻译和新生成的讲解会采用这个译法。';
  } catch(error) {$('#terminology-message').textContent=error.message;}
  finally {button.disabled=false;}
};
document.addEventListener('mouseup', event=>{if(!event.target.closest('#selection-translate, #selection-save-card, #selection-term-lesson, #translation-panel, #terminology-modal')) captureTranslationSelection();});
document.addEventListener('keyup', event=>{if(event.key==='Shift') captureTranslationSelection();});
let translationSelectionTimer;
document.addEventListener('selectionchange', ()=>{
  clearTimeout(translationSelectionTimer);
  if(!window.getSelection()?.toString().trim()) { for (const id of ['selection-translate', 'selection-save-card', 'selection-term-lesson', 'selection-card-status']) $('#' + id).hidden = true; }
  else translationSelectionTimer=setTimeout(captureTranslationSelection,200);
});
document.addEventListener('scroll', ()=>{ for (const id of ['selection-translate', 'selection-save-card', 'selection-term-lesson', 'selection-card-status']) $('#' + id).hidden = true; }, true);
document.addEventListener('keydown', event=>{
  if(event.key==='Escape') {
    if(!$('#terminology-modal').classList.contains('hidden')) $('#terminology-modal').classList.add('hidden');
    else dismissSelectionTranslation();
  }
});
