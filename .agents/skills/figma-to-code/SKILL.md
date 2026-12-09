---
name: figma-to-code
description: Implements a Figma design (a frame, a section or a component, given as a Figma link or node id) in apps/web or apps/admin with the Figma MCP server, mapped to the existing components and the @mm/tokens design tokens, and checks it visually against the Figma screenshot. Use when the user shares a Figma link or asks to build, update or match UI from Figma. Not for UI changes without a Figma source, not for writing into Figma and not for token or Storybook setup alone.
---

# Figma design to code

Rules: `AGENTS.md` § Design system, § Component selection guidance, § Code conventions. Background: `docs/design-system.md` § Token naming tiers, § Web typography, § Component metadata for agents, § Source of truth; ADR `docs/adr/0023-figma-mcp-output-is-a-first-draft.md`. The code is the source of truth: Figma is a reference, and what the MCP server returns is a first draft, never the authority.

## Before you start

- The Figma MCP server must be connected (`get_design_context`, `get_screenshot`, `get_metadata`). If it is not, stop and tell the user; do not rebuild the design from a description or an exported image.
- Know the target: which app (`apps/web` or `apps/admin`), which route or component, and the exact node. From a link `…/design/<fileKey>/…?node-id=1-2` the node id is `1:2`. A link to a whole page or file is too wide: ask for the frame.
- Make sure the component metadata exists: `apps/<app>/public/react-docgen.json`. The web build does not create it, so run `pnpm --filter @mm/<app> generate:docgen` when it is missing or older than the components.

## Steps

Copy this checklist into your answer and tick it off as you go:

```text
- [ ] 1. Design context of the exact node
- [ ] 2. Screenshot of the same node
- [ ] 3. Map to existing components
- [ ] 4. Map to tokens, typography and assets of the app
- [ ] 5. Finish the draft by hand
- [ ] 6. Visual check against the screenshot
- [ ] 7. Checks and hand-over
```

1. Call `get_design_context` for that node only. When the response is too large or cut off, call `get_metadata` for the node first, then `get_design_context` for the child nodes you need, one at a time.
2. Call `get_screenshot` for the same node. It is the visual reference for steps 3 to 6; keep it.
3. Map every part of the design to a component the app already has: search `react-docgen.json` by intent (`@intent`, `@do`, `@dont`), not by the Figma layer name; then `components/common/`, `components/ui/` and the feature components. Use the documented props; if a needed variant is missing, ask the user before you add a prop or a component. A new component goes where `docs/apps.md` places it (§ Structure (web), § Constants and helper functions (admin)), with the JSDoc tags of its neighbours (web: `@intent`, `@do`, `@dont`, `@a11y`, `@state`, `@example`, a `@figma` link) and a story when the components next to it have one.
4. Translate the styling of the draft, which comes with literal values:
   - Colors: only the semantic utilities of the app (`bg-background`, `text-foreground`, `bg-brand`, `text-muted-foreground`, `border-border` …), defined in `packages/tokens/src/web.css` or `admin.css` and exposed in the app's `globals.css`. Never a hex value, never a primitive where a semantic role exists. A color that matches no token: stop and ask, do not add one.
   - Typography: the web follows `docs/design-system.md` § Web typography (base `h1` and `h2` rules, Tailwind text steps), not the pixel sizes of Figma; the admin keeps the shadcn scale of its components.
   - Spacing and sizes: the Tailwind scale; an arbitrary value (`w-[582px]`) only when no step fits and the design needs it.
   - Classes composed with `cn()`; the function style of the app (`AGENTS.md` § Code conventions).
   - Assets: an SVG the design needs goes to `src/assets/icons/` of the app and is imported as a component through SVGR (`import GithubIconSVG from '@/assets/icons/github.svg'`). The admin also uses `lucide-react`, which it already has; add no other icon package.
   - Text: every visible string through the app's i18n in Czech and English (`AGENTS.md` § Design system), never copied into the JSX.
5. Finish the draft by hand (ADR 0023): semantic elements and accessibility (labels, focus, alt text; `jsx-a11y` reports the rest), responsive behaviour below and above the frame width, the states the component documents (hover, focus, disabled, loading, empty), dark mode on the web, long texts and both languages.
6. Run the app or its Storybook (web `pnpm --filter @mm/web dev` on port 3047 or Storybook on 6047; admin Storybook on 6147), take a screenshot at the frame width and compare it side by side with the Figma screenshot. List every difference; fix what belongs to the design, and name the ones that come from the code winning over Figma (tokens, typography rules) so the user can update Figma.
7. Format and lint the changed files (`AGENTS.md` § After edits), run the typecheck and the tests of the app, commit (`[FE] feature: …`). Never open a pull request from MCP output without the user's review; continue with the `prepare-pr` skill.

## Done when

- [ ] No hex value and no Figma pixel font size in the changed components; colors only from tokens.
- [ ] Every part of the design uses an existing component, or the user agreed to the new one.
- [ ] Every visible string is in both message files of the app.
- [ ] The side-by-side comparison with the Figma screenshot is in your answer, with the remaining differences named.
- [ ] Lint (zero warnings), typecheck and tests of the app pass.
