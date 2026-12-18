# React for Mono Studio

React & JSX/TSX development toolkit built for mobile-first performance in Mono Studio.

## Features
- **Project Detection**: Detects React, Next.js, Vite, CRA, Expo/React Native, TypeScript, Tailwind CSS, Vitest/Jest, and package manager (`npm`/`pnpm`/`yarn`/`bun`) from `package.json` without spawning background processes.
- **Adaptive Performance & Memory Modes**: `lowMemory`, `balanced`, `full`, and `auto` profiles powered by `mscode.system.getResources()` and `onResourcePressure`, with TypeScript server coordination (`user-set wins`), lazy tool startup, and idle auto-stop.
- **Code Snippets & Scaffolding**: Full TSX & JSX React snippet suite (`rafce`, `rfce`, `usf`, `uef`, `ucb`, `umm`, `uref`, `uctx`, `ured`, `ctx`, `hoc`, `memo`, `fwd`, `props`, `lazy`, `suspense`, `errb`, `usecl`, `rsc`, `act`, `rq`, `zst`) plus `New Component`, `New Hook`, `New Context`, and `New Page/Route` generators.
- **ESLint & Formatting**: Single-file ESLint (`--stdin --stdin-filename`) diagnostics and Prettier formatting provider, both lazy-loaded and user-controlled.
- **Dev Server & Preview**: Managed `DEV_SERVER` spawning (`Vite`/`Next`/`CRA`/`Expo`) with stdout URL detection and Mono Browser preview integration.
- **Component Outline Tree**: Live tree view listing components, custom hooks, and detected props for the active `.tsx`/`.jsx` file.
