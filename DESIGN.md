# Star_Modmanager — Design System (GPT-Inspired Light Edition)

## Visual Direction
- **Mode**: Operate (calm, high-clarity desktop Mod management studio)
- **Aesthetic**: GPT-Inspired Airy Light Mode — crisp pure white main workspace (`#FFFFFF`), whisper-soft alabaster sidebar (`#F7F7F8`), signature high-contrast charcoal pill CTAs (`#0D0D0D` with pure white text), soft `rounded-full` / `rounded-3xl` geometry, and framed full-color official game poster hero banners.

## Color Tokens
- **Canvas**: `#FFFFFF` (`--bg-canvas`)
- **Sidebar Rail**: `#F7F7F8` (`--bg-rail`) with hairline divider `#EAECEF`
- **Subtle Controls / Segmented Tracks**: `#F4F4F5` (`--bg-subtle`), hover `#ECEEF1`
- **Text Hierarchy**: Primary `#0D0D0D`, Secondary `#52525B`, Muted `#8B8D98`
- **Primary Action Pill**: Charcoal `#0D0D0D` (hover `#27272A`, pure white `#FFFFFF` ink)
- **Semantic States**:
  - Enabled / Success: `#059669` on `#ECFDF5` / border `#A7F3D0`
  - Warning / Conflict: `#D97706` (`#92400E` text) on `#FFFBEB` / border `#FDE68A`
  - Destructive / Critical Crash: `#E11D48` (`#BE123C` text) on `#FFF1F2` / border `#FECDD3`
  - Online / Updates / Info: `#2563EB` (`#1D4ED8` text) on `#EFF6FF` / border `#BFDBFE`

## Typography
- **UI Sans**: `'Manrope', 'Segoe UI Variable', 'Microsoft YaHei UI', system-ui, sans-serif`
- **Monospace Data**: `'JetBrains Mono', ui-monospace, monospace` with `font-variant-numeric: tabular-nums`

## Motion & Micro-Interaction Grammar
- **Easing**: `--ease-out: cubic-bezier(0.23, 1, 0.32, 1)`
- **Press Feedback**: `active:scale-[0.97]` over `150ms var(--ease-out)`
- **Popovers & Modals**: Origin-aware entrance from `scale(0.96); opacity: 0` over `180ms`
- **Reduced Motion**: Respects `prefers-reduced-motion: reduce`.
