// 自信关闭的退场动画（docs/specs/confident-close）。
// 症状（2026-12-05 用户反馈）：自动关闭时会话「突兀地没掉」，一帧之内内容和 tab 一起消失。
// 做法：关之前给这张卡的内容面板和 tab 打 data-confident-closing 标记，CSS 播放淡出 + tab 收窄，播完再真正关。
// 为什么用 data 属性而不是 className / 状态下传：className 由 React 托管，退场期间任意一次重渲染都会把它冲掉；
//   React 不碰它没渲染过的属性，所以标记能稳稳挂到动画结束，也免得为一段 0.5 秒的动画把状态穿过三层组件。
export const CONFIDENT_CLOSE_EXIT_ATTRIBUTE = 'data-confident-closing'
export const CONFIDENT_CLOSE_EXIT_DURATION_MS = 520
const REDUCED_MOTION_EXIT_DURATION_MS = 120

const findExitTargets = (cardId: string) => {
  const targets: HTMLElement[] = []
  document.querySelectorAll<HTMLElement>('[data-pane-tab-panel-id]').forEach((element) => {
    if (element.dataset.paneTabPanelId === cardId) targets.push(element)
  })
  document.querySelectorAll<HTMLElement>('[data-pane-tab-id]').forEach((element) => {
    if (element.dataset.paneTabId !== cardId) return
    // tab 从当前实际宽度收起，否则第一帧会先跳到 min/max-width 再收。
    element.style.setProperty('--confident-close-tab-width', `${element.offsetWidth}px`)
    targets.push(element)
  })
  return targets
}

export const playConfidentCloseExit = (cardId: string) => {
  const targets = findExitTargets(cardId)
  targets.forEach((element) => element.setAttribute(CONFIDENT_CLOSE_EXIT_ATTRIBUTE, 'true'))
  const reducedMotion =
    typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const duration = targets.length === 0 ? 0 : reducedMotion ? REDUCED_MOTION_EXIT_DURATION_MS : CONFIDENT_CLOSE_EXIT_DURATION_MS
  return {
    finished: new Promise<void>((resolve) => window.setTimeout(resolve, duration)),
    // 退场途中改判不关（例如用户抢着打了字）时把标记撤掉，卡片原样回来。
    cancel: () => targets.forEach((element) => element.removeAttribute(CONFIDENT_CLOSE_EXIT_ATTRIBUTE)),
  }
}
