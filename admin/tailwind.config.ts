import type { Config } from "tailwindcss";

/**
 * Design tokens matched strictly to Admin Template (Light theme only):
 *  • Warm cream canvas   #F4EEE8 / #EFE7DF
 *  • White surfaces      #FFFFFF / #F7F8FA
 *  • Violet accent       #7C5AE8 / #6B46DC / #F0EBFE
 *  • High-contrast ink   #1E2230 / #666D7B / #8D95A3
 */
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        sans: ["var(--font-ui)", "'Plus Jakarta Sans'", "system-ui", "sans-serif"],
        display: ["var(--font-display)", "'Poppins'", "'Plus Jakarta Sans'", "sans-serif"],
      },
      colors: {
        cream: {
          DEFAULT: "#F4EEE8",
          2: "#EFE7DF",
        },
        surface: {
          DEFAULT: "#FFFFFF",
          2: "#F7F8FA",
        },
        ink: {
          DEFAULT: "#1E2230",
          2: "#666D7B",
          3: "#8D95A3",
          soft: "#3A4152",
          card: "#FFFFFF",
          line: "#EFE9E3",
        },
        primary: {
          DEFAULT: "#7C5AE8",
          deep: "#6B46DC",
          light: "#A78BFA",
          soft: "#F0EBFE",
          line: "#DCCFFB",
        },
        teal: {
          DEFAULT: "#7C5AE8",
          deep: "#6B46DC",
          soft: "#F0EBFE",
        },
        muted: "#666D7B",
      },
      boxShadow: {
        glass: "0 6px 18px rgba(31, 36, 48, 0.05), 0 1px 2px rgba(31, 36, 48, 0.03)",
        panel: "0 12px 32px rgba(31, 36, 48, 0.06)",
        nav: "0 10px 20px rgba(108, 70, 220, 0.30)",
        pop: "0 16px 40px rgba(31, 36, 48, 0.14)",
      },
      borderRadius: {
        card: "20px",
        panel: "22px",
        sidebar: "26px",
        tile: "14px",
      },
      backdropBlur: { card: "12px" },
    },
  },
  plugins: [],
};

export default config;
