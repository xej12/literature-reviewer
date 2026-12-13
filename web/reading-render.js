/* Typesets saved lessons: paragraphs, lists, self-check questions, formulas with
   their place in the paper, source excerpts and links to the concepts of the
   paper's reading route. Pure string building: no network and no model calls. */
const LESSON_BASIS = {
  paper: {label: '原文', hint: '论文明确给出的内容，附可定位的原文依据'},
  image: {label: '图中', hint: '图片里直接可见的内容'},
  background: {label: '背景', hint: '为读懂本文补充的教材背景或教学示例，不是论文内容'},
  inference: {label: '推断', hint: '讲解者根据材料作出的解释或建议，需要自己判断'},
};

function repairLessonMathWhitespace(latex) {
  // A JSON string can contain a literal backslash-n instead of a newline.
  // Never replace all \n: that would change valid commands such as \nu.
  let repaired = latex.replace(/(?<!\\)\\n(?=\s|\\|$)/g, '\n');
  repaired = repaired.replace(/(^|\n)([ \t]*)\\(n[A-Za-z])(?=[_^=({\s]|$)/g, (raw, line, space, command) => {
    try {
      katex.renderToString(`\\${command}`, {throwOnError: true, trust: false});
      return raw; // Preserve valid commands, including \nu, \ne and \ni.
    } catch {
      return line + space + '\n' + command.slice(1);
    }
  });
  return repaired;
}

function lessonKatex(latex, display) {
  const options = {displayMode: display, throwOnError: true, trust: false, strict: 'ignore', maxExpand: 1000};
  try {
    return katex.renderToString(latex, options);
  } catch {
    try { return katex.renderToString(repairLessonMathWhitespace(latex), options); }
    catch { return null; }
  }
}

function lessonEquationLabel(prefix) {
  const references = [...prefix.matchAll(/(?:公式|式|equation|eq\.?)\s*[（(]\s*([A-Za-z0-9.-]{1,20})\s*[）)]/gi)];
  const last = references.at(-1);
  // A label counts only when it directly introduces the formula.
  return last && prefix.length - last.index - last[0].length < 180 ? last[1] : '';
}

function equationSourcePage(block, number) {
  const candidates = (block?.sources || []).filter(s => Number.isInteger(s.page) && s.page > 0);
  if (!candidates.length) return null;
  if (number) {
    const escaped = String(number).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // A list item beginning "(4) explanation" is not an equation label.
    const label = new RegExp(`[（(]\\s*${escaped}\\s*[）)][^\\S\\r\\n]*(?:\\r?\\n|$)`);
    const matching = candidates.find(s => label.test(String(s.text || '')));
    if (matching) return matching.page;
  }
  return candidates[0].page;
}

function lessonParagraphs(text, inline) {
  let html = '';
  for (const part of text.trim().split(/\n\s*\n/)) {
    const paragraph = part.trim().replace(/^[，；]\s*/, '');
    if (!paragraph) continue;
    if (/^\uE000\d+\uE001$/.test(paragraph)) { html += inline(paragraph); continue; }
    const lines = paragraph.split('\n').filter(line => line.trim());
    const bullets = lines.map(line => line.match(/^\s*(?:([-*•])|(?:(\d+)[.、）)]))\s+(.+)$/));
    if (bullets.length && bullets.every(Boolean)) {
      const ordered = bullets.every(b => b[2]);
      const tag = ordered ? 'ol' : 'ul';
      html += `<${tag} class="reading-list"${ordered ? ` start="${Number(bullets[0][2])}"` : ''}>${bullets.map(b => `<li>${inline(b[3])}</li>`).join('')}</${tag}>`;
      continue;
    }
    // Answers saved before layout rules existed often have no paragraph breaks.
    // Split them at existing sentence boundaries, preserving every word and mark.
    const sentences = paragraph.length > 260 ? paragraph.split(/(?<=[。！？])(?=[^”’」』）)\]])/) : [paragraph];
    let group = '';
    const flush = () => { if (group.trim()) html += `<p class="reading-paragraph">${inline(group.trim()).replace(/\n/g, '<br>')}</p>`; group = ''; };
    for (const sentence of sentences) {
      if (group && group.length + sentence.length > 200) flush();
      group += sentence;
    }
    flush();
  }
  return html;
}

function lessonStructure(text, inline) {
  text = text.replace(/(^|[。！？；\s])(?=问\s*\d*\s*[:：])/g, '$1\n\n')
    .replace(/(^|[。；\s])(?=(?:可以支持的?|不能支持的?|可支持的?|不支持的?|成立条件|注意事项)\s*[:：])/g, '$1\n\n')
    .replace(/(^|[。；\s])(?=(?:原文)?(?:公式|式)\s*[（(]\s*[\w.-]+\s*[）)]\s*[:：])/g, '$1\n\n');
  const questions = [...text.matchAll(/(?:^|\n)[ \t]*问\s*(\d*)\s*[:：]/g)];
  if (!questions.length) return lessonParagraphs(text, inline);
  let html = lessonParagraphs(text.slice(0, questions[0].index), inline);
  questions.forEach((match, i) => {
    const content = text.slice(match.index + match[0].length, questions[i + 1]?.index ?? text.length).trim();
    const answer = /(^|[\s？?。])(?:参考答案|答)\s*[:：]/.exec(content);
    const question = answer ? content.slice(0, answer.index + answer[1].length) : content;
    const response = answer ? content.slice(answer.index + answer[0].length) : '';
    html += `<section class="reading-qa"><div class="reading-question"><span class="reading-qa-label">问题${escapeHtml(match[1] || String(i + 1))}</span>${lessonParagraphs(question, inline)}</div>${answer ? `<div class="reading-answer"><span class="reading-qa-label">参考答案</span>${lessonParagraphs(response, inline)}</div>` : ''}</section>`;
  });
  return html;
}

function lessonConceptForms(concepts) {
  const forms = [];
  for (const concept of concepts || []) {
    if (!/^[A-Za-z0-9-]{1,24}$/.test(String(concept?.id || ''))) continue;
    for (const form of [concept.term, ...(concept.aliases || [])]) {
      const text = String(form || '').trim();
      if (text.length >= 3 && !forms.some(f => f.text.toLowerCase() === text.toLowerCase())) forms.push({id: concept.id, text});
    }
  }
  // The longest name wins where one concept's name contains another's.
  return forms.sort((a, b) => b.text.length - a.text.length);
}

function linkLessonConcepts(html, concepts) {
  const forms = lessonConceptForms(concepts);
  if (!forms.length) return html;
  const linked = new Set();
  // Only text between tags is touched: attributes, formulas and existing markup are left alone.
  return html.split(new RegExp('(<[^>]+>|\\uE000\\d+\\uE001)')).map(segment => {
    if (!segment || segment.startsWith('<') || segment.startsWith('\uE000')) return segment;
    let output = '', rest = segment;
    while (rest) {
      let best = null;
      for (const form of forms) {
        if (linked.has(form.id)) continue;
        const match = new RegExp(`(^|[^A-Za-z0-9_-])(${form.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'}[c]))})(?![A-Za-z0-9_-])`, 'i').exec(rest);
        if (match && (!best || match.index + match[1].length < best.index)) best = {id: form.id, index: match.index + match[1].length, length: match[2].length};
      }
      if (!best) { output += rest; break; }
      output += rest.slice(0, best.index) + `<button type="button" class="concept-ref" data-concept="${best.id}">${rest.slice(best.index, best.index + best.length)}</button>`;
      rest = rest.slice(best.index + best.length);
      linked.add(best.id);
    }
    return output;
  }).join('');
}

function renderLessonText(value, {block = null, blockIndex = 0, concepts = null} = {}) {
  value = String(value || '').replace(/[\uE000\uE001]/g, '');
  const pattern = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|\$[^$\n]+\$)/g;
  const math = [];
  let text = '', offset = 0;
  for (const match of value.matchAll(pattern)) {
    const prefix = value.slice(offset, match.index);
    text += prefix;
    const raw = match[0], delimitedDisplay = raw.startsWith('$$') || raw.startsWith('\\[');
    const latex = raw.slice(raw.startsWith('$') && !delimitedDisplay ? 1 : 2, raw.startsWith('$') && !delimitedDisplay ? -1 : -2);
    const number = lessonEquationLabel(prefix);
    const relation = /=|\\(?:propto|approx|equiv|sim|leq|geq)\b/.test(latex);
    const display = delimitedDisplay || (relation && (number || latex.length > 90));
    let rendered = lessonKatex(latex, display) ?? `<code class="lesson-math-fallback" title="公式排版未成功，请结合原 PDF 核对">${escapeHtml(raw)}</code>`;
    if (display) {
      const page = block?.basis === 'background' ? null : equationSourcePage(block, number);
      const note = block?.basis === 'background' ? '补充教学公式，不是论文原式'
        : number ? `讲解引用式（${escapeHtml(number)}）` : '原式编号未明确';
      const locate = page ? `<button type="button" class="source-locate" data-block="${Number(blockIndex) || 0}" data-page="${page}">对照原文第 ${page} 页</button>` : '';
      rendered = `<div class="lesson-equation">${rendered}<div class="lesson-equation-foot"><span>${note}</span>${locate}</div></div>`;
    }
    const token = `\uE000${math.length}\uE001`;
    math.push(rendered);
    text += display ? `\n\n${token}\n\n` : token;
    offset = match.index + raw.length;
  }
  text += value.slice(offset);
  const inline = fragment => escapeHtml(fragment).replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^((?:可以支持的?|不能支持的?|可支持的?|不支持的?|成立条件|注意事项|物理意义|单位)\s*[:：])/, '<strong>$1</strong>');
  // Concepts are linked while formulas are still placeholders, so nothing inside a formula is touched.
  const html = lessonStructure(text, inline);
  return (concepts ? linkLessonConcepts(html, concepts) : html).replace(/\uE000(\d+)\uE001/g, (_, index) => math[Number(index)] || '');
}

function lessonPageRanges(pages = []) {
  const ranges = [];
  for (const page of pages) {
    const last = ranges[ranges.length - 1];
    if (last && page === last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  return ranges.map(([a, b]) => a === b ? a : `${a}–${b}`).join('、');
}

function lessonSourcesHtml(block, blockIndex, locate = true, figure = false) {
  const sources = (block?.sources || []).filter(s => Number.isInteger(s.page) && s.page > 0);
  // A figure reading rests on the selected picture; teaching material needs no citation.
  if (!sources.length) {
    return figure || block?.basis === 'background' ? '' : '<p class="lesson-nosource">这一段没有可定位的原文依据，请结合 PDF 自行核对。</p>';
  }
  const pages = [...new Set(sources.map(s => s.page))].sort((a, b) => a - b);
  return `<details class="lesson-sources"><summary><span>${block.unverified ? '原文依据 · 定位待核对' : '原文依据'}</span><span class="lesson-source-pages">${pages.map(page => locate
    ? `<button type="button" class="source-locate" data-block="${blockIndex}" data-page="${page}">第 ${page} 页</button>`
    : `<span>第 ${page} 页</span>`).join('')}</span></summary>
    ${sources.map((s, index) => `<figure class="lesson-source">${locate ? `<button type="button" class="source-locate" data-block="${blockIndex}" data-source="${index}">在原文中标出这段</button>` : ''}<blockquote lang="en">${escapeHtml(s.text)}</blockquote></figure>`).join('')}
    <p class="lesson-source-note">依据由模型从正文片段中选定并经本地核对片段编号；是否支持上面的解释，请结合原文判断。</p></details>`;
}

function lessonBlocksHtml(chapter, {concepts = null, locate = true, figure = false} = {}) {
  const blocks = chapter?.blocks || [];
  return `${chapter?.intro ? `<p class="lesson-intro">${escapeHtml(chapter.intro)}</p>` : ''}
    ${(chapter?.notices || []).map(n => `<p class="lesson-notice">${escapeHtml(n)}</p>`).join('')}
    ${blocks.map((b, i) => {
      const basis = LESSON_BASIS[b.basis] || {label: '待核对', hint: '模型没有说明这一段的依据'};
      return `<section class="lesson-block" data-basis="${escapeHtml(b.basis || '')}">
      <header class="lesson-block-head"><span class="lesson-index" aria-hidden="true">${i + 1}</span><h4>${escapeHtml(b.title)}</h4><span class="lesson-basis ${escapeHtml(b.basis || '')}" title="${escapeHtml(basis.hint)}">${escapeHtml(basis.label)}${b.unverified ? ' · 定位待核对' : ''}</span></header>
      ${b.anchor ? `<p class="lesson-anchor">图中位置：${escapeHtml(b.anchor)}</p>` : ''}
      <div class="lesson-prose heti">${renderLessonText(b.body, {block: b, blockIndex: i, concepts})}</div>
      ${lessonSourcesHtml(b, i, locate, figure)}</section>`;
    }).join('')}`;
}

function lessonCoverageHtml(source) {
  if (!source) return '';
  const ranges = lessonPageRanges(source.includedPages || []);
  return `<details class="lesson-coverage"><summary>讲解材料：${source.includedPages?.length || 0} / ${source.pageCount} 页${source.partial ? ' · 仅选取部分正文' : ''}</summary>
    <p>${source.partial ? `本次只使用了第 ${ranges} 页的正文片段，不保证覆盖全文。` : '本次材料包含所有已提取的正文；公式符号和页面排版仍需结合 PDF 核对。'}</p>
    ${source.emptyPages?.length ? `<p class="lesson-notice">第 ${lessonPageRanges(source.emptyPages)} 页没有提取出文字，可能包含图像或扫描内容。</p>` : ''}</details>`;
}

// Mixed Chinese and Latin text gets its typographic spacing from Heti. Formulas
// are skipped: their spacing is part of the typeset mathematics.
function typesetLesson(root) {
  if (!root || typeof Heti === 'undefined') return false;
  root.querySelectorAll('.katex').forEach(el => el.classList.add('heti-skip'));
  try { new Heti('.heti').spacingElement(root); return true; } catch { return false; }
}
