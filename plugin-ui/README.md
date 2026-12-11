# Stagehand UI

Open [the gallery](demo/index.html) directly in a browser. No build step or server is required.
Use the hash links #commands, #mixer, #vertical, #settings, #buttons and #fields to open a demo.
The width selector caps the panel at the selected width. Full takes the available space.
Code shows the initial HTML. Demo event handlers and simulated data live in [gallery.js](demo/gallery.js).

## Local usage

Load the assets in order, adjusting relative paths for your document.

```html
<link rel="stylesheet" href="../v1/stagehand.css">
<script defer src="../v1/icons.js"></script>
<script defer src="../v1/stagehand.js"></script>

<section class="sh sh-panel">
  <button type="button" class="sh-btn">
    <sh-icon name="Plus"></sh-icon> Add command
  </button>
  <sh-confirm-delete label="command"></sh-confirm-delete>
</section>
```

Use native inputs, labels and buttons for form semantics. Set role="switch" on a checkbox with class sh-switch. Wrap a password input in sh-secret and label the input by ID. sh-confirm-delete emits a bubbling confirm event on the second press within four seconds. Blur or Escape cancels it. The consumer owns deletion.

Use --sh-* custom properties to tune the palette, radius and typeface. Figtree Latin and the Tabler SVG subset are bundled with their licenses.

## Installed plugins

Use /__ui__/v1/stagehand.css for new panels. The optional scripts /__ui__/v1/icons.js and /__ui__/v1/stagehand.js load in that order with defer. These same-origin paths resolve inside Stagehand.

Official panels load /__ui__/v1/plugins.css after local styles and put sh-plugin on the body. This imports the same controls and maps existing class names and accessible switch states. Keep fallback values for older hosts. Viewer-facing overlay pages have their own styles and origin.

Run `pnpm exec electron plugin-ui/smoke.cjs` from the repository root to exercise the gallery.
