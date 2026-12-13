# 0.6 交接记录：阅读台、阅读路线、概念链与记忆链

记录截至 2026-12-12 暂停时已经完成、尚未完成和需要留意的事项。**这一批改动都没有提交**（按所有者要求“暂时不提交”），全部停留在工作区。

## 已完成

- **去掉笔记功能**：`scripts/notes.py`、`web/notes.js`、`web/notes.css`、笔记接口与测试已删除。使用者已有的 `data/notes/` 文件没有被碰，也不再有任何入口。
- **去掉 Poppler**：图表由网页用 PDF.js 渲染所选页面或框选区域，随请求以 base64 PNG 上传；服务端只校验 PNG 签名与大小（`figure_image`）。`requirements.txt` 只剩 `pypdf`，`start.ps1`、`check_environment.py`、`build-release.py`、`updater.py` 已同步。更新包拒绝任何 `vendor/poppler/` 路径。
- **阅读路线与讲解**：`scripts/reading_route.py`（路线）、`scripts/lessons.py`（路线与讲解的生成、缓存）、`web/reading-render.js`（讲解排版，公式、问答、原文依据、概念链接）。
- **阅读台**：`web/desk.js`、`web/desk.css`；PDF 用 PDF.js 5.4.149 的 `pdf_viewer.mjs` 连续翻页。
- **记忆链**：`scripts/memory_graph.py`、`web/memory.js`、`web/memory.css`（force-graph 1.52.1）；排版增强用 heti 0.9.6。
- **安全**：`scripts/request_guard.py` 校验 Host、`Sec-Fetch-Site`、`Origin`；已保存的 Key 不发往新地址；被拒绝或失败的 POST 会先排空未读的请求体再应答，连接不会被重置。
- **测试**：后端 160 项（`python -m unittest discover -s tests -p "test_*.py"`）与 `node tests/test_reading_render.cjs`、`node tests/test_research_suggestions.cjs` 在最后一次全量运行时全部通过。模型调用全部是模拟，没有花过任何 Token。
- **文档**：README（中英）、安装、使用、排错、实现边界、SKILL、安全、贡献指南、Issue 模板和第三方许可已按新功能改写。

## 在浏览器里实际验证过什么

预览服务器跑在仓库外的一份副本上（端口 8791，已关闭并删除），数据是使用者缓存的复制件；两篇论文的阅读路线和讲解是手工写的示例数据，不是模型生成。

验证过并正常：文献库与状态筛选、欢迎弹窗、阅读台打开旧版通用章节、PDF.js 渲染、概念卡片、点“第 4 页”后原文翻页并标出片段、“图表解析”标签与已保存图表的区域框、框选模式的进入、记忆链页面能加载并显示关系图、卡片列表。

验证中发现并已修复：

- `mountDeskPdf` 里参数与局部变量同名，PDF 永远加载不出来。
- `applyRoute` 里直接写了 `library`（靠元素 id 恰好成为全局变量才没出错）。
- 侧栏导航按钮的非激活背景丢失（原规则在被删的 `notes.css` 里），显示成系统默认的灰色按钮。
- 图表框选：起点取了不存在的字段，任何拖动都提示“选区太小”；拖动提示条一直是隐藏的。
- 离开“图表解析”后区域框还留在页面上；打开已保存的图表时没有把图滚到视野里。
- 图表讲解下面出现“这一段没有可定位的原文依据”；保存时间显示成 ISO 字符串。
- 记忆链把“vortex coronagraph”显示成别名“vAPP coronagraph”（按最短名字取名）；现在保留第一个名字，只在另一篇论文写了单数时取单数。
- `index.html` 还链接着已删除的 `research-pages.css`。

## 没做完，需要接着做

1. **概念链小图还没有看过。** 阅读台左侧的概念链刚从“按行排列的标签”改成了按层排列的小图（SVG 画箭头，悬停或选中概念时只亮自己的关系，标签名称去掉了中文以免挤占宽度）。改完后只核对过节点坐标，没有看到渲染结果，也没有试过点击、悬停和窄栏换行。
2. **记忆链页面的改版没有看过。** 结点变大、名称常显、图例圆点、点阵背景都是改完即停。
3. **没有在任何屏幕上看过**：深色主题下的阅读台与记忆链、1080px 以下（路线变抽屉）、860px 以下（讲解移到原文下方）、文献信息抽屉、路线显隐按钮、设置弹窗。
4. **没有走过的流程**：框选拖动后点“解析所选图表”（修复坐标问题后没有重试）；划词翻译、存入卡片、讲透术语；“此前的解读”里的旧版论文解读与旧术语；待整理答复；更换 PDF 后的提示；路线生成中的进度与取消；卡片详情页；记忆链的单篇范围与搜索。这些流程里很可能还有与上面同类的小错。
5. **没有用真实模型跑过**：路线提示词、带节的讲解提示词、概念精讲、图表图像上传（大小、清晰度）都只经过模拟。首次真用时建议先在一篇短论文上试，核对路线的节数、概念数量与关系是否合理。
6. **导出文件里的笔记模板**：`scripts/discovery_export.py` 的 Markdown 清单仍带“阅读笔记模板”，文档里也照实写着。笔记功能去掉后这段可以删，`tests/test_discovery_export.py` 需要一起改。
7. **发布**：`version.json` 仍是 0.5.1。发 0.6.0 前要写明“依赖列表有变化，更新器会要求手动升级一次”“`vendor/poppler/` 可以删除”“笔记功能已移除，文件保留”，并在 GitHub Release 正文里给出；本机的 `vendor/poppler/runtime/`（已被忽略）仍留在磁盘上，可手动删除。
8. **自动界面测试**：目前没有浏览器层面的自动测试，上面第 1–4 条都靠人工点。可以把预览副本加示例数据的做法固定成脚本。

## 开发时用过的一次性检查

页面各脚本的顶层名字是共享的，单独对每个文件跑 `no-undef` 会误报。临时做法是把 `web/index.html` 里按顺序加载的脚本拼成一个文件再检查：

```powershell
npx --yes eslint@8.57.1 --no-eslintrc --env browser --env es2022 --parser-options ecmaVersion:2022,sourceType:script --rule "no-undef: error" --rule "no-use-before-define: error" <拼接后的文件>
```

`no-use-before-define` 对跨文件的先后顺序会误报，只看同一文件内的结果。这项检查没有进仓库或 CI。
