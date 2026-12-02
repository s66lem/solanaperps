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

export const metadata: Metadata = {
  title: "Taper — Event-Aware Perp Protection",
  description:
    "Non-custodial Solana perp risk terminal bridging Drift Protocol v2, PREDICT Spark Gaussian pm-AMM markets, and OrbitFlare WebSockets.",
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
