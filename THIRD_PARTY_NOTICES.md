# 第三方组件、参考项目与数据

[返回首页](README.md)

项目自有代码和文档采用 MIT。以下组件和数据保留各自条款；仓库根目录的 MIT 不替代它们的许可证。

## 实际随仓库分发的组件

| 组件 | 版本与上游 | 用途 | 随附许可位置 |
| --- | --- | --- | --- |
| KaTeX | [0.16.22](https://github.com/KaTeX/KaTeX/releases/tag/v0.16.22) | 本地数学公式排版及字体 | [web/vendor/katex/LICENSE](web/vendor/katex/LICENSE)（MIT） |
| PDF.js | [pdfjs-dist 5.4.149](https://www.npmjs.com/package/pdfjs-dist/v/5.4.149) / [源码](https://github.com/mozilla/pdf.js) | 原始版式 PDF 阅读、可选择文字层 | [web/vendor/pdfjs/LICENSE](web/vendor/pdfjs/LICENSE)（Apache-2.0） |
| PDF.js 附带资源 | 随上述分发版本 | 字体、字符映射、色彩及图像解码 | 见下方资源许可 |
| Lucide（精选 SVG） | [固定源码提交 1ef60af](https://github.com/lucide-icons/lucide/tree/1ef60af944de207e0d5176905a0759ba12e6ee8d) | 工作台导航及文献列表图标，作为 SVG sprite 内嵌于页面 | [web/vendor/lucide/LICENSE](web/vendor/lucide/LICENSE)（ISC，部分图标沿用 Feather MIT） |
| Radix Colors（精选色值） | [固定源码提交 dbdb854](https://github.com/radix-ui/colors/blob/dbdb85470547c7d34b9001f48fddb08ded335979/src/dark.ts) | 文献库深色主题采用 Slate 中性色阶，其他语义色按本项目适配；未引入完整 npm 包 | [web/vendor/radix-colors/LICENSE](web/vendor/radix-colors/LICENSE)（MIT） |
| force-graph | [1.52.1](https://www.npmjs.com/package/force-graph/v/1.52.1) / [源码](https://github.com/vasturiano/force-graph) | 记忆链关系图（画布上的力导向图） | [web/vendor/force-graph/LICENSE](web/vendor/force-graph/LICENSE)（MIT） |
| Heti | [0.9.6](https://www.npmjs.com/package/heti/v/0.9.6) / [源码](https://github.com/sivan/heti) | 中文讲解的排版增强（中西文间距、标点挤压） | [web/vendor/heti/LICENSE](web/vendor/heti/LICENSE)（MIT） |
| PDF.js 阅读器组件 | 随上述 pdfjs-dist 5.4.149 | 阅读台中的连续翻页阅读器（`web/vendor/pdfjs/web/pdf_viewer.mjs` 及其样式） | 同 PDF.js（Apache-2.0） |

第三方组件的版本、来源文件与 SHA256 清单见 [web/vendor/README.md](web/vendor/README.md)。

PDF.js 资源原许可保留于：

- [字符映射](web/vendor/pdfjs/cmaps/LICENSE)
- [ICC 色彩资源](web/vendor/pdfjs/iccs/LICENSE)
- [Foxit 字体](web/vendor/pdfjs/standard_fonts/LICENSE_FOXIT)
- [Liberation 字体](web/vendor/pdfjs/standard_fonts/LICENSE_LIBERATION)
- [OpenJPEG](web/vendor/pdfjs/wasm/LICENSE_OPENJPEG) 与 [PDF.js OpenJPEG 适配](web/vendor/pdfjs/wasm/LICENSE_PDFJS_OPENJPEG)
- [QCMS](web/vendor/pdfjs/wasm/LICENSE_QCMS) 与 [PDF.js QCMS 适配](web/vendor/pdfjs/wasm/LICENSE_PDFJS_QCMS)

更新第三方组件时请同时保留/更新其版权和许可文件。不要仅复制压缩后的 JS 或字体而丢弃这些文件。

## 运行时另行安装的依赖

Python 依赖由 [requirements.txt](requirements.txt) 声明：

- [pypdf](https://github.com/py-pdf/pypdf)：PDF 文字提取，BSD-3-Clause。

0.6 起不再需要、捆绑或下载 pdf2image、Pillow 和 Poppler：图表由浏览器端 PDF.js 渲染后上传。

## 本机单独导入的数据

中科院/JCR 表来自 [ShowJCR](https://github.com/hitfyd/ShowJCR) 的固定提交，文件名、数据年度、上游提交与 SHA256 见 [数据清单](references/journal-data.json)。本仓库不分发这些表，也不授予其使用或再分发权；使用者应了解数据来源和适用条件。匹配适配器自行编写，未复制上游 GPL 插件代码。

PDF、Zotero 元数据、个人术语表和模型生成记录由使用者提供或生成，不作为项目自带开放数据分发。能在本机阅读一篇论文，不自动代表有权把全文公开上传。

## 设计与工作流参考

- [Tabler](https://github.com/tabler/tabler)（MIT）、[shadcn/ui](https://github.com/shadcn-ui/ui)（MIT）：参考工作台布局、组件层级、间距与导航状态；当前工作台样式独立编写，未引入完整 Bootstrap/React 框架。
- [GoogleChromeLabs/dark-mode-toggle](https://github.com/GoogleChromeLabs/dark-mode-toggle)（Apache-2.0）：参考主题选择、系统偏好、持久化及首屏闪白处理思路；切换逻辑由本项目独立实现，未复制其代码或分发该组件。Dark Reader 与 Darkmode.js 仅用于方案比较，未集成。

- [Local Citation Network](https://github.com/LocalCitationNetwork/LocalCitationNetwork.github.io)、[semanticscholar](https://github.com/danielnsilva/semanticscholar)、[PyAlex](https://github.com/J535D165/pyalex)、[Zotero Research Assistant](https://github.com/qiobn/zotero-research-assistant)、[Inciteful Zotero Plugin](https://github.com/inciteful-xyz/inciteful-zotero-plugin)：文献发现与引用关系的调研参考。当前独立实现公开 API 适配器，没有复制这些项目的源码或安装其完整系统，见 [调研与实现范围](references/discovery-research.md)。

- [Better Notes for Zotero](https://github.com/windingwind/zotero-better-notes)：参考关联文献、模板与导出流程；未复制 AGPL 插件代码。

- [DeepPaperNote](https://github.com/917Dhj/DeepPaperNote)：参考证据组织、机制解释和材料覆盖的思路，在本应用中独立实现。
- [Translate for Zotero](https://github.com/windingwind/zotero-pdf-translate)、[NextAI Translator](https://github.com/nextai-translator/nextai-translator)：参考手动触发、术语优先和原译文对照的交互，没有复制其源码。
- [PDFMathTranslate](https://github.com/PDFMathTranslate/PDFMathTranslate)：全文双语翻译的调研对象，当前未集成。
- [cas-journal-mcp](https://github.com/Cuberskyleaf/cas-journal-mcp)、[zotero-style](https://github.com/MuiseDestiny/zotero-style)、[zotero-publication-rankings](https://github.com/ben-AI-cybersec/zotero-publication-rankings)：期刊指标相关调研参考，未以 SJR 替代 JCR。

更详细的翻译方案选择见 [调研记录](references/translation-research.md)。上述链接是来源说明，不代表与上游存在合作、官方授权或兼容保证。
