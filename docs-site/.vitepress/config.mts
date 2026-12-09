import { defineConfig } from 'vitepress'

export default defineConfig({
  title: 'Stagehand Plugins',
  description:
    'Developer documentation for building sandboxed plugins, live controls, and OBS overlays for Stagehand.',
  base: '/stagehand/',
  lang: 'en-US',
  cleanUrls: true,
  appearance: 'force-dark',
  lastUpdated: false,

  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: '/stagehand/logo.svg' }],
    ['meta', { name: 'theme-color', content: '#0b0b0b' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ['meta', { property: 'og:title', content: 'Stagehand Plugins' }],
    [
      'meta',
      {
        property: 'og:description',
        content:
          'Build sandboxed plugins, live controls, and OBS overlays for Stagehand.'
      }
    ]
  ],

  markdown: {
    theme: { light: 'github-light', dark: 'github-dark' },
    lineNumbers: false,
    config(md) {
      // Inline code like `{{secret:apiKey}}` must not be compiled as Vue interpolation.
      const renderInlineCode = md.renderer.rules.code_inline!
      md.renderer.rules.code_inline = (tokens, idx, options, env, self) =>
        renderInlineCode(tokens, idx, options, env, self).replace(/^<code/, '<code v-pre')
    }
  },

  themeConfig: {
    logo: { src: '/logo.svg', alt: 'Stagehand' },
    siteTitle: 'Stagehand Plugins',

    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'SDK Reference', link: '/reference/sdk', activeMatch: '/reference/' },
      { text: 'Examples', link: '/examples/', activeMatch: '/examples/' },
      { text: 'Official Plugins', link: 'https://github.com/TheJoshJ/stagehand-plugins' }
    ],

    sidebar: [
      {
        text: 'Getting Started',
        items: [
          { text: 'Quick Start', link: '/guide/getting-started' },
          { text: 'Plugin Architecture', link: '/guide/architecture' },
          { text: 'Manifest (plugin.json)', link: '/guide/manifest' }
        ]
      },
      {
        text: 'Core Capabilities',
        items: [
          { text: 'Permissions & Security', link: '/guide/permissions-and-security' },
          { text: 'Live Panels & Setup Windows', link: '/guide/panels' },
          { text: 'Local OBS Overlays', link: '/guide/overlays' },
          { text: 'WebSockets & External APIs', link: '/guide/websockets-and-http' },
          { text: 'Storage, Settings & Secrets', link: '/guide/storage-and-settings' },
          { text: 'Managed Chat Commands', link: '/guide/chat-commands' },
          { text: 'Global Hotkeys & Host UI', link: '/guide/hotkeys-and-ui' },
          { text: 'Cross-Plugin Bus', link: '/guide/plugin-bus' }
        ]
      },
      {
        text: 'Publishing',
        items: [
          { text: 'Collections & GitHub Releases', link: '/guide/publishing' },
          { text: 'Official Examples', link: '/examples/' }
        ]
      },
      {
        text: 'Reference',
        items: [
          { text: 'Runtime SDK', link: '/reference/sdk' },
          { text: 'TypeScript Definitions', link: '/reference/types' }
        ]
      }
    ],

    socialLinks: [{ icon: 'github', link: 'https://github.com/TheJoshJ/stagehand' }],

    search: { provider: 'local' },

    outline: { level: [2, 3], label: 'On this page' },

    docFooter: { prev: 'Previous', next: 'Next' },

    footer: {
      message: 'Plugins run sandboxed. Every capability is declared, approved, and enforced.',
      copyright: 'Stagehand'
    }
  }
})
