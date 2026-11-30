import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "English Elite Class · Buzz Arena",
  description: "四組平板搶答、英文選題與老師計分。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased">{children}</body>
    </html>
  );
}
