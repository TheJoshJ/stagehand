---
layout: home
title: Stagehand Plugins

hero:
  name: Stagehand Plugins
  text: Build live controls for the broadcast studio.
  tagline: Sandboxed background workers, dockable live panels, dedicated setup windows, and local OBS overlays — every capability declared in plugin.json, approved by the streamer, and enforced in the main process.
  image:
    src: /logo.svg
    alt: Stagehand
  actions:
    - theme: brand
      text: Build your first plugin
      link: /guide/getting-started
    - theme: alt
      text: SDK Reference
      link: /reference/sdk
    - theme: alt
      text: Official Plugins
      link: https://github.com/TheJoshJ/stagehand-plugins

features:
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.2-8 9-4.6-.8-8-4.5-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/></svg>
    title: Sandboxed by default
    details: Chromium sandbox, isolated session partition, connect-src 'none' CSP, and a per-plugin network filter. No Node.js, no filesystem, no raw network.
    link: /guide/permissions-and-security
    linkText: Security model
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7" height="16" rx="1.5"/><rect x="13" y="4" width="8" height="10" rx="1.5"/><path d="M13 18h8"/></svg>
    title: Live panel + setup window
    details: A fast dockable panel for mid-stream clicks, plus a dedicated 960×680 setup window for wizards, mappings, and overlay previews.
    link: /guide/panels
    linkText: Panels & setup
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="19" height="13" rx="1.5"/><path d="M8 21h8"/><circle cx="12" cy="11.5" r="2.5"/></svg>
    title: Built-in OBS overlay server
    details: Serve overlay pages from 127.0.0.1:47291 and push state to OBS Browser Sources over Server-Sent Events in milliseconds.
    link: /guide/overlays
    linkText: Overlays
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h4l2-5 4 10 2-5h4"/></svg>
    title: Permission-gated HTTP & WebSockets
    details: Main-process http.fetch with {{secret:key}} header injection and brokered WebSockets for OBS WebSocket v5, smart lights, and local bridges.
    link: /guide/websockets-and-http
    linkText: Network APIs
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 4h16v11H9l-5 4V4z"/><path d="M9 9h6"/></svg>
    title: Twitch events & chat
    details: Subs, gifts, cheers, raids, follows, and redemptions — plus chat, moderation, stream info, clips, polls, predictions, and redemption refunds.
    link: /reference/sdk#twitch
    linkText: Twitch API
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 17l6-6-6-6"/><path d="M12 19h8"/></svg>
    title: Managed chat commands
    details: Register !commands with aliases, role gates, and global & per-user cooldowns. Stagehand parses chat once and blocks cross-plugin collisions.
    link: /guide/chat-commands
    linkText: Chat commands
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="19" height="12" rx="2"/><path d="M6.5 10h1M10.5 10h1M14.5 10h1M8 14h8"/></svg>
    title: Global hotkeys & host UI
    details: Streamer-rebindable global shortcuts, native toasts, rail badges, and Ctrl+K Command Palette entries — usable mid-game with your panel closed.
    link: /guide/hotkeys-and-ui
    linkText: Hotkeys & UI
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="5" cy="12" r="2.5"/><circle cx="19" cy="6" r="2.5"/><circle cx="19" cy="18" r="2.5"/><path d="M7.3 11l9.4-4M7.3 13l9.4 4"/></svg>
    title: Cross-plugin bus
    details: Expose actions and emit events between plugins, so a tracker can flash the lights and save an OBS replay without either plugin knowing the other.
    link: /guide/plugin-bus
    linkText: Plugin bus
  - icon: <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="#ef4c4c" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/></svg>
    title: Instant collection updates
    details: Publish a plugins.json feed with SHA-256 checksums. Stagehand hot-reloads safe updates in place and pauses any update that asks for new permissions.
    link: /guide/publishing
    linkText: Publishing
---

<div class="sh-home">

## A plugin is a folder

<pre><span class="c"># my-plugin/</span>
<span class="k">plugin.json</span>   <span class="c"># manifest · permissions · settings schema   (required)</span>
<span class="k">plugin.js</span>     <span class="c"># hidden background worker, always on        (entry)</span>
<span class="k">panel.html</span>    <span class="c"># dockable live control panel                (ui)</span>
<span class="k">setup.html</span>    <span class="c"># dedicated 960×680 configuration window     (setupUi)</span>
<span class="k">overlay/</span>      <span class="c"># OBS Browser Source pages                   (overlay permission)</span>
<span class="k">assets/</span>       <span class="c"># images, fonts, sounds served to overlays</span></pre>

## Start here

<div class="sh-cards">
  <a class="sh-card" href="./guide/getting-started"><strong>Quick Start</strong><span>A working plugin with a worker, a panel, and live Twitch events in five minutes.</span></a>
  <a class="sh-card" href="./guide/architecture"><strong>Architecture</strong><span>Three execution surfaces and the RPC bridge that connects them.</span></a>
  <a class="sh-card" href="./guide/manifest"><strong>plugin.json</strong><span>Every manifest field, validation rule, and settings field type.</span></a>
  <a class="sh-card" href="./guide/permissions-and-security"><strong>Permissions</strong><span>What each permission grants and how the sandbox enforces it.</span></a>
</div>

## Go deeper

<div class="sh-cards">
  <a class="sh-card" href="./guide/overlays"><strong>OBS overlays</strong><span>Localhost pages, state.json, and SSE push for Browser Sources.</span></a>
  <a class="sh-card" href="./guide/websockets-and-http"><strong>HTTP & WebSockets</strong><span>Secret-injected requests and an OBS WebSocket v5 client.</span></a>
  <a class="sh-card" href="./guide/publishing"><strong>Publishing</strong><span>Collection feeds, GitHub Releases, and Actions automation.</span></a>
  <a class="sh-card" href="./examples/"><strong>Examples</strong><span>Patterns from Smart Lights, OBS Live Deck, and Boss Tracker.</span></a>
</div>

</div>
