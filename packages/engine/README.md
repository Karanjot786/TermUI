<p align="center">
  <a href="https://www.termui.io"><img src="https://www.termui.io/brand/banner-engine@2x.png" alt="@termuijs/engine: Optional Rust render engine for TermUI. Terminal flush is 2.8 to 4.8 times faster, with prebuilt binaries." width="100%"></a>
</p>

# @termuijs/engine

Optional native (Rust) render engine for TermUI. Prebuilt binaries ship as
per-platform optional dependencies, so installing never needs Rust.

```sh
bun add @termuijs/engine
```

That is all: `App` from `@termuijs/core` finds the package and renders every frame
through it. To wire a renderer by hand:

```ts
import { loadEngine } from '@termuijs/engine';

const engine = loadEngine(); // null when no binary matches this platform
if (engine) renderer.setNativeEngine(engine);
```

`loadEngine()` never throws. Without a binary, TermUI keeps using its
TypeScript renderer. Set `TERMUI_NATIVE=0` to force that, or
`TERMUI_ENGINE_PATH=/path/to/file.node` to load a specific build.

Platforms: macOS, Linux (glibc and musl), Windows; x64 and arm64.

## Building from source

Needs Rust. The source lives in `crates/engine`.

```sh
bun run --cwd packages/engine build:native
```

`build` stays JS-only, so repo builds do not require Rust.
