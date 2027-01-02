import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { app } from 'electron'

app.once('browser-window-created', (_, win) => {
  const wc = win.webContents
  wc.once('did-finish-load', async () => {
    try {
      await wc.executeJavaScript('document.querySelector("textarea").focus()')
      let restores = 0
      const focus = wc.focus.bind(wc)
      wc.focus = () => {
        restores++
        focus()
      }
      const state = () => wc.executeJavaScript('[document.activeElement.tagName,document.hasFocus()]')
      const press = async (x = 20) => {
        wc.sendInputEvent({ type: 'mouseDown', button: 'left', x, y: 20, clickCount: 1 })
        wc.sendInputEvent({ type: 'mouseUp', button: 'left', x, y: 20, clickCount: 1 })
        await delay(350)
        return state()
      }
      assert.deepEqual(await state(), ['TEXTAREA', false])
      assert.deepEqual(await press(), ['TEXTAREA', false])
      // Only simulate foreground flags. Keep Chromium focus and mouse events real.
      win.isVisible = () => true
      win.isFocused = () => false
      assert.deepEqual(await press(), ['TEXTAREA', false])
      win.isFocused = () => true
      win.isEnabled = () => false
      assert.deepEqual(await press(), ['TEXTAREA', false])
      win.isEnabled = () => true
      await wc.executeJavaScript('document.querySelector("textarea").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))')
      await delay(150)
      assert.equal(restores, 0)
      if (process.argv.includes('row')) {
        // ChatCard forwards a click on the blank part of the row to its textarea
        // on the next frame. A busy completion can delay it past the first check.
        await wc.executeJavaScript(`
          const row = document.querySelector('.composer-input-row')
          row.addEventListener('click', event => {
            if (event.target === row) setTimeout(() => row.querySelector('textarea').focus(), 100)
          })
          row.querySelector('button').style.cssText = 'position:absolute;top:10px;left:320px'
        `)
        assert.deepEqual(await press(330), ['BUTTON', false])
        await wc.executeJavaScript("document.querySelector('.composer-input-row').click()")
        await delay(350)
        assert.deepEqual(await state(), ['TEXTAREA', false])
        assert.equal(restores, 0)
        assert.deepEqual(await press(260), ['TEXTAREA', true])
      } else {
        assert.deepEqual(await press(), ['TEXTAREA', true])
      }
      assert.deepEqual(await press(), ['TEXTAREA', true])
      assert.equal(restores, 1)
      wc.sendInputEvent({ type: 'char', keyCode: 'x' })
      await delay(100)
      assert.equal(await wc.executeJavaScript('document.querySelector("textarea").value'), 'x')
      console.log('composer keyboard focus restored')
      app.exit(0)
    } catch (error) {
      console.error(error)
      app.exit(1)
    }
  })
})
await import('../../dist/electron/main.mjs')
