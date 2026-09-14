# 天体模型与系数来源

[返回总目录](../README.md) · [天体设计](../03-atmosphere-and-celestial.md) · [接入及验收记录](../../bug-fixes/2026-09-15-unified-celestial-state.md)

本次实现使用自己的 TypeScript 求值、Float64 输出和实例持有的缓冲；没有添加 npm 包或运行时天文库。完整数值系数见 [celestial-coefficients.ts](../../../src/packages/core/src/geo/celestial-coefficients.ts)，固定来源和 SHA-256 见 [来源清单](./celestial-sources.json)。

## 模型与数据

| 数据 | 使用范围 | 原始来源 |
| --- | --- | --- |
| EPV00 heliocentric position | 太阳几何地心位置；e0/e1/e2 的 x/y/z 共九张表、1323 个周期项全部参与求和 | [ERFA epv00.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/epv00.c) |
| Meeus/Moon98 | 月球黄经/距离 60 项、黄纬 60 项，以及附加修正项 | [ERFA moon98.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/moon98.c) |
| Fukushima–Williams / IAU 2006 | 平黄道日期系、GCRS/J2000、平赤道日期系之间的偏置与岁差 | [pfw06.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/pfw06.c)、[obl06.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/obl06.c) |
| ERA00 / GMST06 | UT1 自转和 TT 岁差分别输入，输出平恒星时 | [era00.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/era00.c)、[gmst06.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/gmst06.c) |
| 1960—1971 UTC 漂移 | 日期分段、参考 MJD、漂移率 | [ERFA dat.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/dat.c) |
| 1972 年起 UTC 闰秒 | TAI−UTC 加 32.184 秒得到 TT−UTC | [IERS Leap_Second.dat](https://hpiers.obspm.fr/iers/bul/bulc/Leap_Second.dat)，本次快照标注 Bulletin C72、2026 年 7 月，表到期日 2027-06-28 |
| UTC 建立前的 ΔT | 1960 年前把输入日历解释为 UT1，使用历史分段多项式估计 TT | [NASA Espenak/Meeus ΔT](https://eclipse.gsfc.nasa.gov/SEcat5/deltatpoly.html) |
| 月面定向和半径 | BODY301 极轴、主经线、自转及全部 13 个周期项；月球半径 1737.4 km | [NASA NAIF PCK00011](https://naif.jpl.nasa.gov/pub/naif/generic_kernels/pck/pck00011.tpc) |

ERFA 的 BSD 许可及完整声明保存在 [ERFA.txt](../../../public/3d-effects/licenses/ERFA.txt)，生产构建会复制到 `/3d-effects/licenses/ERFA.txt`。EPV00 使用完整的地日位置模型；太阳系质心位置和天体速度不属于当前输出，不计算相应表。Moon98 采用几何位置，未加入光行时，不能宣称为 IAU 官方月球星历。

## 坐标、时间与误差解释

- 位置单位为米，CPU 保持 Float64；矩阵按列存储。`sunPositionECI`、`moonPositionECI` 使用 GCRS/J2000 轴；太阳、月球和星表共用 `eciToECEF`。太阳位置来自地日向量反向，不再固定为一 AU。
- 当前地固旋转包含 IAU 2006 偏置/岁差和 GMST06。没有 EOP 在线输入，使用 UTC 估计 UT1，未加入章动、极移；它是照明用的地固定向近似。星历位置的惯性系误差不能直接当作最终地固方向误差。
- TT 在太阳和月面姿态模型中作为 TDB 近似；不计算大气折射、光行时、观测者光行差。可见天体的后续渲染必须沿用这些几何语义，不能叠加来源不明的修正。
- 1960 年前返回 `historical-ut1`，1960—1971 为 `utc-drift`，有效表内为 `utc-leap-table`，表到期后的日期为 `predicted-utc`，沿用最后已知偏移；未来闰秒不是已知事实。JavaScript Date 无法表示闰秒本身的 `23:59:60`。
- 应用名义范围 1900—2100 返回 `nominal-range`。这不保证每个日期达到固定精度：EPV00 原参考覆盖 1900—2100，Moon98 原参考比较覆盖 1950—2100，本项目另有 1900 年独立样本。范围外仍接受合法 Date，并返回 `extrapolated`，不伪装成高精度结果。
- 月球方向由 `moonPositionECEF−observerECEF` 得到；月相由月球到太阳和月球到观察者的夹角计算。月面矩阵列依次为主经线、东方向、北极，保留光学天平动所需的稳定物理定向。观察者恰好位于天体中心时报告结构化错误；天体内部角半径上限为 π/2。

## 独立验证输入

[NASA Horizons 样本](../../../tests/fixtures/celestial-horizons.json) 保存查询参数、原始响应头、API 版本、原始响应 SHA-256 及 13 对太阳/月球 ICRF 几何位置。查询使用 Earth centre、`VEC_CORR=NONE`、`REF_PLANE=FRAME` 和 UT，覆盖四季、月相样本、跨午夜、1900/1970/J2000/2100。测试不联网，也不从被测实现生成期望位置。

ERFA 单元测试的 EPV00、Moon98、GMST06、Pmat06 固定参考值来自同一固定提交的 [t_erfa_c.c](https://raw.githubusercontent.com/liberfa/erfa/1a8044cde5b7763295d472a6443387239127c6c8/src/t_erfa_c.c)。月面定向另外用 [Astronomy Engine 2.1.19](https://raw.githubusercontent.com/cosinekitty/astronomy/v2.1.19/source/js/astronomy.js) 独立求得五个 TT 日期的极轴和主经线自转值，保存于 [定向样本](../../../tests/fixtures/celestial-lunar-orientation.json)。该库仅在工作区临时目录生成验证数据，未进入项目依赖或生产代码。

复核入口为 `npm test -- tests/core/celestial.test.ts`。真实生产太阳 Uniform 的消费、昼夜 HDR 读回、暂停时相机变化产生的月球视差，使用 `tests/browser/verify-globe-clock.cjs` 验证。
