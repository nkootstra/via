import "virtual:via-theme.css";
import "../app.css";
import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import type { LiveUpdates } from "../api/live.ts";
import {
  ClientOnly,
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
} from "@tanstack/react-router";
import { ThemeColor, themeScript, ToastProvider } from "@via/ui";
import { MotionConfig } from "motion/react";
import { useMotion } from "../lib/motion.ts";
import { type ReactNode, useEffect } from "react";
import { ErrorScreen } from "../components/error-screen.tsx";

export const Route = createRootRouteWithContext<{
  readonly queryClient: QueryClient;
  readonly live: LiveUpdates;
}>()({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1" },
      { name: "color-scheme", content: "light dark" },
      { title: "via" },
    ],
    links: [{ rel: "icon", type: "image/svg+xml", href: "/ui/favicon.svg" }],
  }),
  shellComponent: Shell,
  component: Root,
  errorComponent: ErrorScreen,
});

function Shell({ children }: { readonly children: ReactNode }) {
  return (
    // The theme script sets data-theme and color-scheme on <html> before
    // React hydrates it.
    <html lang="en" suppressHydrationWarning>
      <head>
        {/* Ahead of the app: a stored theme applies before anything paints. */}
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
        <HeadContent />
        {/* The browser's chrome takes the page's background, following the theme
            choice. Here rather than in `head`, which keeps one meta per name. */}
        <ThemeColor />
        {import.meta.env.DEV && <DevStyleXInject />}
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

/**
 * In dev, StyleX's runtime fetches the CSS collected so far and fetches it
 * again as modules compile; a build extracts it into the stylesheet instead.
 */
function DevStyleXInject() {
  return <script type="module" src="/ui/@id/virtual:stylex:runtime" />;
}

function Root() {
  const { queryClient } = Route.useRouteContext();
  const reduced = useMotion() === "reduced";

  // The stylesheet holds every CSS transition and animation still under this.
  useEffect(() => {
    if (reduced) document.documentElement.dataset["motion"] = "reduced";
    else delete document.documentElement.dataset["motion"];
  }, [reduced]);

  return (
    <QueryClientProvider client={queryClient}>
      {/* Every spring and fade holds still for a viewer who asks for less motion, here or in their system. */}
      <MotionConfig reducedMotion={reduced ? "always" : "user"}>
        <ToastProvider>
          {/* Only once the shell is hydrated. React hydrates an outlet's Suspense boundary
              after the rest, by when the router may have the page ready: that isn't the
              empty boundary the shell holds, and React would report a mismatch. */}
          <ClientOnly>
            <Outlet />
          </ClientOnly>
        </ToastProvider>
      </MotionConfig>
    </QueryClientProvider>
  );
}
