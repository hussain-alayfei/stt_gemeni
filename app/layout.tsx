import type { Metadata } from "next";
import "./globals.css";
import Workspace from "./workspace";

export const metadata: Metadata = {
  title: "Speech to Text",
  description: "Fast Arabic and English speech-to-text.",
  icons: {
    icon: [
      {
        url: "/stt-icon-v3.svg",
        type: "image/svg+xml",
        sizes: "any",
      },
    ],
    shortcut: ["/stt-icon-v3.svg"],
  },
};

const themeScript = `
(() => {
  try {
    const saved = localStorage.getItem("stt-theme") || "system";
    const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const resolved = saved === "system" ? (dark ? "dark" : "light") : saved;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
  } catch {}
})();
`;

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" suppressHydrationWarning style={{ "--font-plex": '"IBM Plex Sans", system-ui, "Segoe UI", Tahoma, Arial, sans-serif' } as React.CSSProperties}>
      <head>
        <meta name="color-scheme" content="light dark" />
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body><Workspace />{children}</body>
    </html>
  );
}
