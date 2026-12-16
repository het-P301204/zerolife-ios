# Third-party notices

ZeroLife's own source code, design, original quotes and ZeroLife interpretations were written for this project. It uses or adapts the following third-party work.

## Content

| Work | Use in ZeroLife | Licence / status |
|---|---|---|
| **gita/gita** dataset (github.com/gita/gita, commit `c6fce39595445768876ddbb8d1268a9c935e1d2b`) | Sanskrit verses, transliteration, chapter names | The Unlicense (public-domain dedication). The Sanskrit text itself is ancient and in the public domain. |
| **Bhagavad Gita, English translation by Swami Sivananda** (via the dataset above) | English translation of all 701 verses | Public domain in India since 1 January 2024 (60 years after the author's death in 1963). Status in other countries was not assessed. |
| **Open Library** (openlibrary.org, covers.openlibrary.org) | Optional book search and cover images, fetched only on demand | Used through the public API. Cover images belong to their respective rights holders and are displayed, not redistributed. |

Full source details: [content-src/gita/SOURCES.md](content-src/gita/SOURCES.md).

## UI concepts
| Work | Use | Licence |
|---|---|---|
| **React Bits** (reactbits.dev) | Concepts adapted and re-implemented: Glass Surface, Pill Nav, Magic Bento, Spotlight, Border Glow, Count Up, Blur Text, Shiny Text, Gradient Text, Star Border, Click Spark, Stack, Animated List. The v2 luminous rings, liquid glass navigation, swipe rows and bento cards are original ZeroLife code inspired by the same catalogue. No React Bits package is installed and no React Bits source was copied; everything was written for battery-conscious, finite animations. | MIT with Commons Clause. Permits use inside an application. Forbids selling the components themselves; ZeroLife does not. |

## Runtime libraries (bundled)
| Package | Licence |
|---|---|
| react, react-dom | MIT |
| motion (Framer Motion) | MIT |
| lucide-react | ISC |
| idb | ISC |
| @supabase/supabase-js (and its sub-packages) | MIT |
| workbox (via vite-plugin-pwa) | MIT |

## Development tools (not shipped)
vite, @vitejs/plugin-react, vite-plugin-pwa, typescript, vitest, fake-indexeddb, @electric-sql/pglite, sharp, eslint, typescript-eslint, eslint-plugin-react-hooks, globals. All are under MIT, Apache-2.0, ISC or similar permissive licences; see each package's `LICENSE` in `node_modules`.

## Platforms
Scriptable (widget runtime), Supabase (backend), and SF Symbols (rendered by iOS in the widget, under Apple's terms) are used as platforms. None of them is redistributed.
