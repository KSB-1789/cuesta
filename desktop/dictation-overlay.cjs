/**
 * Clicky-style dictation overlay.
 *
 * A frameless, transparent, click-through, never-focused pill that sits above the
 * taskbar while the user dictates into another application. It renders the live
 * input level and the streaming transcript, then fades out on its own.
 */
function createDictationOverlay({ BrowserWindow, screen, rendererPath, preloadPath, iconPath, log }) {
  let win = null
  let hideTimer = null

  const WIDTH = 664
  const HEIGHT = 188

  function build() {
    if (win && !win.isDestroyed()) return win
    const work = screen.getPrimaryDisplay().workArea
    const x = Math.round(work.x + (work.width - WIDTH) / 2)
    const y = Math.round(work.y + work.height - HEIGHT - 24)

    win = new BrowserWindow({
      width: WIDTH,
      height: HEIGHT,
      x,
      y,
      show: false,
      frame: false,
      transparent: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      hasShadow: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      focusable: false,
      fullscreenable: false,
      icon: iconPath,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: preloadPath,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    })

    win.setAlwaysOnTop(true, 'screen-saver')
    // Never intercept clicks: the user keeps typing into their own app.
    win.setIgnoreMouseEvents(true)
    win.setVisibleOnAllWorkspaces(true)
    win.loadFile(rendererPath, { query: { desktop: '1', dictation: '1' } })
    win.on('closed', () => {
      win = null
    })
    log('dictation overlay window created')
    return win
  }

  function show() {
    if (hideTimer) {
      clearTimeout(hideTimer)
      hideTimer = null
    }
    const overlay = build()
    if (overlay.isVisible()) return
    overlay.showInactive()
  }

  function hide(delay = 900) {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = setTimeout(() => {
      hideTimer = null
      if (win && !win.isDestroyed() && win.isVisible()) win.hide()
    }, delay)
  }

  function send(channel, payload) {
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload)
  }

  function destroy() {
    if (hideTimer) clearTimeout(hideTimer)
    hideTimer = null
    if (win && !win.isDestroyed()) win.destroy()
    win = null
  }

  return { show, hide, send, destroy, isVisible: () => Boolean(win && !win.isDestroyed() && win.isVisible()) }
}

module.exports = { createDictationOverlay }
