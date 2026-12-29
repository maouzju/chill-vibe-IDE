import type { Page } from '@playwright/test'

export const createHeadlessElectronRuntimeEnv = (
  overrides: Record<string, string | undefined>,
) => {
  const env = Object.fromEntries(
    Object.entries({
      ...process.env,
      CHILL_VIBE_HEADLESS_RUNTIME_TESTS: '1',
      // Startup model discovery hits the machine's real endpoint and pops a
      // full-page dialog at a network-dependent moment; keep runtime tests offline.
      CHILL_VIBE_DISABLE_MODEL_DISCOVERY: '1',
      ...overrides,
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  )

  delete env.ELECTRON_RUN_AS_NODE

  return env
}

// CLI 检查可能超过 5 秒，提醒稍后才挡住添加会话按钮。操作期间持续监听。
// Git 对话框打开时提醒可能在背后，直接触发提醒自身的按钮，其他交互仍用真实点击。
export const handleCliReminderDuringActions = async (page: Page) => {
  const remindLater = page.getByTestId('cli-reminder')
    .getByRole('button', { name: /Remind me tomorrow|明天再提醒/ })
  await page.addLocatorHandler(remindLater, (button) =>
    button.evaluate((element) => (element as HTMLButtonElement).click()),
  )
}
