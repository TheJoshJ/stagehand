// Run with pnpm exec electron plugin-ui/smoke.cjs
const { app, BrowserWindow } = require('electron')
const path = require('node:path')
const assert = require('node:assert/strict')

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1120, height: 900 })
  const errors = []
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') errors.push(details.message)
  })
  const run = script => win.webContents.executeJavaScript(script)
  await win.loadFile(path.join(__dirname, 'demo/index.html'))
  await run('document.fonts.ready.then(() => true)')
  for (const page of ['commands','settings','mixer','vertical','buttons','fields']) {
    await run(`location.hash = '${page}'; render(); true`)
    for (const size of ['320','480','100%']) {
      assert.equal(await run(`document.querySelector('[data-width="${size}"]').click();
        stage.scrollWidth <= stage.clientWidth && document.body.scrollWidth <= innerWidth`), true, page + size)
    }
    assert.equal(await run("code.click(); !source.hidden && source.textContent.includes('sh-panel')"), true)
    await run('preview.click()')
    if (page === 'commands') {
      assert.equal(await run(`$('#add').click(); $('#new input').value='!test'; $('#new textarea').value='<b>hello</b>';
        $('#new form').requestSubmit(); $('#commands p').textContent`), '<b>hello</b>')
      assert.equal(await run(`$('#commands button').click(); $('#commands .drawer p').textContent`), '<b>hello</b>')
      assert.equal(await run(`$('#commands button:nth-child(2)').click(); $('#commands textarea').value='edited';
        $('#commands form').requestSubmit(); $('#commands p').textContent`), 'edited')
      assert.equal(await run(`const del = $('sh-confirm-delete button'); del.click();
        del.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'})); del.click(); $('#commands').childElementCount`), 6)
      assert.equal(await run("del.click(); $('#commands').childElementCount"), 5)
    }
    if (page === 'settings') assert.equal(await run("$('sh-secret button').click(); $('#token').type"), 'text')
    if (page === 'vertical') {
      assert.ok(await run(`(() => {
        const slider = $('.sh-slider')
        slider.focus()
        return slider.clientHeight > slider.clientWidth && getComputedStyle(slider).direction === 'rtl'
      })()`))
      await run("$('.sh-slider').value = -12; $('.sh-slider').dispatchEvent(new Event('input'))")
      assert.equal(await run("$('.sh-track output').textContent"), '-12 dB')
    }
    if (page === 'mixer' || page === 'vertical') assert.equal(await run("$('.sh-track button').click(); $('.sh-track output').textContent"), 'Muted')
  }
  assert.deepEqual(errors, [])
  console.log('Six demos passed at three panel widths.')
  app.quit()
}).catch(error => {
  console.error(error)
  app.exit(1)
})
