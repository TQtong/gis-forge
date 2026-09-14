# 星表构建来源

`bsc5-catalog.gz` 是 CDS/VizieR 官方 TSV 响应的 gzip 存档，包含查询、作者、坐标系、字段和使用说明元数据；并非原站固定列宽的 catalog.gz 文件。`bsc5-ReadMe.txt` 来自 [V/50 ReadMe](https://cdsarc.cds.unistra.fr/ftp/V/50/ReadMe)。数据为 Hoffleit 与 Warren 的 Bright Star Catalogue 第五修订版预发布数据，经 CDS 提供。

实际查询：[HR、J2000 赤经/赤纬、V 星等、B−V](https://vizier.cds.unistra.fr/viz-bin/asu-tsv?-source=V/50/catalog&-out=HR,RAJ2000,DEJ2000,Vmag,B-V&-out.max=unlimited)。9110 个原始条目中 14 个无可用位置，生成 9096 个渲染条目；310 个缺失 B−V 的记录采用参考值 0.6。

在仓库根目录执行 `node scripts/build-star-catalog.cjs`，离线重建 `public/3d-effects/stars.bin` 并打印 SHA256。预期哈希和来源归属见 [资产清单](../../public/3d-effects/manifest.json) 与 [署名说明](../../public/3d-effects/ATTRIBUTION.md)。程序对所有星表位置逐项验收；南天符号作用于整个度分秒总和，正确处理负零度。

原始响应仅用于离线重建和验证，不是运行时下载或运行时依赖。修改数据或格式时必须同时更新清单、运行时校验值及专项证据。
