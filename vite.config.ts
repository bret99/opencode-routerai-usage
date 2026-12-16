import { defineConfig } from "vite"
import { gui } from "@opencode/plugin/gui/vite"

// Builds `gui.tsx` into the single CommonJS bundle that
// `./gui-experimental` points at. OpenCode Desktop loads it directly.
export default defineConfig({
  plugins: [gui({ entry: "gui.tsx", outFile: "dist/gui-experimental.cjs" })],
})
