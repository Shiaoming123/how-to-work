# 动效审计：为什么难、怎么测、有什么坑

## 为什么动效是审计的天然盲区

静态元素的问题，几何测量就能抓到：溢出、重叠、太窄。
**动效的问题只有「时间」这一维，静止截图里完全不存在。**

更糟的是：**主流视觉回归工具会主动关掉动画**。

| 工具 | 做法 |
|---|---|
| Playwright `toHaveScreenshot` | 默认禁用 CSS 动画 |
| [Loki](https://docsearch.algolia.com/mcp/docs/repo/oblador/loki) | 自动关 transitions / animations / rAF |
| [Argos](https://argos-ci.com/blog/fix-flaky-visual-tests) | 建议注入 `* { animation: none !important }` |

它们这么做是对的——不关动画，截图就会抓到随机一帧（淡入到 40% 的 toast、随机角度的 spinner）。
**代价是动效永远不被检查。**

所以「进度条卡在中间」「计时器不走」这类问题，会在所有自动化检查全绿的情况下长期存在。

## 能测的四件事

判定一个动效是否正常，必须同时满足四条，缺一条就会出现假绿：

| 要素 | 怎么测 | 抓什么 |
|---|---|---|
| **存在** | `el.getAnimations()` 非空 | 动画根本没声明（CSS 写错、被覆盖） |
| **运行** | `playState === 'running'` | 被 `paused` / `idle` / `finished` 卡住 |
| **推进** | 间隔采样两次，`currentTime` 必须增长 | 「在动」但时间不走（时钟被暂停） |
| **可见** | 元素在视口内、`opacity > 0`、`display ≠ none` | 动画在跑但看不见 |

判定公式：

```js
const snap = () => el.getAnimations().map(a => ({
  name: a.animationName || a.constructor.name,
  state: a.playState,
  time: Math.round(a.currentTime || 0),
  timing: a.effect?.getComputedTiming(),
}))
const a1 = snap()
await sleep(600)
const a2 = snap()
const advanced = a1.some((x, i) => a2[i] && a2[i].time - x.time > 200)
```

## 五个真实的坑（都踩过或被记录过）

### 1. 单次采样会被机器负载骗

[magpie 的真实事故](https://github.com/yetone/magpie/commit/d1b0b344303f1f41dca4a164a9ae8ef46b21ac9a)：
点击后采样一次 `getAnimations()` 判断侧栏是否在展开。机器负载 175 时，
那次采样落在 460ms 动画**结束之后**——已完成的动画不在 `getAnimations()` 里，
于是"在动"被判成"没在动"，测试红了一次，重跑又过。

**解法**：采两次看 `currentTime` 增量。或者包住 `Element.prototype.animate` 计数。

### 2. `animation: none` 让检测恒绿

`prefers-reduced-motion: reduce` 下一刀切掉所有动画，检测自然"通过"（因为没有动画在跑）。
但用户看到的可能是**什么都没动**。

**解法**：两种偏好各跑一轮。reduced 下**功能性反馈必须降级存在**（见下）。

### 3. reduced-motion 不等于「关掉一切」

WCAG 2.3.3 要求的是「可关闭引起不适的动效」，**不是移除所有状态反馈**。

| 类型 | reduced 下该怎么办 |
|---|---|
| 装饰性（跑马灯、入场位移、粒子） | 停止 ✅ |
| 功能性（进度、活跃点、加载中） | **降级**为 `opacity` 脉动，不能消失 ❌ |

真实事故：把进度条动画一起关掉，用户看到「进度条卡在中间、计时也不动」，判断为死机。

### 4. CSS 驱动 ≠ JS 驱动

`getAnimations()` 只能拿到 Web Animations API 管理的动画（CSS animation/transition、
`element.animate()`）。这些拿不到：

- Canvas 内绘制（图表滚动、粒子）
- GSAP（默认用 rAF 改 style）
- Lottie / GIF / SVG SMIL
- `requestAnimationFrame` 手写循环

**解法**：这类只能靠**时序截图 diff**（两个时间点截图，像素必须变化），
或者要求实现方在测试模式下暴露一个 `data-animating` 标记。

### 5. 无限循环动画永远不 finished

`await Promise.all(animations.map(a => a.finished))` 对 `infinite` 动画会**永远挂住**。
[onyx 的 PR](https://github.com/onyx-dot-app/onyx/pull/8530/files) 用它等入场动画结束，
必须只对 `iterations !== Infinity` 的动画用。

**解法**：先过滤 `getComputedTiming().iterations !== Infinity` 再等。

## 三档工具，按精度选

| 档 | 手段 | 能测 | 代价 |
|---|---|---|---|
| **L1 稳态** | `getAnimations()` + 两次采样 | 循环动画是否在跑（进度、脉动、shimmer） | 一次页面加载 |
| **L2 瞬时** | CDP `Animation` domain：`setPaused` + `seekAnimations` + `getCurrentTime` | 切换瞬间的过渡（导航指示器、抽屉滑入） | 需接管动画时钟 |
| **L3 像素** | 多时间点截图 + diff | JS 驱动 / canvas / 任何视觉变化 | 最慢，噪声大 |

CDP Animation domain 的能力（[chromedp 文档](https://pkg.go.dev/github.com/chromedp/cdproto/animation)、
[CefSharp 说明](https://deepwiki.com/cefsharp/CefSharp/5.4-devtools-integration)）：
`Animation.enable` / `setPaused` / `setPlaybackRate` / `seekAnimations` / `getCurrentTime` / `setTiming`。
可以**暂停后逐帧 seek**，对瞬时动效做确定性采样。

## 落地：什么时候跑哪一档

```
每次改动动效         → L1（脚本：scripts/motion-audit.mjs）
改了切换/抽屉过渡    → L1 + 人工看一眼（瞬时动效 L2 成本高，人工更快）
怀疑 canvas/JS 动画  → L3
交付前              → L1 + reduced 两种偏好各跑一轮
```

## 这套方案的已知缺陷（必须写清，否则会误判）

| 缺陷 | 后果 | 缓解 |
|---|---|---|
| 只测 CSS/WAA 动画 | JS 驱动、canvas 的动效测不到 | 用 L3，或要求实现方暴露标记 |
| 只测「在动」，不测「动得好不好」 | 抖动、过冲、卡顿测不出 | 只能人工看；或采样 `currentTime` 的**间隔方差**判断是否掉帧 |
| 瞬时动效（< 400ms）稳态采不到 | 会误报「没在动」 | 从 L1 里排除，或走 L2 |
| reduced-motion 模拟可能不生效 | reduced 那一轮实际测的是正常模式 | 必须先断言 `matchMedia` 结果与预期一致 |
| 采样间隔固定 | 太快测不出推进，太慢可能错过一次循环 | 间隔取动画周期的 1/4 左右 |
| 依赖元素已有动画声明 | CSS 被 `!important` 覆盖时测不到 | 结合 `getComputedStyle(el).animationName` 一起看 |

## 判定标准（进闸门的阈值）

```
存在      功能性动画必须 getAnimations() 非空
运行      playState === 'running'
推进      600ms 内 currentTime 增长 > 200ms
可见      元素矩形非空、在视口内、opacity > 0
reduced   功能性反馈仍有动画（降级为 opacity 脉动）；装饰性动效为 0 个动画
```

## 来源

- [How I test CSS animations with Playwright and getAnimations()](https://dev.to/dmytroshyshko/how-i-test-css-animations-with-playwright-getanimations-4bnl) —— `playState`、`iterations`、`CSSTransition` 与 `CSSAnimation` 区分
- [magpie: 单次采样被负载骗的真实事故](https://github.com/yetone/magpie/commit/d1b0b344303f1f41dca4a164a9ae8ef46b21ac9a)
- [onyx: 等动画结束再截图](https://github.com/onyx-dot-app/onyx/pull/8530/files) —— `finished` 与 infinite 的坑
- [Loki: 视觉回归为什么关动画、哪些动画关不掉](https://docsearch.algolia.com/mcp/docs/repo/oblador/loki)
- [Argos: 关动画的做法与 JS 动画的例外](https://argos-ci.com/blog/fix-flaky-visual-tests)
- [chromedp Animation domain](https://pkg.go.dev/github.com/chromedp/cdproto/animation) —— CDP 的动画控制能力
