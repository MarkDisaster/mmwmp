# Design system

This document explains how the design system of the monorepo is built: tokens, shared packages,
dark mode, web typography, Storybook on Chromatic, and the component metadata that AI agents read.
It is for developers and agents who change styles or components in `apps/web` or `apps/admin`. For
the overall project see [architecture.md](architecture.md); for the structure of each app see
[apps.md](apps.md). The decisions behind this design are listed in the
architecture decision records (private).

## Stack overview

- **Monorepo:** Turborepo and pnpm workspaces.
- **Apps:** `apps/web` (Next.js 15, the public site marek.media) and `apps/admin` (Vite and React,
  the CMS).
- **Styling:** Tailwind CSS v4 in both apps.
- **Token model:** shadcn-style semantic tokens. Brand primitives map to semantic roles through CSS
  variables, and each app exposes the roles to Tailwind with `@theme inline`.
- **Color values:** brand primitives are hex values. The admin theme uses `oklch()` for the shadcn
  neutral and destructive colors. The web theme derives muted colors with `color-mix()`.

## Shared packages

### `@mm/tokens`

Brand primitives and one theme file per app.

```
packages/tokens/
├── package.json                # exports: ./primitives.css, ./web.css, ./admin.css
└── src/
    ├── primitives.css          # brand colors, dark surface colors, fixed colors (shared)
    ├── web.css                 # semantic mapping for apps/web, including .dark
    └── admin.css               # semantic mapping for apps/admin (shadcn neutrals + brand)
```

Each app imports `primitives.css` and its own theme file at the top of its `globals.css`
(`apps/web/src/app/globals.css`, `apps/admin/src/globals.css`).

### `@mm/utils`

Generic utilities shared by the apps.

```
packages/utils/
├── package.json                # exports: ./cn
└── src/
    └── cn.ts                   # clsx + tailwind-merge
```

### `@mm/api-contract`

The OpenAPI contract of the API. It is the only source from which admin and web generate their API
clients with Kubb. Never edit it by hand.

```
packages/api-contract/
├── package.json                # exports: ./openapi.json
└── openapi.json                # written by apps/api/src/generate-openapi.ts
```

`pnpm generate:api` builds the API, writes the contract (`@mm/api` script `generate:openapi`), and
regenerates both clients. See [tooling.md](tooling.md).

## What is shared and what is not

| Layer                                          | Shared                           | Reason                                                                  |
| ---------------------------------------------- | -------------------------------- | ----------------------------------------------------------------------- |
| Brand tokens (colors, dark surface primitives) | Yes: `@mm/tokens/primitives.css` | The brand identity is the only visual element both apps share           |
| `cn()` helper                                  | Yes: `@mm/utils/cn`              | Used across both apps                                                   |
| Semantic theme                                 | Per app                          | Each app maps the primitives to its own visual context                  |
| `@theme inline` exposure                       | Per app                          | Each app exposes only the utilities it needs                            |
| ESLint config                                  | Yes: root `eslint.config.mjs`    | One flat config for the repository                                      |
| TypeScript base config                         | Yes: root `tsconfig.base.json`   | `apps/web`, `apps/admin` and `apps/api` extend it                       |
| Styled components                              | No, per app                      | Different visual designs (web: marek.media brand; admin: shadcn)        |
| API contract (OpenAPI)                         | Yes: `@mm/api-contract`          | One description of the API, generated from NestJS without a running API |
| API client                                     | No, per app (Kubb-generated)     | Different HTTP layers and generator settings                            |
| Domain utilities (date, file, slug, user)      | No, per app                      | Each is used in one app only                                            |

Do not create a shared `packages/ui`.

### Why components are not shared

Web and admin have different visual designs:

- **Web (marek.media):** custom brand identity. Rectangular buttons with a 2 px outline, pill
  badges with a 1 px brand-blue outline, uppercase labels, Montserrat as the only typeface.
- **Admin:** shadcn defaults. Rounded buttons, a neutral palette with brand blue as the primary
  color, Inter typography.

A shared component package would either force one app's style on the other, become a layer of
unstyled primitives that each app re-skins (an abstraction without a second consumer), or be an
admin-only package with a misleading "shared" name. Components stay per app until a real
cross-app use case exists.

Both apps style rich text with `@tailwindcss/typography` (class `prose`):

- **Admin:** the `TextEditor` content. `globals.css` maps the `--tw-prose-*` variables to admin
  tokens, so the plugin adds no colors of its own. `tw-animate-css` provides the shadcn animation
  classes (`animate-in`, `fade-in`, and others).
- **Web:** the `RichText` component (classes `prose prose-lg`). `globals.css` maps `--tw-prose-*`
  to web tokens and sets the sizes of the article headings `h2` to `h4` from the `--text-*` roles.

### Why the API client is not shared

Kubb generates a client per app because the apps differ in:

- **HTTP layer:** web uses `axiosClient` (`apps/web/src/api/axiosClient.ts`, server-side fetching
  in Next.js); admin uses its own `kubbClient` (`apps/admin/src/api/kubbClient.ts`, client-side,
  with auth interceptors).
- **Generator settings:** `barrelType` and `importPath` differ in `apps/web/kubb.config.ts` and
  `apps/admin/kubb.config.ts`.

Only the contract (`packages/api-contract/openapi.json`) is shared. Sharing the client would mean
one HTTP client convention and a common auth and error handling for both apps. The generated
models (`pluginTs`) could move to a shared package on their own.

## Token naming tiers

Token names follow the shadcn semantic convention in three tiers.

### Tier 1: brand primitives

`packages/tokens/src/primitives.css` holds raw, theme-independent values. Both apps import it.

| Token                 | Value     | Use                                 |
| --------------------- | --------- | ----------------------------------- |
| `--brand-black`       | `#000000` | Brand black                         |
| `--brand-white`       | `#ffffff` | Brand white                         |
| `--brand-blue`        | `#0130fe` | Brand blue                          |
| `--brand-gray-light`  | `#e7e8ec` | Light gray surfaces                 |
| `--brand-dark-bg`     | `#0f0f0f` | Dark mode page background           |
| `--brand-dark-muted`  | `#1a1a1a` | Dark mode muted and accent surfaces |
| `--brand-fixed-white` | `#ffffff` | White that never flips in dark mode |
| `--brand-fixed-black` | `#0a0a0a` | Black that never flips in dark mode |

### Tier 2: semantic roles (per app)

`web.css` and `admin.css` map the primitives to shadcn semantic roles:

```css
--background, --foreground
--primary, --primary-foreground
--accent, --accent-foreground           /* shadcn: subtle hover surface */
--muted, --muted-foreground
--border, --input, --ring
--brand, --brand-foreground             /* explicit brand color, the same in both apps */
```

Each theme adds its own roles:

- **Web:** `--fixed-white` and `--fixed-black` for elements that need a literal color in both
  modes.
- **Admin:** the remaining shadcn roles (`--card`, `--popover`, `--secondary`, `--destructive`, the
  `--sidebar-*` roles), `--link-hover`, and the radius scale `--radius-sm` to `--radius-xl`.

`--muted-foreground` is the muted text color (captions, secondary text). Admin uses a fixed gray
from the shadcn palette. Web adds no gray to its palette: the value is 60 % of the foreground color
(`color-mix()`), so it follows both modes. For muted text on the web, use `text-muted-foreground`,
not a manual `opacity-*`.

### Why `--brand` is a separate token

shadcn reserves `--accent` for a subtle hover surface (a light gray for dropdown items or the
command palette). It is not the brand color. If `--accent` held brand blue in one app and a light
gray in the other, `bg-accent` would render differently in each app under the same name.

The explicit `--brand` token (`--brand: var(--brand-blue)`) is the same in both apps, and `--accent`
follows the shadcn convention in both. Props that put a component on the brand surface are named
after it, for example `onBrand` on `LanguageSwitcher`.

### Intentional differences between the apps

| Token          | Web             | Admin                | Reason                                                                        |
| -------------- | --------------- | -------------------- | ----------------------------------------------------------------------------- |
| `--background` | `--brand-white` | `--brand-gray-light` | Different page backgrounds                                                    |
| `--primary`    | `--brand-black` | `--brand-blue`       | Web's primary action surface is dark; admin follows shadcn (brand as primary) |
| `--foreground` | `--brand-black` | `oklch(0.145 0 0)`   | Both near black; admin keeps the shadcn value                                 |

Each app's `--primary` reflects its own UX hierarchy. `--brand` keeps the brand color consistent
where it matters.

### Tier 3: Tailwind `@theme inline` (per app)

Each app exposes the semantic tokens as Tailwind utilities in its `globals.css`:

```css
@theme inline {
   --color-*: initial; /* web only: removes Tailwind's default palette */
   --color-background: var(--background);
   --color-primary: var(--primary);
   --color-brand: var(--brand);
   /* ... */
   --border-3: 3px; /* web: custom border width */
}
```

The web theme resets the default palette with `--color-*: initial`, so only token colors exist as
utilities, and it defines `--border-3` for the 3 px border width.

## Dark mode

Only the web app has a dark mode. It uses a class-based variant in `apps/web/src/app/globals.css`:

```css
@custom-variant dark (&:where(.dark, .dark *));
```

`packages/tokens/src/web.css` defines the light values in `:root` and overrides some of them in
`.dark`:

```css
.dark {
   --background: var(--brand-dark-bg);
   --foreground: var(--brand-fixed-white);
   /* --ring, --brand, --brand-foreground and --fixed-* stay */
}
```

The flip is selective:

- **Flip:** `--background`, `--foreground`, `--primary`, `--primary-foreground`, `--accent`,
  `--accent-foreground`, `--muted`, `--muted-foreground`, `--border`, `--input`.
- **Stay:** `--brand` and `--brand-foreground` (the brand blue is the same in both modes), `--ring`
  (the focus ring uses brand blue), `--fixed-white` and `--fixed-black` (literal colors).

`next-themes` sets the `dark` class on `<html>`; `ThemeToggle` switches it.

The admin app defines no `.dark` tokens and no custom dark variant. The `dark:` utilities that come
with the shadcn primitives in `apps/admin/src/components/ui` therefore use Tailwind's default
`prefers-color-scheme` variant. To add a dark mode to the admin, follow the web pattern: a `.dark`
block in `admin.css` and the `@custom-variant` in `globals.css`.

## Web typography

When the code, Figma and rules outside the repository disagree, the code wins:
`apps/web/src/app/globals.css` and the classes in the components. Figma is a reference, not the
authority (see [Source of truth](#source-of-truth)).

| Element          | Size                                                                | Notes                                                                                                             |
| ---------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `body`, `p`      | 1.125 rem (`p`: line height 1.6 rem)                                | Same as `text-lg`                                                                                                 |
| `h1` (base rule) | `--text-title` (3.1 rem), from 768 px `--text-display` (5 rem)      | Montserrat 600. Styles the page titles of the detail pages (project, about, privacy) and `<h1>` in editor content |
| `h2` (base rule) | `--text-heading` (2 rem), from 768 px `--text-title` (3.1 rem)      | Montserrat 600                                                                                                    |
| Badge (`Badge`)  | 0.65 rem (`text-[0.65rem]`)                                         | One-off value in the component                                                                                    |
| Tailwind steps   | `text-xs`, `text-sm`, `text-base`, `text-lg`, `text-xl`, `text-2xl` | `text-xl` and `text-2xl` appear once each (`ProjectMedia`, `global-error`)                                        |

Some `<h1>` elements do not use the base rule: the homepage hero renders its `<h1>` as `sr-only`
next to the visual headline, and `SectionHeader` with `isPageTitle` resets the `<h1>` to the body
text style.

### Font families

- Tailwind has two font roles in `@theme inline`: `--font-heading` and `--font-body`. Both are
  Montserrat; the web has a single typeface, and `--font-body` is only the semantic name for body
  text.
- The admin uses Inter, declared with `@font-face` in `apps/admin/src/globals.css` (files in
  `apps/admin/public/fonts/`).

### Heading size roles

Heading sizes are named roles in `@theme inline`:

| Role                | Size     | Typical use                          |
| ------------------- | -------- | ------------------------------------ |
| `--text-hero`       | 6 rem    | Hero headline on desktop             |
| `--text-display`    | 5 rem    | Base `h1` from 768 px, about heading |
| `--text-title`      | 3.1 rem  | Base `h1`, `h2` from 768 px          |
| `--text-card-title` | 2.5 rem  | Project card title on desktop        |
| `--text-heading`    | 2 rem    | Base `h2`, article `h2`              |
| `--text-subheading` | 1.5 rem  | Article `h3`                         |
| `--text-minor`      | 1.25 rem | Article `h4`                         |
| `--text-contact`    | 4 rem    | Contact details on desktop           |

Components use the classes (`text-title`, `md:text-display`, and so on). The base `h1` and `h2`
rules and the article headings read the same values through `--theme()`. Do not write numeric
sizes for headings.

### Loaded fonts

The web self-hosts Montserrat from Google Fonts (OFL license) in `apps/web/src/app/fonts/` and loads
it with `next/font/local` in `apps/web/src/app/fonts/fonts.ts`:

- Two subsets, `latin` and `latin-ext`, each a variable file for weights 100 to 900, in normal and
  italic (italic for `em` from the editor).
- Czech characters with a caron or ring (ě š č ř ž ů ď ť ň) are in `latin-ext`. That subset has
  `preload: false`; the browser loads it when a page contains such a character, which is nearly
  every page (the language link "Čeština" has one).
- The latin italic is preloaded on every page, because `next/font/local` preloads all files of one
  loader call. The faces of one family cannot be split into two families, because the browser
  would then never select the italic.
- The code uses only `font-normal`, `font-medium`, `font-semibold` and `font-bold`. A new weight or
  italic needs no new font file. The runner game canvas uses `font-mono`, outside this stack.
- Bold text inside `h1` to `h4` keeps the heading weight
  (`:is(h1, h2, h3, h4) :is(strong, b) { font-weight: inherit }`); with the variable font, the
  browser's `bolder` would otherwise turn 600 into 900.

How subsets combine:

- `unicode-range` splits characters between subsets only for faces with the same `font-weight` and
  `font-style` declarations. Both Montserrat subsets are therefore variable (`100 900`); mixing a
  static `400` file with a variable `100 900` file makes the browser use only one of them.
- `next/font/local` sets no `unicode-range` per file, so each subset is its own family with a
  `unicode-range` declaration, and `--font-heading` lists both (latin-ext first).
- `next dev --turbopack` drops the `declarations` option (vercel/next.js#82822), so dev CSS has no
  `unicode-range`. You can check rendering in dev; check font downloads only after
  `next build && next start`.
- To verify the font in the browser, run `CSS.getPlatformFontsForNode` in Chrome DevTools on an
  element with Czech text. It must not report a system font for normal, bold or italic text.

### Size rules

- The admin content editor offers only H2 and H3 headings (`TextEditor`,
  `Heading.configure({ levels: [2, 3] })`), because the page already has an `<h1>`.
- A value used by one component only stays in it (`text-[...]`). A size goes into `@theme` only when
  several places share it.
- A size that matches a Tailwind step uses its class (`text-lg`, not `text-[1.125rem]`).
- Sizes are in `rem` so they respect the browser setting. The exception is the runner game end
  panel (`EndPanel`, `text-[11px]`), which is aligned to the pixel font (`PixelText`).

## Excluded tooling

These tools are not part of the design system. The decisions are in the
architecture decision records (private).

- **Style Dictionary:** not used. The CSS-only `packages/tokens` covers a four-color palette and
  two themes. Style Dictionary would add generated TypeScript types, a W3C DTCG JSON export and
  output for other platforms, none of which the project needs.
- **Figma Code Connect:** not used, because `figma connect publish` requires a paid Figma
  organization plan. Its role is taken by `figma-ds-kit`, a custom Figma plugin kept outside this
  repository. The plugin reads the generated `react-docgen.json` (see
  [Component metadata for agents](#component-metadata-for-agents)) and shows intent, props, states
  and the Storybook link in a plugin window. It runs on any Figma plan.
- **Tokens Studio:** not used. It syncs Figma Variables with code tokens to support a
  designer-developer handoff. The project has one maintainer who is both, and a manual sync of
  four colors is enough.
- **Figma MCP:** used to scaffold a first draft when implementing a design from Figma, not as an
  authority. Treat the output as a draft: finish accessibility, responsive behavior, states and
  edge cases by hand, compare it side by side with the Figma screenshot before you commit, and
  never open a pull request from it without human review.

## Storybook deployment (Chromatic)

The web Storybook is published to Chromatic. Chromatic hosts the Storybook and adds visual
regression testing and a baseline approval workflow; a static host would need a second tool for
visual diffs.

What Chromatic provides:

1. **Pixel diff:** when a commit changes how a component looks, Chromatic flags the change before
   the merge.
2. **Review URL per branch:** each run publishes a Storybook for the branch.
3. **Baseline approval:** Chromatic records which visual changes were accepted as intentional.

Accessibility checks run in Storybook through `@storybook/addon-a11y` (axe-core); both Storybooks
register it.

Costs of this setup:

- A third-party account (Chromatic, signed in with GitHub).
- Storybook URLs are on the `chromatic.com` domain.
- Publishing depends on the availability of the Chromatic API.

### Workflow

The workflow is [`.github/workflows/chromatic-web.yml`](../.github/workflows/chromatic-web.yml). It
runs only by hand (`workflow_dispatch`), to save GitHub Actions minutes:

```bash
gh workflow run chromatic-web.yml --ref <branch>
```

Run it on a branch before you approve visual changes, and on `main` after a production merge so the
production baseline stays current.

The publish step:

```yaml
- name: Publish web Storybook to Chromatic
  uses: chromaui/action@<SHA> # v18.14.3
  with:
     workingDir: apps/web
     exitZeroOnChanges: true
     onlyChanged: true
  env:
     CHROMATIC_PROJECT_TOKEN: ${{ github.ref == 'refs/heads/main' && secrets.CHROMATIC_PROJECT_TOKEN_WEB_PROD || secrets.CHROMATIC_PROJECT_TOKEN_WEB }}
     NEXT_PUBLIC_API_URL: ${{ vars.API_URL }}
     NEXT_PUBLIC_SITE_URL: ${{ vars.SITE_URL }}
```

- **Token handling:** the token reaches the action only through the step's `env:`; without
  `projectToken`, the action reads `CHROMATIC_PROJECT_TOKEN`. The token is never written to
  `$GITHUB_OUTPUT` or into a `run:` script. The CI step `Secrets in run scripts` checks this (see
  [ci.md](ci.md)).
- **`NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_SITE_URL`:** Storybook loads `next.config.ts`, which
  validates the environment at build time.
- **`exitZeroOnChanges: true`:** visual diffs do not fail the run; reviewers approve them in the
  Chromatic UI. Remove the flag to make every unapproved diff fail the run.
- **`onlyChanged: true` (TurboSnap):** Chromatic snapshots only the stories affected by the change,
  which saves snapshot quota.
- **`fetch-depth: 0`:** the checkout fetches full history, because Chromatic needs ancestor commits
  for the baseline comparison.

Required GitHub secrets:

- `CHROMATIC_PROJECT_TOKEN_WEB`: staging project `mm-website-monorepo`.
- `CHROMATIC_PROJECT_TOKEN_WEB_PROD`: production project `mm-website-monorepo-prod`.

### Staging and production projects

The web Storybook uses two Chromatic projects. The workflow picks the token by `github.ref`:

| Branch the run starts on | Chromatic project          | Token                              | Purpose                                                    |
| ------------------------ | -------------------------- | ---------------------------------- | ---------------------------------------------------------- |
| `main`                   | `mm-website-monorepo-prod` | `CHROMATIC_PROJECT_TOKEN_WEB_PROD` | Production baseline: the released design system            |
| `test`                   | `mm-website-monorepo`      | `CHROMATIC_PROJECT_TOKEN_WEB`      | Staging baseline; approve diffs before promoting to `main` |
| Any other branch         | `mm-website-monorepo`      | `CHROMATIC_PROJECT_TOKEN_WEB`      | Branch preview, compared with the staging baseline         |

Consequences:

- Each project has its own fixed `appId` and its own per-branch permalinks:
   - Staging: `https://<branch>--<stagingAppId>.chromatic.com`
   - Production: `https://main--<prodAppId>.chromatic.com`
- Baselines are not shared between projects. The first run on `main` in the production project
  marks all stories as new.
- Approval flow: diffs are approved against the staging baseline during review; a run on `main`
  after the merge creates the new production baseline.
- Each project uses its own snapshot quota.

The split keeps in-progress branches out of the production Storybook: a visitor of the production
URL sees only the released state, and experiments in the staging project do not touch the
production baseline history.

### Admin Storybook

The admin Storybook is not published.
[`.github/workflows/chromatic-admin.yml`](../.github/workflows/chromatic-admin.yml) is a
placeholder: it has a no-op job with `if: false`, and the real Chromatic job is commented out. The
header comment of the file lists the activation steps: create a third Chromatic project, add the
secret `CHROMATIC_PROJECT_TOKEN_ADMIN`, and uncomment the job. After activation, update this
section; the admin can get the same staging and production split if needed.

### Storybook dark mode sync (`ThemeSync`)

The web Storybook (`apps/web/.storybook/preview.tsx`) switches themes with three decorators:

1. **`withThemeByClassName`** (toolbar): toggles the `dark` class on the preview root. The toolbar
   is the source of truth for the theme.
2. **`next-themes` `ThemeProvider` with `ThemeSync`:** gives components the `useTheme()` context.
   `ThemeSync` calls `setTheme` in an effect, so the provider state follows the toolbar global.
3. **Themed surface wrapper** (`bg-background text-foreground` plus the font variables): every
   story gets an explicit background.

```tsx
function ThemeSync({ theme, children }: { theme: 'light' | 'dark'; children: ReactNode }) {
   const { setTheme } = useTheme();
   const appliedTheme = useRef<'light' | 'dark'>(undefined);
   useEffect(() => {
      if (appliedTheme.current === theme) return;
      appliedTheme.current = theme;
      setTheme(theme);
   }, [theme, setTheme]);
   return <>{children}</>;
}
```

Why it works this way:

- **No `forcedTheme`:** in `next-themes`, `resolvedTheme` derives from the internal `theme` state,
  not from `forcedTheme`, which only drives the class on `<html>`. A component that reads `theme`
  or `resolvedTheme` from `useTheme()` would always see `light`, whatever the toolbar shows.
- **`setTheme` sync:** calling `setTheme(toolbarTheme)` makes `theme`, and therefore
  `resolvedTheme`, follow the toolbar.
- **The `useRef` guard:** `next-themes` recreates `setTheme` on every theme change. Without the
  guard, the effect would fire again after an in-story toggle (for example a click on
  `ThemeToggle`) and overwrite the user's choice with the toolbar value.
- **Themed surface wrapper:** Storybook Docs renders each story in a `.docs-story` block with its
  own white background. The `dark` class flips the CSS variables, but the block stays white, so
  `text-foreground` (white in dark mode) would be invisible. The wrapper's `bg-background` flips
  the background with the text.
- **Side effect:** `setTheme` writes to `localStorage`. Storybook starts with the last stored value,
  and the toolbar global overrides it after the first render, without a visible flicker.

Canvas drawing does not use `useTheme()`. `RunnerGame` reads the color tokens with
`getComputedStyle` on `<html>` and reads them again when a `MutationObserver` sees the theme class
change, so it follows the theme in the app and in Storybook.

The admin Storybook registers `withThemeByClassName` too, but the admin tokens have no `.dark`
values (see [Dark mode](#dark-mode)).

## Component metadata for agents

The design system is set up for AI agents (Claude Code, Codex, GitHub Copilot) as consumers as well
as people.

| Building block          | Location                                                      | Purpose                                                                          |
| ----------------------- | ------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `AGENTS.md`             | [`AGENTS.md`](../AGENTS.md) at the repository root            | Agent contract: rules, trust levels, MCP endpoints, component selection guidance |
| `llms.txt`              | [`llms.txt`](../llms.txt) at the repository root              | Plain-text map of the docs, Storybook URLs and packages                          |
| Component metadata JSON | `apps/<app>/public/react-docgen.json` (generated, gitignored) | Props, types, default values and JSDoc tags per component                        |
| Intent-level JSDoc      | The docblock above each exported component                    | Custom tags `@intent`, `@do`, `@dont`, `@a11y`, `@state`, `@example`             |

### Custom JSDoc tags

Write a JSDoc block directly above the exported component function. react-docgen reads the
component's docblock into its `description`:

```ts
/**
 * Short component summary.
 *
 * @intent Why this component exists. What problem it solves.
 * @do Usage rule. Repeat the tag for more rules.
 * @dont Anti-pattern to avoid. Repeat the tag for more.
 * @a11y Accessibility constraint.
 * @state default
 * @state hover
 * @state focus
 * @example <Component prop="value">Content</Component>
 */
export function Component(props: ComponentProps) {
```

Document each prop with a JSDoc comment on its field in the props type; react-docgen puts it in
`props.<name>.description`. Web components carry the custom tags (some also have a `@figma` link to
the design node); admin components use plain JSDoc.

### Generating the metadata

Both apps use the official [`@react-docgen/cli`](https://github.com/reactjs/react-docgen) with the
`find-all-exported-components` resolver. No custom scripts are involved:

```bash
pnpm --filter @mm/web generate:docgen     # writes apps/web/public/react-docgen.json
pnpm --filter @mm/admin generate:docgen   # writes apps/admin/public/react-docgen.json
```

Each script reads `src/components/**/*.tsx` and `src/features/**/components/*.tsx` and skips
stories and tests. The web script also skips `JsonLd.tsx`, `CursorFollower.tsx` and
`RunnerGame.tsx`.

- **Admin:** the `prebuild` script runs `generate:docgen`, so every admin build (including the
  Cloudflare Pages deploy, which runs `pnpm turbo build --filter=@mm/admin`) includes
  `react-docgen.json` in `dist/`, served at `/react-docgen.json`.
- **Web:** the web app has no `prebuild`, and no workflow in the repository runs its
  `generate:docgen`. The web build does not produce the file unless you run the script before the
  build.

The output lives in `public/`, so each framework serves it as a static asset. The files are not
committed (`.gitignore`: `apps/*/public/react-docgen.json`), because react-docgen writes keys in
the order its parallel file reads finish, and a committed copy would change on every run.

### Schema

The output is the stock react-docgen 8 result: an object keyed by file path, each value an array of
component descriptions.

```json
{
   "src/components/common/Button.tsx": [
      {
         "displayName": "Button",
         "description": "Primary call-to-action button. ...\n\n@intent CTA pro section endings — pair with section heading. ...\n@do ...\n@dont ...\n@a11y ...\n@state default\n@state hover\n@example <Button>Kontakt</Button>",
         "methods": [],
         "props": {
            "children": {
               "tsType": { "name": "ReactNode" },
               "required": true,
               "description": "Button label content. Required for accessibility."
            }
         }
      }
   ]
}
```

The custom tags stay inside the `description` string. Each consumer extracts them itself; the
repository does no preprocessing.

JSON is used instead of Markdown because it is compact for structured fields, has a fixed schema
defined by react-docgen, and is maintained by the React team.

### Consumers of `react-docgen.json`

1. **AI coding agents** (Claude Code, Codex) read it to select components; see
   [`AGENTS.md`](../AGENTS.md).
2. **The `figma-ds-kit` plugin** fetches the file from a deployed app and shows the component
   information inside Figma.
3. **Storybook autodocs** uses react-docgen too (`typescript.reactDocgen: 'react-docgen'` in both
   `.storybook/main.ts` files), at Storybook build time.

## Source of truth

The code is the source of truth for the design system. Figma is a visual reference and a handoff
surface.

When Figma and the code disagree:

- The code wins, and Figma is updated to match.
- The sync is manual: four colors in Figma Variables.
- There is no automated two-way sync (see Tokens Studio in [Excluded tooling](#excluded-tooling)).

This follows published guidance:

- [Brad Frost, The Design System Ecosystem](https://bradfrost.com/blog/post/the-design-system-ecosystem/):
  the coded component library that builds real products is the source of truth.
- [GitHub Primer](https://primer.style/): the code, documented on primer.style, is the source of
  truth.
- [JumpCloud Design, Figma is no longer the source of truth](https://medium.com/@jc-design/figma-is-no-longer-the-source-of-truth-adb89feabafb):
  the design system is the contract, and Figma is an upstream input.

## Related documentation

- Architecture decision records (private): the design system decisions (token naming, shared
  packages, excluded tooling, Chromatic, Storybook dark mode).
- Notion: Design System, Implementation Flow (private notes):
  compares plain CSS tokens with Style Dictionary; conclusion: plain CSS until the project needs
  generated types or other platforms.
- Notion: DS, naming convention research (private notes):
  conclusion: shadcn semantic naming with `@theme inline` and a separate `--brand` token.
- Notion: DS, Figma integration state of the art (private notes):
  Code Connect adoption and plan requirements; conclusion: a custom Figma plugin that reads
  `react-docgen.json` instead of Code Connect.
- Notion: DS, code vs. Figma source of truth (private notes):
  conclusion: the code is the source of truth.
