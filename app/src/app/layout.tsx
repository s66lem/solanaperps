import type { Metadata } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import { WalletContextProvider } from "@/components/WalletContextProvider";
import "./globals.css";

const inter = Inter({
  subsets: ["latin"],
  weight: ["400", "500", "600", "700"],
  variable: "--font-sans",
  display: "swap",
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-mono",
  display: "swap",
});

const metadataBaseUrl =
  process.env.NEXT_PUBLIC_APP_URL ||
  (process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : "https://taper.salem.rip");

export const metadata: Metadata = {
  metadataBase: new URL(metadataBaseUrl),
  title: "Taper — Event-Aware Perp Protection",
  icons: { icon: "/icon.svg" },
  description:
    "Non-custodial Solana perp risk terminal bridging Drift Protocol v2 and PREDICT Spark Gaussian pm-AMM markets.",
  openGraph: {
    title: "Taper — Event-Aware Perp Sleeve on Solana",
    description:
      "Reduce Drift perp exposure automatically when PREDICT pm-AMM odds and executable pool depth both clear.",
    images: [{ url: "/og-preview.png", width: 1440, height: 900, alt: "Taper Event-Aware Perp Terminal" }],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Taper — Event-Aware Perp Sleeve on Solana",
    description:
      "Reduce Drift perp exposure automatically when PREDICT pm-AMM odds and executable pool depth both clear.",
    images: ["/og-preview.png"],
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${inter.variable} ${jetbrainsMono.variable} dark`}>
      <body className="min-h-screen bg-[#0B0D10] text-[#F3F5F7] antialiased selection:bg-[#00C805]/25 selection:text-[#F3F5F7]">
        <WalletContextProvider>{children}</WalletContextProvider>
      </body>
    </html>
  );
}
