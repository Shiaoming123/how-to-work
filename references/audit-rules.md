# 审计规则全集与写法

## 规则的三个要求

1. **布尔判定**：过/不过，不能是"尽量"、"基本"
2. **可证伪**：写完把代码改回错误状态，确认它会红。不会红的规则等于没有
3. **scope 覆盖真实场景**：弹层、浮层、portal 到 body 的元素也要在扫描范围里

## 十条基础规则

| 规则 | 判据 | 抓什么 | 阈值出处 |
|---|---|---|---|
| `overflow-x` | `scrollWidth > clientWidth + 1` | 横向溢出 | 1px 容差吸收亚像素 |
| `out-of-viewport` | 矩形超出视口 | 弹层出界 | — |
| `header-budget` | 头部高 / 视口 > 20%（≤430）/ 22% | 头太重 | 小屏头占比更敏感 |
| `small-target` | 命中区 < 44×44（触屏）；桌面可按输入方式降到 32 | 点不中 | iOS HIG 44pt；桌面须在 `rules.md` 写明取舍 |
| `narrow-control` | 控件宽 < 88；或内容被裁且宽 < 150 | 控件被压扁 | 88 ≈ 能显示 12 字符 |
| `clipped` | 被**累积**的祖先 `overflow` 裁掉 | 弹层被裁 | 要累加所有祖先的可用区 |
| `layer-overlap` | 两个交互元素矩形相交 | 遮挡 | 排除 `pointer-events: none` |
| `media-covered` | 图片被浮层盖住 | 内容被挡 | — |
| `tiny-text` | `font-size < 11px` | 读不清 | — |
| `low-contrast` | 小字对比度 < 4.5:1 | 看不见 | WCAG AA |
| `fixture-invalid` | 探针的 computed style 与真实 DOM 不一致 | 夹具失真（不是产品缺陷） | `audit-trust.md` |

## 三个容易写错的实现细节

### 1. 动画中间态

量几何前必须把动画拨到终态，否则 1440 的抽屉会被量成 1444 宽（超出视口）。

```js
document.getAnimations().forEach(a => { try { a.finish() } catch {} })
```

### 2. `clipped` 要累加祖先

只看直接父级的 `overflow` 会漏。正确做法是往上走，逐步收缩可视区：

```js
let box = { top: 0, left: 0, right: innerWidth, bottom: innerHeight }
for (let el = node.parentElement; el; el = el.parentElement) {
  const cs = getComputedStyle(el)
  if (cs.overflow === 'visible' && cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
  const r = el.getBoundingClientRect()
  if (cs.overflowX !== 'visible') { box.left = Math.max(box.left, r.left); box.right = Math.min(box.right, r.right) }
  if (cs.overflowY !== 'visible') { box.top = Math.max(box.top, r.top); box.bottom = Math.min(box.bottom, r.bottom) }
}
```

### 3. 语义化命中区 ≠ 视觉尺寸

开关视觉 51×31 不满足 44 命中区。两种解法：

- **外层包裹**（推荐）：`<button class="switch-wrap">` 撑到 44，内层 `<span class="switch">` 做视觉
- **伪元素外扩**（不可靠）：超出按钮的部分不参与 hit-test，门禁的 `elementFromPoint` 点不中

## 场景（scenario）审计

静态截图只能覆盖默认态。交互态要单独跑场景：

```
灯箱 / 多选 / 筛选态 / 筛选态收起 / 双 facet / 作品筛选
/ 标签抽屉 / 标签选中 / 芯片编辑 / 芯片拖动
```

每个场景 = 一串动作 + 一条断言（"打开后 X 必须存在"、"关闭后 Y 必须消失"）。
场景失败也是审计失败，不是"没测到"。

## 新规则的接入流程

```
1. 遇到新类型缺陷
2. 写规则（判据 + scope）
3. 跑全站，确认抓到至少一处已知问题 ← 抓不到说明阈值或 scope 错了
4. 修掉所有命中
5. 反向验证：把一处代码改回错误状态，确认规则会红
6. 提交规则与修复
```

第 3 步是最重要的自检：`narrow-control` 上线时抓出两个我完全没注意的地方
（芯片编辑框 78px、日期下拉 86px）——这才证明规则有效，而不是写了个永远绿的空规则。

## 数据层审计

静态数据与索引不同步这类问题，布局审计抓不到。单独一组健康检查：

```
数据条目数 vs 索引条目数          容差按业务定（例：差值 > 60 或 > 30% 才报）
分类覆盖率                        未分类占比超过阈值报警
文件与记录一一对应                索引里的每条都有对应文件
常量只有一处定义                  同一份限制/枚举不能有两个来源
CSS 括号平衡                      build 不一定报，但会静默吞掉规则
```

最后一条尤其重要：**CSS 少一个 `}` 会吞掉后面整段规则，vite build 只给个 warning**。
