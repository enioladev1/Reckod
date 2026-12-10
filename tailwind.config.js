/** @type {import('tailwindcss').Config} */
const v = (name) => `rgb(var(--${name}) / <alpha-value>)`;

export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        bg: v("bg"),
        surface: { DEFAULT: v("surface"), 2: v("surface-2") },
        line: v("border"),
        fg: v("fg"),
        muted: v("muted"),
        primary: { DEFAULT: v("primary"), hover: v("primary-hover"), fg: v("primary-fg"), soft: "var(--primary-soft)" },
        success: "rgb(34 197 94 / <alpha-value>)",
        warning: "rgb(245 158 11 / <alpha-value>)",
        danger: "rgb(239 68 68 / <alpha-value>)",
      },
      borderColor: { DEFAULT: v("border") },
      opacity: { 12: "0.12", 85: "0.85" },
      fontFamily: {
        sans: ['-apple-system', 'BlinkMacSystemFont', '"SF Pro Text"', '"Helvetica Neue"', "sans-serif"],
        mono: ['"SF Mono"', "ui-monospace", "Menlo", "Monaco", "monospace"],
        // Figures in meters: SF Pro Rounded, the system's own rounded face.
        rounded: ["ui-rounded", '"SF Pro Rounded"', "-apple-system", "BlinkMacSystemFont", "sans-serif"],
      },
    },
  },
  plugins: [],
};
