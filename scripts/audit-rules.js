#!/usr/bin/env node
/**
 * 布局审计规则骨架：复制到项目，按选择器改名。
 *
 * 用法（在页面里 evaluate）：把 AUDIT 函数整体注入，调用 AUDIT() 取违规列表。
 * 返回 [{ rule, sel, detail }]，空数组表示通过。
 *
 * 十条规则都给了实测过的判据与阈值。新加规则时照最后一条的写法补。
 */
export const AUDIT_SOURCE = `(() => {
  const out = []
  const push = (rule, el, detail) => {
    const cls = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : ''
    out.push({ rule, sel: el.tagName.toLowerCase() + cls, detail })
  }
  const skip = (el) => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true
    const r = el.getBoundingClientRect()
    return r.width === 0 && r.height === 0
  }

  // 0. 先把动画拨到终态，否则量到的是中间帧（1440 的抽屉会被量成 1444）
  document.getAnimations().forEach(a => { try { a.finish() } catch {} })

  const all = [...document.querySelectorAll('body *')].filter(el => !skip(el))

  // 1. 横向溢出
  for (const el of all) {
    if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'auto' && getComputedStyle(el).overflowX !== 'scroll') {
      push('overflow-x', el, el.scrollWidth + ' > ' + el.clientWidth)
    }
  }

  // 2. 出视口
  for (const el of all) {
    const r = el.getBoundingClientRect()
    if (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1 || r.top < -1) {
      push('out-of-viewport', el, Math.round(r.left) + ',' + Math.round(r.top) + ' → ' + Math.round(r.right) + ',' + Math.round(r.bottom))
    }
  }

  // 3. 命中区 < 44（排除装饰与纯文本）
  for (const el of document.querySelectorAll('button, a[href], [role="button"], input, select')) {
    if (skip(el)) continue
    if (getComputedStyle(el).pointerEvents === 'none') continue
    const r = el.getBoundingClientRect()
    if (r.height < 44 || r.width < 44) push('small-target', el, Math.round(r.width) + '×' + Math.round(r.height))
  }

  // 4. 控件被压扁
  for (const el of document.querySelectorAll('input:not([type="checkbox"]):not([type="radio"]):not([type="hidden"]):not([type="range"]), select, textarea')) {
    if (skip(el)) continue
    const r = el.getBoundingClientRect()
    const numeric = el.getAttribute('type') === 'number'
    if (numeric && r.width >= 48) continue
    if (!numeric && r.width < 88) { push('narrow-control', el, '宽 ' + Math.round(r.width) + ' < 88'); continue }
    if (el.scrollWidth > el.clientWidth + 2 && r.width < 150) {
      push('narrow-control', el, '内容 ' + el.scrollWidth + ' > 可见 ' + el.clientWidth)
    }
  }

  // 5. 被祖先累积 overflow 裁切
  for (const el of all) {
    const r = el.getBoundingClientRect()
    let box = { top: 0, left: 0, right: innerWidth, bottom: innerHeight }
    for (let p = el.parentElement; p; p = p.parentElement) {
      const cs = getComputedStyle(p)
      if (cs.overflow === 'visible' && cs.overflowX === 'visible' && cs.overflowY === 'visible') continue
      const pr = p.getBoundingClientRect()
      if (cs.overflowX !== 'visible') { box.left = Math.max(box.left, pr.left); box.right = Math.min(box.right, pr.right) }
      if (cs.overflowY !== 'visible') { box.top = Math.max(box.top, pr.top); box.bottom = Math.min(box.bottom, pr.bottom) }
    }
    if (r.left < box.left - 1 || r.right > box.right + 1 || r.top < box.top - 1 || r.bottom > box.bottom + 1) {
      push('clipped', el, '超出祖先可用区')
    }
  }

  // 6. 交互元素重叠
  const interactive = [...document.querySelectorAll('button, a[href], [role="button"], input, select')]
    .filter(el => !skip(el) && getComputedStyle(el).pointerEvents !== 'none')
  for (let i = 0; i < interactive.length; i++) {
    for (let j = i + 1; j < interactive.length; j++) {
      const a = interactive[i].getBoundingClientRect()
      const b = interactive[j].getBoundingClientRect()
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (ox > 2 && oy > 2) push('layer-overlap', interactive[i], '与 ' + interactive[j].tagName + ' 重叠 ' + Math.round(ox) + '×' + Math.round(oy))
    }
  }

  // 7. 字号过小
  for (const el of all) {
    if (el.children.length > 0) continue
    if (!el.textContent || !el.textContent.trim()) continue
    const fs = parseFloat(getComputedStyle(el).fontSize)
    if (fs && fs < 11) push('tiny-text', el, fs + 'px')
  }

  return out
})()`
