import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// base "./" lets the same build run on Vercel, GitHub Pages or any sub-path.
export default defineConfig({
  base: "./",
  plugins: [react()],
  resolve: {
    alias: {
      "@stm/layer3": fileURLToPath(new URL("../../../edge/layer3-decision/src", import.meta.url)),
    },
  },
});
