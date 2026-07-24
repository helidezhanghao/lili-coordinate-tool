import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: process.env.VITE_BASE_PATH || "/lili-coordinate-tool/",
  plugins: [react()],
  build: {
    sourcemap: true,
  },
});
