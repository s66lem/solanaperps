import type { Metadata } from "next";
import { Newsreader, Source_Sans_3 } from "next/font/google";
import { WalletContextProvider } from "@/components/WalletContextProvider";
import "./globals.css";

const newsreader = Newsreader({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  style: ["normal", "italic"],
  variable: "--font-serif",
  display: "swap",
});

const sourceSans = Source_Sans_3({
  subsets: ["latin"],
  weight: ["400", "500", "600"],
  variable: "--font-sans",
  display: "swap",
});

export const metadata: Metadata = {
  title: "SolanaPerps — Standing Orders",
  description:
    "Non-custodial Event-Aware Perp Sleeve bridging Drift v2 Perps, PREDICT Spark Gaussian pm-AMM markets, and OrbitFlare WebSockets.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${newsreader.variable} ${sourceSans.variable}`}>
      <body className="min-h-screen bg-[#F5EFE6] text-[#211B18] antialiased">
        <WalletContextProvider>{children}</WalletContextProvider>
      </body>
    </html>
  );
}
