import type { Metadata } from "next";
import "./globals.css";
import { AuthProvider } from "@/contexts/AuthContext";
import { QueryProvider } from '@/components/providers/QueryProvider';
import { MotionProvider } from '@/components/providers/MotionProvider';
import { Toaster } from '@/components/ui/toaster';
import { FormValidationProvider } from '@/components/ui/form-validation-provider';

export const metadata: Metadata = {
  title: "Immigration Tool",
  description: "Lead, client, operations, and reporting CRM for immigration teams.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body className="antialiased" suppressHydrationWarning>
        <QueryProvider>
          <AuthProvider>
            <MotionProvider>{children}</MotionProvider>
            <FormValidationProvider />
            <Toaster />
          </AuthProvider>
        </QueryProvider>
      </body>
    </html>
  );
}
