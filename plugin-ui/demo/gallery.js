const $ = selector => document.querySelector(selector)
const stage = $('#stage')
const icon = name => `<sh-icon name="${name}"></sh-icon>`
const action = (name, label) => `<button type="button" class="sh-btn" data-variant="ghost" data-size="icon" title="${label}" aria-label="${label}">${icon(name)}</button>`
const toggle = (label, checked = true) => `<input type="checkbox" role="switch" class="sh-switch" aria-label="${label}" ${checked ? 'checked' : ''}>`
const row = (label, hint, control) => `<div class="sh-row">
  <div><strong>${label}</strong><small>${hint}</small></div>
  ${control}
</div>`
const outline = label => `<button type="button" class="sh-btn" data-variant="outline">${label}</button>`
const samples = [
  ['!gear', 'My current setup is on the Equipment tab under the stream.', 146],
  ['!uptime', 'The stream has been live for {uptime}.', 82],
  ['!discord', 'Join us between streams at discord.gg/thersguy', 54],
  ['!deaths', 'Deaths this run: {count}', 23],
  ['!schedule', 'Live Monday through Friday at 10 am Pacific.', 12, false]
]
function command([name, response, uses, enabled]) {
  return `<article class="sh-command">
  ${toggle('Enable ' + name, enabled)}
  <div class="copy"><div class="summary"><strong>${name}</strong><span class="meta">${uses} uses</span></div>
    <p>${response}</p>
  </div>
  <div class="sh-actions">
    ${action('PlayerPlay','Preview ' + name)}
    ${action('Pencil','Edit ' + name)}
    <sh-confirm-delete label="${name}"></sh-confirm-delete>
  </div>
  <div class="drawer" hidden></div>
</article>`
}
const editor = `<form class="sh-stack">
  <label class="sh-field">Command<input class="sh-input" name="trigger" required pattern="![a-zA-Z0-9_]+" placeholder="!command" maxlength="32"></label>
  <label class="sh-field">Response<textarea class="sh-input" name="response" required maxlength="450" rows="2"></textarea></label>
  <div class="sh-toolbar"><output role="status"></output><div class="sh-inline">${outline('Cancel')}<button class="sh-btn">Save</button></div></div>
</form>`

function wireCommands() {
  const list = $('#commands')
  const search = $('#search')
  const add = $('#add')
  function filter() {
    let visible = 0
    for (const item of list.children) {
      item.hidden = !item.querySelector('.copy').textContent.toLowerCase().includes(search.value.trim().toLowerCase())
      if (!item.hidden) visible++
    }
    $('#empty').hidden = visible > 0
  }
  function close() {
    for (const drawer of stage.querySelectorAll('.drawer')) {
      drawer.replaceChildren()
      drawer.hidden = true
    }
  }
  function edit(item) {
    close()
    const drawer = item ? item.querySelector('.drawer') : $('#new')
    drawer.hidden = false
    drawer.innerHTML = editor
    const form = drawer.firstChild
    const {trigger, response} = form.elements
    const origin = item ? item.querySelector('button:nth-child(2)') : add
    trigger.value = item?.querySelector('strong').textContent || '!'
    response.value = item?.querySelector('p').textContent || ''
    trigger.focus()
    const cancel = () => { close(); origin.focus() }
    form.querySelector('button').onclick = cancel
    form.onkeydown = e => { if (e.key === 'Escape') cancel() }
    form.onsubmit = e => {
      e.preventDefault()
      const name = trigger.value.toLowerCase()
      if (!response.value.trim() || [...list.children].some(el => el !== item && el.querySelector('strong').textContent === name)) {
        form.querySelector('output').textContent = response.value.trim() ? 'Command already exists.' : 'Enter a response.'
        return
      }
      const template = document.createElement('template')
      template.innerHTML = command([name, '', 0, item?.querySelector('input').checked])
      const next = template.content.firstChild
      next.querySelector('p').textContent = response.value.trim()
      if (item) {
        next.querySelector('.meta').textContent = item.querySelector('.meta').textContent
        item.replaceWith(next)
      } else list.prepend(next)
      search.value = ''
      close()
      filter()
      next.querySelector('button').focus()
    }
  }
  search.oninput = () => { close(); filter() }
  add.onclick = () => edit()
  list.addEventListener('confirm', e => {
    e.target.closest('article').remove()
    filter()
    search.focus()
  })
  list.onclick = e => {
    const button = e.target.closest('.sh-actions > button')
    if (!button) return
    const item = button.closest('article')
    if (button !== button.parentElement.firstElementChild) return edit(item)
    const drawer = item.querySelector('.drawer')
    const open = drawer.hidden || drawer.querySelector('form')
    close()
    if (open) {
      drawer.hidden = false
      drawer.innerHTML = '<small>Chat preview</small><p></p>'
      drawer.querySelector('p').textContent = item.querySelector('p').textContent.replaceAll('{uptime}', '2h 14m').replaceAll('{count}', '7')
    }
  }
}

const tracks = [['Microphone', 'Microphone', -5], ['Game audio','DeviceGamepad2',-13], ['Music','Music',-24], ['Desktop','DeviceDesktop',-18]]
function track([label, symbol, level], vertical = false) {
  return `<div class="sh-track">
  <div class="sh-toolbar">
    <div class="sh-inline">${icon(symbol)}<strong>${label}</strong></div>
    <div class="sh-inline"><output>${level} dB</output>${action('Volume', 'Mute ' + label)}</div>
  </div>
  <div class="sh-meter" aria-hidden="true"></div>
  <input class="sh-slider" aria-label="${label} level" type="range" min="-60" max="0" value="${level}"${vertical ? ' aria-orientation="vertical"' : ''}>
</div>`
}
function wireMixer() {
  for (const el of stage.querySelectorAll('.sh-track')) {
    const button = el.querySelector('button')
    const slider = el.querySelector('input')
    let muted = false
    function update() {
      button.setAttribute('aria-pressed', muted)
      button.querySelector('sh-icon').setAttribute('name', muted ? 'VolumeOff' : 'Volume')
      el.querySelector('output').textContent = muted ? 'Muted' : slider.value + ' dB'
        slider.setAttribute('aria-valuetext', slider.value + ' dB')
      el.querySelector('.sh-meter').style.setProperty('--rest', muted ? '100%' : -slider.value / 60 * 100 + '%')
    }
    button.onclick = () => { muted = !muted; update() }
    slider.oninput = update
    update()
  }
}

const pages = {
  commands: {
    title: 'Chat commands',
    intro: 'Search, edit and preview replies in a docked panel.',
    note: 'Sample commands only. Previews stay here and never send to Twitch.',
    html: `<div class="sh-toolbar">
  <label class="sh-search">${icon('Search')}<input class="sh-input" id="search" type="search" placeholder="Search commands" aria-label="Search commands"></label>
  <button class="sh-btn" id="add">${icon('Plus')} Add command</button>
</div>
<div class="drawer" id="new" style="margin-top:14px" hidden></div>
<div id="commands">${samples.map(command).join('\n')}</div>
<p id="empty" class="sh-empty" hidden>No matching commands</p>`,
    wire: wireCommands
  },
  mixer: {
    title: 'Audio mixer',
    intro: 'Adjust the volume or mute an individual OBS source.',
    note: 'Simulated levels. These controls have no connection to OBS.',
    html: tracks.map(t => track(t)).join('\n'),
    wire: wireMixer
  },
  vertical: {
    title: 'Vertical mixer',
    intro: 'Drag up to raise the volume or down to lower it.',
    note: 'Simulated levels. These controls have no connection to OBS.',
    html: `<div class="sh-mixer" data-orientation="vertical">
${tracks.map(t => track(t, true)).join('\n')}
</div>`,
    wire: wireMixer
  },
  settings: {
    title: 'Plugin settings',
    intro: 'Connection details and activity preferences for StreamElements.',
    note: 'Uses a dummy token. Changes are local to this preview.',
    html: `<form class="sh-stack">
  <h2>Connection</h2>
  <div class="sh-field">
    <label for="token">JWT token</label>
    <sh-secret><input id="token" class="sh-input" type="password" value="demo-token-only" autocomplete="off" required></sh-secret>
  </div>
  <div>
    <h2>Activity feed</h2>
    ${row('Show tips', 'Include new tips alongside Twitch events.', toggle('Show tips'))}
    ${row('Import recent tips', 'Load the last 20 tips when connecting.', toggle('Import recent tips', false))}
    ${row('Stream Alerts', 'Forward new tips to the alerts overlay.', toggle('Stream Alerts'))}
  </div>
  <div class="sh-toolbar"><output role="status"></output><button class="sh-btn">Save changes</button></div>
</form>`,
    wire() {
      const form = stage.querySelector('form')
      form.oninput = () => form.querySelector('output').textContent = 'Unsaved changes'
      form.onsubmit = e => {
        e.preventDefault()
        form.querySelector('output').textContent = 'Saved in preview'
      }
    }
  },
  buttons: {
    title: 'Buttons',
    intro: 'Action hierarchy, compact controls and confirmation states.',
    html: `<div class="sh-stack">
  <h2>Variants</h2>
  <div class="sh-inline">
    <button class="sh-btn">Save changes</button>
    <button class="sh-btn" data-variant="secondary">Connect</button>
    ${outline('Cancel')}
    <button class="sh-btn" data-variant="ghost">Skip</button>
    <button class="sh-btn" data-variant="danger">Disconnect</button>
  </div>
  <h2>Sizes</h2>
  <div class="sh-inline">
    <button class="sh-btn">${icon('Plus')} Add command</button>
    <button class="sh-btn" data-size="sm">${icon('Plus')} Add</button>
    <button class="sh-btn" disabled>Saving…</button>
  </div>
  <h2>Row actions</h2>
  <div class="sh-actions">
    ${action('PlayerPlay','Preview')}${action('Pencil','Edit')}<sh-confirm-delete label="example"></sh-confirm-delete>
  </div>
  <output class="sh-muted" role="status">Choose an action to try it.</output>
</div>`,
    wire() {
      const status = stage.querySelector('output')
      stage.onclick = e => {
        const btn = e.target.closest('button')
        if (btn && !btn.closest('sh-confirm-delete')) status.textContent = btn.title || btn.textContent
      }
      stage.querySelector('sh-confirm-delete').addEventListener('confirm', () => status.textContent = 'Deletion confirmed')
    }
  },
  fields: {
    title: 'Form controls',
    intro: 'Text, selection and on/off controls with native keyboard support.',
    html: `<div class="sh-stack">
  <label class="sh-field">Trigger<input class="sh-input" value="!uptime"></label>
  <label class="sh-field">Response<textarea class="sh-input" rows="3">Live for {uptime}.</textarea></label>
  <label class="sh-field">Who can use this command?
    <select class="sh-input"><option>Everyone</option><option>Subscribers</option><option>Moderators</option></select>
  </label>
  <label class="sh-field">Cooldown (seconds)<input class="sh-input" type="number" min="0" value="5"></label>
  ${row('Enabled', 'Listen for this command in chat.', toggle('Enabled'))}
</div>`
  }
}

const widths = $('#widths')
const preview = $('#preview')
const code = $('#code')
const source = $('pre')
function setView(showCode) {
  source.hidden = !showCode
  stage.hidden = widths.hidden = showCode
  preview.setAttribute('aria-pressed', !showCode)
  code.setAttribute('aria-pressed', showCode)
}
preview.onclick = () => setView(false)
code.onclick = () => setView(true)
widths.onclick = e => {
  const width = e.target.dataset.width
  if (!width) return
  stage.style.width = width === '100%' ? width : width + 'px'
  for (const btn of widths.querySelectorAll('[data-width]')) btn.setAttribute('aria-pressed', btn === e.target)
}
function render() {
  const key = Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : 'commands'
  const page = pages[key]
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + key) link.setAttribute('aria-current','page')
    else link.removeAttribute('aria-current')
  }
  $('h1').textContent = page.title
  document.title = page.title + ' · Stagehand UI'
  $('#intro').textContent = page.intro
  $('#note').textContent = page.note || ''
  stage.onclick = null
  source.textContent = '<section class="sh sh-panel">\n' + page.html + '\n</section>'
  stage.innerHTML = source.textContent
  page.wire?.()
  setView(false)
}
$('nav').innerHTML = Object.entries(pages).map(([key,page]) =>
  (key === 'commands' ? '<b>Plugin examples</b>' : key === 'buttons' ? '<b>Components</b>' : '') +
  `<a href="#${key}">${page.title}</a>`).join('')
$('#reset').onclick = render
window.addEventListener('hashchange', render)
render()
