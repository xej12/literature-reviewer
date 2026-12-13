# 第三方文件清单

随仓库分发的第三方文件及其来源。校验值按 Git 仓库中的文件内容（LF 行尾）计算，在仓库根目录运行：

```powershell
python -c "import hashlib,pathlib;print(hashlib.sha256(pathlib.Path('web/vendor/force-graph/force-graph.min.js').read_bytes().replace(b'\r\n',b'\n')).hexdigest())"
```

| 文件 | 组件与版本 | 来源 | SHA256 |
| --- | --- | --- | --- |
| `web/vendor/force-graph/force-graph.min.js` | force-graph 1.52.1 | https://www.npmjs.com/package/force-graph/v/1.52.1 · 包内 dist/force-graph.min.js | `dd7ed6871d5d715c1bf3d06281a652c9c77e613f445f31a48778e6ec07f46173` |
| `web/vendor/force-graph/LICENSE` | force-graph 1.52.1 | 包内 LICENSE | `5b6dc9ce44c7b73620b191c567339212bd00537af46fdedaf98304c34214cc9c` |
| `web/vendor/heti/heti.min.css` | heti 0.9.6 | https://www.npmjs.com/package/heti/v/0.9.6 · 包内 umd/heti.min.css | `d1e7f59591eaa49f4e0796ea356d032a7331c2959aff35aea68a6b4bb100196a` |
| `web/vendor/heti/heti-addon.min.js` | heti 0.9.6 | 包内 umd/heti-addon.min.js | `6c6f2160cd810f2e97332d731317ec0c364ddd452c8ac61d63f3a7f36e5b1e87` |
| `web/vendor/heti/LICENSE` | heti 0.9.6 | 包内 LICENSE | `8ae8127d888c50adc9ca2c574a11a39e97dd98a79345142c069a9b9f5fa2d759` |
| `web/vendor/pdfjs/web/pdf_viewer.mjs` | pdfjs-dist 5.4.149 | https://www.npmjs.com/package/pdfjs-dist/v/5.4.149 · 包内 web/pdf_viewer.mjs | `32ac0013874fda5588380481e82114f9970adeeb7bb0cf741fc403e2a1db9d52` |
| `web/vendor/pdfjs/web/images/loading-icon.gif` | pdfjs-dist 5.4.149 | 包内 web/images/loading-icon.gif | `7fb2bf326ffa2bec4f14f0d13b159f7e811d5215c746b93f6eb471485140491b` |

其余第三方文件（PDF.js、KaTeX、Lucide 图标与 Radix 色值）的来源见 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)。
