# Smoky Mountain

Standalone static website for **Smoky Mountain**, a fictional ultra-high-end mountain steakhouse. This is a portfolio demo by mitchellmanelius.studio.

Voice of the house: **Fire. Oak. Time.**

The site is a closed mockup. It does not take reservations, payments, inquiries, or messages.

## Repository structure

```
.
├── README.md
├── SECURITY.md
├── package.json
├── .github/workflows/ci.yml
├── tests/
│   └── site.test.js
└── site/
    ├── index.html
    ├── 404.html
    ├── robots.txt
    ├── _headers
    ├── .well-known/security.txt
    ├── story/index.html
    ├── menus/index.html
    ├── cellar/index.html
    ├── private-dining/index.html
    ├── reservations/index.html
    ├── styles/
    │   ├── tokens.css
    │   ├── layout.css
    │   └── components.css
    ├── scripts/
    │   └── menus.js
    └── assets/
        ├── favicon.svg
        ├── monogram.svg
        └── renders/
            ├── smoky-mountain-across-street.webp
            ├── smoky-mountain-storefront.webp
            ├── smoky-mountain-interior.webp
            ├── smoky-mountain-hearth-kitchen.webp
            ├── smoky-mountain-private-oak-vault.webp
            ├── smoky-mountain-cellar-wall.webp
            ├── smoky-mountain-booth-aisle.webp
            ├── smoky-mountain-bar-stools.webp
            ├── smoky-mountain-table-detail.webp
            ├── hearth-kitchen.svg (former placeholder, kept but no longer used)
            ├── private-oak-vault.svg (former placeholder, kept but no longer used)
            └── cellar-wall.svg (former placeholder, kept but no longer used)
```

Pages:

- Home: `site/index.html`
- Our Story: `site/story/index.html`
- Menus: `site/menus/index.html` with Dinner, Dry-Aged Cuts, Cellar, and Tasting tabs
- The Cellar: `site/cellar/index.html`
- Private Dining and Catering: `site/private-dining/index.html`
- Reservations: `site/reservations/index.html`
- Not found: `site/404.html` with root-absolute asset paths for nested misses

## Local preview

From the repository root:

```bash
python3 -m http.server 4173 --directory site
```

Then open the local preview in a browser. That preview is for development only. It is not linked from the site.

## Tests

The test suite uses the Node.js built-in test runner. There are no npm dependencies.

```bash
npm test
```

The tests confirm search-engine exclusion, the studio return link, the demo label, inert forms, local-only assets, resolved internal links, deny-by-default headers, and the absence of forbidden copy. CI runs the same `npm test` command with read-only repository permissions.

## Render slots

The home hero uses the approved interior render, and the home exterior gallery uses the approved across-street and storefront renders. The three interior slots now use the approved final stills in `site/assets/renders/`. The home page also has an interior details gallery with the booth table, bar stools, and table setting renders.

| Slot attribute | Current file | Frame | Room |
| --- | --- | --- | --- |
| `data-render-slot="hearth-kitchen"` | `site/assets/renders/smoky-mountain-hearth-kitchen.webp` | 4:3 | Hearth and kitchen |
| `data-render-slot="private-oak-vault"` | `site/assets/renders/smoky-mountain-private-oak-vault.webp` | 4:3 | Private oak vault |
| `data-render-slot="cellar-wall"` | `site/assets/renders/smoky-mountain-cellar-wall.webp` | 4:3 | Cellar wall |

The earlier SVG placeholders (`hearth-kitchen.svg`, `private-oak-vault.svg`, `cellar-wall.svg`) stay in `site/assets/renders/` but no page references them.

## Design notes

The rooms are drawn as a warm mountain steakhouse interior: dark oak and timber, honed slate and stone, hearth and ember glow, matte black, and restrained champagne gold.

The monogram follows the studio sketch:

- An angular twin-peak mountain line forming an **M**
- A compact crossed-logs fire pit centered beneath the valley
- A single sweeping **S**-shaped ribbon of smoke rising through the peaks

Type uses a classic serif and clean sans system stack. No hosted fonts are loaded.

## Security guarantees

- The only outbound link is `https://mitchellmanelius.studio/portfolio/mock-businesses/`.
- No other external links, CDNs, or third-party fonts are used.
- Standalone SVG files declare the standard SVG namespace so browsers can render them as images. That namespace is not a navigable link.
- Every page carries `noindex, nofollow`.
- `site/robots.txt` disallows `/` for every user agent.
- `site/_headers` sets a deny-by-default Content Security Policy with `default-src 'none'`, `connect-src 'none'`, `form-action 'none'`, and `base-uri 'none'`, plus HSTS, `X-Robots-Tag`, `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy: no-referrer`, `Permissions-Policy`, and cross-origin isolation headers.
- Favicons and SVG graphics are local files under `site/assets/`. HTML and CSS contain no `data:` URIs.
- Forms have no `action` URL. Every form control is disabled. Scripts never call `fetch` or `XMLHttpRequest`.
- `SECURITY.md` and `site/.well-known/security.txt` document how to report a concern.
- Every form surface is labeled: **Demo mockup: forms and checkout are disabled.**
- Markup uses external CSS and JavaScript only. There are no inline scripts and no inline style attributes.
- Copy avoids real personal addresses, phone numbers, and email addresses. The house is fictional.

## Demo labeling

Every page includes a slim utility bar:

- Left: **Return to mitchellmanelius.studio**
- Right: **DEMO MOCKUP · Built by mitchellmanelius.studio**
