// Local renderer tests. No browser, API credentials or model calls required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const katex = require('../web/vendor/katex/katex.min.js');
const escapeHtml = value => String(value).replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const context = vm.createContext({window: {katex}, katex, escapeHtml});
vm.runInContext(fs.readFileSync(path.join(__dirname, '../web/reading-render.js'), 'utf8'), context);
const render = (value, options) => context.renderLessonText(value, options);
const count = (text, piece) => text.split(piece).length - 1;
for (const malformed of [String.raw`\[\nf_{\rm AO}(\theta)=S f_{\rm core}(\theta)+(1-S)f_{\rm halo}(\theta)\]`,
  String.raw`\[\nC_{\rm res}=C_{\rm fit}+C_{\rm temp}\]`, String.raw`$$\n\frac{a}{b}\n$$`]) {
  const html = render(malformed);
  assert.ok(html.includes('class="katex"'));
  assert.ok(!html.includes('lesson-math-fallback'));
}
for (const valid of [String.raw`\nu`, String.raw`\nabla f`, String.raw`\ne 0`, String.raw`\ni x`, String.raw`\newcommand{\foo}{x}\foo`]) {
  const html = render(`$${valid}$`);
  assert.ok(html.includes(katex.renderToString(valid, {displayMode: false, throwOnError: true, trust: false, strict: 'ignore', maxExpand: 1000})));
}
// A newline artifact elsewhere must not change valid nu in the same formula.
assert.ok(render(String.raw`$$\nu + \n \frac{1}{2}$$`).includes('annotation encoding="application/x-tex">\\nu +'));
assert.ok(render(String.raw`$$\nonsense{x}$$`).includes('lesson-math-fallback'));
assert.ok(!render('<img src=x onerror=alert(1)>').includes('<img'));
assert.ok(!render(String.raw`$\href{https://example.invalid}{x}$`).includes('<a '));

// Formulas point at the page that carries the label, never at a list item.
const sources = [{page: 2, text: '(3) A numbered list item\n(4) Another list item'}, {page: 3, text: 'Original formula (3)'}, {page: 4, text: 'Original formula (4)'}];
const paper = {basis: 'paper', sources};
const html = render('原文式（3）：\n$$f=x$$', {block: paper, blockIndex: 2});
assert.ok(html.includes('data-block="2" data-page="3"'));
assert.ok(!html.includes('data-page="4"') && !html.includes('data-page="2"'));
assert.ok(html.includes('讲解引用式（3）'));
assert.ok(render('$$f=x$$', {block: paper}).includes('原式编号未明确'));
assert.ok(render('式(99)：$$f=x$$', {block: paper}).includes('对照原文第 2 页'), 'an unlocated label falls back to the first cited page');
const teaching = render('$$f=x$$', {block: {basis: 'background', sources}});
assert.ok(teaching.includes('补充教学公式') && !teaching.includes('source-locate'));

// Concept names become links once per text; formulas and other words stay untouched.
const concepts = [
  {id: 'c1', term: 'dark hole', aliases: ['dark holes', 'DH'], zh: '暗区'},
  {id: 'c2', term: 'coronagraph', aliases: [], zh: '星冕仪'},
  {id: 'c3', term: 'res', aliases: [], zh: '短名不链接'},
  {id: 'c4', term: 'wavefront sensor', aliases: ['WFS'], zh: '波前传感器'},
  {id: 'x"><img src=x', term: 'payload', aliases: []},
];
const prose = render('The dark hole is dug by the coronagraph. Dark holes stay dark; a dark hole contrast is kept. $C_{dark hole}$ and DH use the wavefront sensor.', {block: {basis: 'background'}, concepts});
assert.equal(count(prose, 'data-concept="c1"'), 1, 'first mention only, longest name first');
assert.ok(prose.includes('>dark hole</button> is dug by the <button type="button" class="concept-ref" data-concept="c2">coronagraph</button>'));
assert.ok(!prose.includes('data-concept="c3"'), 'names shorter than three characters are left alone');
assert.ok(prose.includes('<button type="button" class="concept-ref" data-concept="c4">wavefront sensor</button>'));
assert.ok(!prose.includes('data-concept="x'), 'unsafe concept ids are ignored');
assert.equal(count(prose, 'data-concept'), 3);
const annotation = prose.slice(prose.indexOf('application/x-tex'), prose.indexOf('/annotation'));
assert.ok(!annotation.includes('concept-ref'), 'formulas are never rewritten');
const chinese = render('其中dark hole的深度由coronagraphs决定。', {block: {basis: 'background'}, concepts});
assert.ok(chinese.includes('其中<button type="button" class="concept-ref" data-concept="c1">dark hole</button>的深度由coronagraphs决定'), 'Chinese punctuation and endings are not part of a name');
assert.ok(!render('<b>dark hole</b>', {block: {basis: 'background'}, concepts}).includes('<b>'));
// A concept name is a search key, never markup or a link target of its own.
const hostile = [
  {id: 'c1', term: '<img src=x onerror=alert(1)>', aliases: ['<img src=x']},
  {id: 'c2', term: '" onclick="alert(1)', aliases: []},
  {id: 'c3', term: 'Zernike\'s', aliases: ['(a+)+$']},
];
const attacked = render('<img src=x onerror=alert(1)> then " onclick="alert(1) with Zernike\'s (a+)+$ terms.', {concepts: hostile});
assert.ok(!attacked.includes('<img') && !/<[^>]*onclick/.test(attacked));
assert.ok(attacked.includes('&lt;img src=x onerror=alert(1)&gt;</button>') && attacked.includes('&quot; onclick=&quot;alert(1)</button>'), 'a name is shown as text only');
assert.ok(!render('<a href="javascript:alert(1)">x</a>', {concepts: hostile}).includes('<a '));
assert.ok(!render('1\"><script>alert(1)</script>. x\n2. y').includes('<script'));

// Paragraphs, lists and self-check questions keep their structure.
const dense = '原文式(4)：$C_{res}(\\theta)\\propto |E|^2$，其中符号需要逐项理解。式(5)：$SNR=N_p/\\sqrt{N_s}$，这是另一个关系。可以支持的：曲线存在差异。不能支持的：差异一定来自某个原因。';
const readable = render(dense);
assert.equal(count(readable, 'class="katex-display"'), 2);
assert.ok(count(readable, 'class="reading-paragraph"') >= 4);
const qa = render('问1：坐标是什么？答：角距与对比度。问2：能判断因果吗？答：不能，仅能观察趋势。');
assert.equal(count(qa, 'class="reading-qa"'), 2);
assert.equal(count(qa, 'class="reading-answer"'), 2);
assert.ok(render('2. 横坐标：角距\n3. 纵坐标：对比度').includes('<ol class="reading-list" start="2">'));
assert.ok(render('- 横坐标：角距\n- 纵坐标：对比度').includes('<ul class="reading-list">'));
assert.equal(count(render('一段话。'.repeat(70)), 'reading-paragraph'), 2, 'a very long paragraph is divided at sentence ends');

// Whole lessons: escaped headings, basis labels, sources and honest gaps.
const chapter = {intro: '<b>本节目标</b>', notices: ['“暗区”的原文定位不完整'], blocks: [
  {title: '怎样挖出<hole>', body: '先测 wavefront sensor 再校正。', basis: 'paper', sources: [{page: 3, text: 'The field is measured.'}, {page: 3, text: 'Again.'}]},
  {title: '教学例子', body: '假设有 100 个光子。', basis: 'background', sources: []},
  {title: '没有依据的说法', body: '结论。', basis: 'inference', sources: [], unverified: true},
  {title: '旧记录', body: 'x', basis: 'surprise', sources: []},
]};
const blocks = context.lessonBlocksHtml(chapter, {concepts});
assert.ok(blocks.includes('怎样挖出&lt;hole&gt;') && !blocks.includes('<hole>'));
assert.ok(blocks.includes('&lt;b&gt;本节目标&lt;/b&gt;') && !blocks.includes('<b>'), 'the intro is plain text: markup is escaped, never rendered');
assert.ok(blocks.includes('class="lesson-basis paper"') && blocks.includes('class="lesson-basis background"') && blocks.includes('class="lesson-basis surprise"'));
assert.ok(blocks.includes('待核对') && blocks.includes('推断 · 定位待核对'));
assert.equal(count(blocks, 'class="lesson-block"'), 4);
assert.equal(count(blocks, 'data-source='), 2);
assert.equal(count(blocks, 'lesson-nosource'), 2, 'a background block needs no source; an unverified one says so');
assert.equal(count(blocks, '第 3 页'), 1, 'repeated pages are listed once');
assert.equal(count(blocks, 'data-concept="c4"'), 1);
const offline = context.lessonBlocksHtml(chapter, {locate: false});
// A figure reading rests on the selected picture: it is never blamed for lacking a text citation.
const figure = context.lessonBlocksHtml({blocks: [{title: '坐标', body: '横轴。', basis: 'image', sources: []}, {title: '推断', body: 'y', basis: 'inference', sources: []}]}, {figure: true});
assert.ok(!figure.includes('lesson-nosource') && count(figure, 'class="lesson-basis image"') === 1);
assert.ok(!offline.includes('source-locate') && offline.includes('<span>第 3 页</span>'), 'without a PDF the page is named but cannot be opened');
const coverage = context.lessonCoverageHtml({pageCount: 18, includedPages: [2, 3, 4, 9], partial: true, emptyPages: [11, 12]});
assert.ok(coverage.includes('4 / 18 页 · 仅选取部分正文') && coverage.includes('第 2–4、9 页') && coverage.includes('第 11–12 页'));
assert.equal(context.lessonCoverageHtml(null), '');
assert.equal(context.typesetLesson({querySelectorAll: () => []}), false, 'without Heti the text is shown unspaced, never broken');
console.log('Lesson typesetting, formulas with their page, concept links and safe fallbacks passed; model calls: 0.');
